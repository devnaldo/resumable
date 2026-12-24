import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';
import type { DatabaseClient } from '@resumable/database';
import { createWorkspace, jsonHeaders, register, sessionHeaders } from './helpers/auth-client.js';
import { startTestApplication } from './helpers/start-test-application.js';

it('isolates connections, encrypts credentials, and fences concurrent lifecycle writes', async () => {
  const app = await startTestApplication();
  const dir = await mkdtemp(join(tmpdir(), 'resumable-connection-http-'));
  const ring = join(dir, 'ring.json');
  const secret = 'synthetic-credential-sentinel';
  try {
    const owner = (await register(app.baseUrl)).session!;
    const outsider = (await register(app.baseUrl)).session!;
    const { body } = await createWorkspace(app.baseUrl, owner, 'Managed providers');
    const workspaceId = body['id'] as string;
    const url = `${app.baseUrl}/api/v1/workspaces/${workspaceId}/connections`;
    const mutate = (path: string, data: unknown, method = 'POST') =>
      fetch(url + path, {
        method,
        headers: jsonHeaders(owner),
        body: JSON.stringify(data),
      });
    vi.stubEnv('RESUMABLE_PROVIDER_KEYRING_FILE', join(dir, 'missing'));
    const input = { name: 'Gemini test', provider: 'gemini', apiKey: secret };
    const unavailable = await mutate('', input);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain(secret);
    await writeFile(
      ring,
      JSON.stringify({ activeKeyId: 'test', keys: { test: randomBytes(32).toString('base64') } }),
      { mode: 0o600 },
    );
    vi.stubEnv('RESUMABLE_PROVIDER_KEYRING_FILE', ring);
    const created = await mutate('', input);
    expect(created.status).toBe(201);
    const text = await created.text();
    expect(text).not.toContain(secret);
    const { id } = JSON.parse(text) as { id: string };
    expect((await fetch(`${url}/${id}`, { headers: sessionHeaders(outsider) })).status).toBe(403);
    const database = app.app.get<DatabaseClient>(DATABASE_CLIENT).db;
    const encrypted = await database
      .selectFrom('provider_connection_credentials')
      .selectAll()
      .where('connection_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(encrypted.ciphertext).toBeInstanceOf(Buffer);
    expect(encrypted.ciphertext.includes(secret)).toBe(false);
    const check = await mutate(`/${id}/checks`, {});
    expect(check.status).toBe(202);
    expect(await check.json()).toMatchObject({ state: 'queued' });
    const rotations = await Promise.all([
      mutate(`/${id}/rotate`, { expectedRevision: 1, apiKey: 'synthetic-rotation-first' }),
      mutate(`/${id}/rotate`, { expectedRevision: 1, apiKey: 'synthetic-rotation-second' }),
    ]);
    expect(rotations.map((response) => response.status).sort()).toEqual([200, 409]);
    expect((await mutate(`/${id}/disable`, { expectedRevision: 2 })).status).toBe(200);
    expect((await mutate(`/${id}/revoke`, { expectedRevision: 3 })).status).toBe(200);
    expect(
      await database
        .selectFrom('provider_connection_credentials')
        .select('connection_id')
        .where('connection_id', '=', id)
        .execute(),
    ).toEqual([]);
    const deleted = await mutate(`/${id}`, { expectedRevision: 4 }, 'DELETE');
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ state: 'deleted' });
    expect(await (await fetch(url, { headers: sessionHeaders(owner) })).json()).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await app.app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
