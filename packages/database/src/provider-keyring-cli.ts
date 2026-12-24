import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createDatabase } from './client.js';
import { parseDatabaseEnvironment, toDatabaseConfig } from './config.js';
import {
  assertProviderKeyring,
  decryptProviderCredential,
  encryptProviderCredential,
  loadProviderKeyring,
} from './provider-keyring.js';

const BATCH_SIZE = 50;

async function reencrypt(path: string): Promise<void> {
  const ring = await loadProviderKeyring(path);
  const database = createDatabase(
    toDatabaseConfig(parseDatabaseEnvironment(), 'resumable-provider-keyring'),
    { onPoolError: () => console.error('Unable to connect to the credential database.') },
  );
  let total = 0;
  try {
    for (;;) {
      const updated = await database.db.transaction().execute(async (trx) => {
        await assertProviderKeyring(trx, ring);
        const rows = await trx
          .selectFrom('provider_connection_credentials as credential')
          .innerJoin('provider_connections as connection', (join) =>
            join
              .onRef('connection.workspace_id', '=', 'credential.workspace_id')
              .onRef('connection.id', '=', 'credential.connection_id'),
          )
          .selectAll('credential')
          .select('connection.provider')
          .where('credential.key_id', '!=', ring.activeKeyId)
          .orderBy('credential.workspace_id')
          .orderBy('credential.connection_id')
          .limit(BATCH_SIZE)
          .forUpdate('credential')
          .execute();
        for (const row of rows) {
          const identity = {
            workspaceId: row.workspace_id,
            connectionId: row.connection_id,
            provider: row.provider,
            generation: row.generation,
          };
          const secret = decryptProviderCredential(ring, identity, row);
          await trx
            .updateTable('provider_connection_credentials')
            .set(encryptProviderCredential(ring, identity, secret))
            .where('workspace_id', '=', row.workspace_id)
            .where('connection_id', '=', row.connection_id)
            .executeTakeFirstOrThrow();
        }
        return rows.length;
      });
      total += updated;
      if (!updated) break;
    }
    console.log(`Re-encrypted ${total} active credentials.`);
  } finally {
    await database.close();
  }
}

async function main(): Promise<void> {
  const [command, path, output, selected] = process.argv.slice(2);
  if (!path) throw new Error('Missing keyring path.');
  if (command === 'reencrypt' && output === undefined) {
    await reencrypt(path);
    return;
  }

  const existing =
    command === 'init' && output === undefined ? undefined : await loadProviderKeyring(path);
  const keys = Object.fromEntries(
    existing?.keyIds().map((id) => [id, existing.key(id).toString('base64')]) ?? [],
  );
  let activeKeyId: string;
  if (command === 'init' && existing === undefined) {
    activeKeyId = randomUUID();
    keys[activeKeyId] = randomBytes(32).toString('base64');
  } else if (command === 'prepare' && existing && output && !selected) {
    activeKeyId = existing.activeKeyId;
    const newId = randomUUID();
    keys[newId] = randomBytes(32).toString('base64');
    console.log(`Prepared key version ${newId}. The active key did not change.`);
  } else if (
    command === 'activate' &&
    existing &&
    output &&
    selected &&
    Object.hasOwn(keys, selected)
  ) {
    activeKeyId = selected;
  } else {
    throw new Error('Invalid keyring command.');
  }
  await writeFile(output ?? path, `${JSON.stringify({ activeKeyId, keys }, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  console.log('Provider keyring saved.');
}

main().catch(() => {
  console.error(
    'Provider keyring command failed. Use init <new-file>, prepare <source> <new-file>, activate <source> <new-file> <key-id>, or reencrypt <active-file>. Verify file access, database configuration, and key versions.',
  );
  process.exitCode = 1;
});
