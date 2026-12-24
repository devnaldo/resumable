import { randomUUID } from 'node:crypto';
import type { DatabaseClient } from '@resumable/database';
import { loadManagedCredential } from './managed-providers.js';

const CHECK_TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;
const MAX_MODELS = 200;

type CheckResult = { code: string; models: string[] };
const result = (code: string, models: string[] = []): CheckResult => ({ code, models });

async function readBody(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty response');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return Buffer.concat(chunks, length);
      length += next.value.length;
      if (length > limit) throw new Error('Response exceeds limit');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function responseCode(status: number): string {
  if (status === 401) return 'invalid_credentials';
  if (status === 403) return 'insufficient_permission';
  if (status === 404 || status === 405) return 'model_discovery_unavailable';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  return status >= 500 ? 'provider_unavailable' : 'invalid_response';
}

export async function discoverProviderModels(
  provider: 'gemini' | 'openai',
  apiKey: string,
): Promise<CheckResult> {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const gemini = provider === 'gemini';
  const url = new URL(
    gemini
      ? 'https://generativelanguage.googleapis.com/v1beta/models'
      : 'https://api.openai.com/v1/models',
  );
  let remaining = MAX_BYTES;
  const models = new Set<string>();
  for (let page = 0; page < 4; page++) {
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: 'error',
        signal,
        headers: gemini ? { 'x-goog-api-key': apiKey } : { authorization: `Bearer ${apiKey}` },
      });
    } catch {
      return result(signal.aborted ? 'timeout' : 'network_error');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return result(responseCode(response.status));
    }
    try {
      const bytes = await readBody(response, remaining);
      remaining -= bytes.byteLength;
      const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      const entries = body[gemini ? 'models' : 'data'];
      if (!Array.isArray(entries)) return result('invalid_response');
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        if (
          gemini &&
          (!Array.isArray(entry.supportedGenerationMethods) ||
            !entry.supportedGenerationMethods.includes('generateContent'))
        )
          continue;
        const name: unknown = entry[gemini ? 'name' : 'id'];
        if (
          typeof name !== 'string' ||
          name.includes(apiKey) ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(name)
        )
          continue;
        if (models.size >= MAX_MODELS) return result('catalog_partial', [...models].sort());
        models.add(gemini ? name.replace(/^models\//, '') : name);
      }
      const token = gemini ? body['nextPageToken'] : undefined;
      if (token === undefined || token === '') return result('verified', [...models].sort());
      if (typeof token !== 'string' || token.length > 2048 || token.includes(apiKey)) {
        return result('invalid_response');
      }
      url.searchParams.set('pageToken', token);
    } catch {
      return result(signal.aborted ? 'timeout' : 'invalid_response');
    }
  }
  return result('catalog_partial', [...models].sort());
}

export async function processProviderCheck(database: DatabaseClient): Promise<void> {
  const token = randomUUID();
  const check = await database.db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('provider_connection_checks')
      .selectAll()
      .where((eb) =>
        eb.or([
          eb('state', '=', 'queued'),
          eb.and([eb('state', '=', 'running'), eb('lease_expires_at', '<', new Date())]),
        ]),
      )
      .orderBy('created_at', 'asc')
      .forUpdate()
      .skipLocked()
      .executeTakeFirst();
    if (!row) return undefined;
    await trx
      .updateTable('provider_connection_checks')
      .set({
        state: 'running',
        lease_token: token,
        lease_expires_at: new Date(Date.now() + 30_000).toISOString(),
      })
      .where('id', '=', row.id)
      .execute();
    return row;
  });
  if (!check) return;

  let outcome: CheckResult;
  try {
    const credential = await loadManagedCredential(
      database,
      check.workspace_id,
      check.connection_id,
    );
    outcome =
      credential.generation === check.generation
        ? await discoverProviderModels(credential.provider, credential.apiKey)
        : result('connection_changed');
  } catch {
    outcome = result('credential_unavailable');
  }

  await database.db.transaction().execute(async (trx) => {
    const connection = await trx
      .selectFrom('provider_connections')
      .select(['state', 'revision', 'credential_generation'])
      .where('workspace_id', '=', check.workspace_id)
      .where('id', '=', check.connection_id)
      .forUpdate()
      .executeTakeFirst();
    if (
      connection?.state !== 'enabled' ||
      connection.revision !== check.connection_revision ||
      connection.credential_generation !== check.generation
    )
      outcome = result('connection_changed');
    await trx
      .updateTable('provider_connection_checks')
      .set({
        state: ['verified', 'catalog_partial'].includes(outcome.code) ? 'succeeded' : 'failed',
        result_code: outcome.code,
        models: JSON.stringify(outcome.models),
        lease_token: null,
        lease_expires_at: null,
        finished_at: new Date().toISOString(),
      })
      .where('id', '=', check.id)
      .where('lease_token', '=', token)
      .where('lease_expires_at', '>', new Date())
      .execute();
  });
}
