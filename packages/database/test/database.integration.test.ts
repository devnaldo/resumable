import { sql } from 'kysely';
import { Client } from 'pg';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DatabaseReadinessProbe,
  createDatabase,
  getMigrationStatus,
  migrateDownOne,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
  type DatabaseConfig,
} from '../src/index.js';

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const MIGRATIONS = [
  '0001_create_app_metadata',
  '0002_create_auth_tables',
  '0003_create_workflow_tables',
  '0004_adjust_workflow_definition_size',
  '0005_enforce_workspace_ownership',
  '0006_enforce_workflow_version_immutability',
  '0007_create_execution_tables',
  '0008_add_task_effect_safety',
  '0009_harden_execution_invariants',
  '0010_create_execution_model_calls',
  '0011_create_agent_tables',
  '0012_create_budget_tables',
  '0013_create_execution_replays',
  '0014_budget_reservation_source',
  '0015_create_approvals_and_resolutions',
  '0016_allow_operator_task_rearm',
  '0017_create_workflow_editor_tables',
  '0018_create_provider_connections',
];

describe('PostgreSQL database foundation', () => {
  let container: StartedPostgreSqlContainer;
  let client: DatabaseClient;
  let config: DatabaseConfig;
  let probe: DatabaseReadinessProbe;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_test')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();

    const environment = parseDatabaseEnvironment({
      DATABASE_URL: container.getConnectionUri(),
      DATABASE_CONNECTION_TIMEOUT_MS: '1000',
      DATABASE_READINESS_TIMEOUT_MS: '1000',
    });

    config = toDatabaseConfig(environment, 'resumable-database-tests');
    client = createDatabase(config, {
      onPoolError: () => undefined,
    });
    probe = new DatabaseReadinessProbe(config);

    await migrateToLatest(client.db);
  });

  afterAll(async () => {
    await probe?.close();
    await client?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    await client.db.deleteFrom('app_metadata').where('key', 'like', 'test:%').execute();
  });

  it('connects and executes a bounded readiness query', async () => {
    await expect(probe.check(1_000)).resolves.toBeUndefined();
  });

  it('releases locks held by an idle worker transaction at the PostgreSQL timeout', async () => {
    const worker = createDatabase(config, {
      onPoolError: () => undefined,
      idleInTransactionTimeoutMs: 500,
    });
    const connection = await worker.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SELECT pg_advisory_xact_lock(51607, 15)');

      await client.db.transaction().execute(async (trx) => {
        await sql`SET LOCAL statement_timeout = '3s'`.execute(trx);
        await sql`SELECT pg_advisory_xact_lock(51607, 15)`.execute(trx);
      });
    } finally {
      connection.release(true);
      await worker.close();
    }
  });

  it('records the applied migration and initial metadata row', async () => {
    const migrations = await getMigrationStatus(client.db);
    const row = await client.db
      .selectFrom('app_metadata')
      .select(['key', 'value'])
      .where('key', '=', 'schema_owner')
      .executeTakeFirstOrThrow();

    expect(migrations).toEqual(
      MIGRATIONS.map((name) => expect.objectContaining({ name, executedAt: expect.any(Date) })),
    );
    expect(row).toEqual({ key: 'schema_owner', value: 'resumable' });
  });

  it('does not re-run an already applied migration', async () => {
    await expect(migrateToLatest(client.db)).resolves.toEqual([]);
  });

  it('supports typed insert, select, and update queries', async () => {
    await client.db
      .insertInto('app_metadata')
      .values({ key: 'test:typed', value: 'first' })
      .execute();

    const inserted = await client.db
      .selectFrom('app_metadata')
      .select(['key', 'value', 'updated_at'])
      .where('key', '=', 'test:typed')
      .executeTakeFirstOrThrow();

    expect(inserted.key).toBe('test:typed');
    expect(inserted.value).toBe('first');
    expect(inserted.updated_at).toBeInstanceOf(Date);

    await client.db
      .updateTable('app_metadata')
      .set({ value: 'second' })
      .where('key', '=', 'test:typed')
      .execute();

    const updated = await client.db
      .selectFrom('app_metadata')
      .select('value')
      .where('key', '=', 'test:typed')
      .executeTakeFirstOrThrow();

    expect(updated.value).toBe('second');
  });

  it('commits a transaction', async () => {
    await client.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('app_metadata')
        .values({ key: 'test:commit', value: 'committed' })
        .execute();
    });

    const row = await client.db
      .selectFrom('app_metadata')
      .select('value')
      .where('key', '=', 'test:commit')
      .executeTakeFirst();

    expect(row?.value).toBe('committed');
  });

  it('rolls back a failed transaction', async () => {
    await expect(
      client.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('app_metadata')
          .values({ key: 'test:rollback', value: 'must-not-persist' })
          .execute();
        throw new Error('intentional rollback');
      }),
    ).rejects.toThrow('intentional rollback');

    const row = await client.db
      .selectFrom('app_metadata')
      .select('key')
      .where('key', '=', 'test:rollback')
      .executeTakeFirst();

    expect(row).toBeUndefined();
  });

  it('rejects queries after the pool is closed', async () => {
    const environment = parseDatabaseEnvironment({
      DATABASE_URL: container.getConnectionUri(),
      DATABASE_CONNECTION_TIMEOUT_MS: '1000',
    });
    const disposable = createDatabase(toDatabaseConfig(environment), {
      onPoolError: () => undefined,
    });

    await expect(
      disposable.db.selectNoFrom(sql<number>`1`.as('ok')).execute(),
    ).resolves.toHaveLength(1);

    await disposable.close();

    await expect(disposable.db.selectNoFrom(sql<number>`1`.as('ok')).execute()).rejects.toThrow();
  });

  it('fails clearly when PostgreSQL is unreachable', async () => {
    const environment = parseDatabaseEnvironment({
      DATABASE_URL: 'postgres://resumable:local@127.0.0.1:1/resumable',
      DATABASE_CONNECTION_TIMEOUT_MS: '250',
    });
    const unavailable = createDatabase(toDatabaseConfig(environment), {
      onPoolError: () => undefined,
    });

    try {
      await expect(
        unavailable.db.selectNoFrom(sql<number>`1`.as('ok')).execute(),
      ).rejects.toThrow();
    } finally {
      await unavailable.close();
    }
  });

  it('serializes concurrent migrators on an empty database', async () => {
    const adminUrl = new URL(container.getConnectionUri());
    adminUrl.pathname = '/postgres';
    const admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query('CREATE DATABASE resumable_concurrent');
    } finally {
      await admin.end();
    }

    const concurrentUrl = new URL(container.getConnectionUri());
    concurrentUrl.pathname = '/resumable_concurrent';
    const environment = parseDatabaseEnvironment({
      DATABASE_URL: concurrentUrl.toString(),
      DATABASE_CONNECTION_TIMEOUT_MS: '1000',
    });
    const configForConcurrent = toDatabaseConfig(environment, 'resumable-concurrent-tests');
    const first = createDatabase(configForConcurrent, { onPoolError: () => undefined });
    const second = createDatabase(configForConcurrent, { onPoolError: () => undefined });

    try {
      const [firstResults, secondResults] = await Promise.all([
        migrateToLatest(first.db),
        migrateToLatest(second.db),
      ]);
      const applied = [...firstResults, ...secondResults].filter(
        (result) => result.direction === 'Up' && result.status === 'Success',
      );
      expect(applied).toHaveLength(MIGRATIONS.length);

      const rows = await sql<{ name: string }>`
        select name from kysely_migration order by name
      `.execute(first.db);
      expect(rows.rows).toEqual(MIGRATIONS.map((name) => ({ name })));
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('rolls back through the workflow size change and reapplies the migrations', async () => {
    const migrations = MIGRATIONS.slice(3);
    const workflowId = await client.db.transaction().execute(async (trx) => {
      const { id: userId } = await trx
        .insertInto('users')
        .values({
          email: 'workflow-size@example.com',
          display_name: 'Workflow size test',
          password_hash: 'not-a-real-hash',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const { id: workspaceId } = await trx
        .insertInto('workspaces')
        .values({ name: 'Workflow size test', created_by: userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspaceId, user_id: userId, role: 'owner' })
        .execute();
      const { id } = await trx
        .insertInto('workflows')
        .values({ workspace_id: workspaceId, name: 'Workflow size test', created_by: userId })
        .returning('id')
        .executeTakeFirstOrThrow();

      const definition = { values: Array<number>(24_000).fill(0) };
      expect(Buffer.byteLength(JSON.stringify(definition))).toBeLessThan(65_536);
      const stored = await trx
        .insertInto('workflow_versions')
        .values({
          workflow_id: id,
          version: 1,
          definition,
          definition_hash: 'a'.repeat(64),
          created_by: userId,
        })
        .returning(sql<number>`octet_length(definition::text)`.as('bytes'))
        .executeTakeFirstOrThrow();
      expect(stored.bytes).toBeGreaterThan(65_536);
      return id;
    });

    for (const migrationName of migrations.slice(1).toReversed()) {
      await expect(migrateDownOne(client.db)).resolves.toEqual([
        expect.objectContaining({ migrationName, direction: 'Down', status: 'Success' }),
      ]);
    }

    await expect(migrateDownOne(client.db)).rejects.toMatchObject({ code: '23514' });
    const afterFailedDown = await getMigrationStatus(client.db);
    expect(afterFailedDown.find(({ name }) => name === migrations[0])?.executedAt).toBeInstanceOf(
      Date,
    );
    await expect(
      client.db
        .selectFrom('workflow_versions')
        .select('version')
        .where('workflow_id', '=', workflowId)
        .execute(),
    ).resolves.toEqual([{ version: 1 }]);
    await client.db.deleteFrom('workflows').where('id', '=', workflowId).execute();
    await expect(migrateDownOne(client.db)).resolves.toEqual([
      expect.objectContaining({
        migrationName: migrations[0],
        direction: 'Down',
        status: 'Success',
      }),
    ]);

    const afterDown = await getMigrationStatus(client.db);
    expect(afterDown.filter((migration) => !migration.executedAt).map(({ name }) => name)).toEqual(
      migrations,
    );

    await expect(migrateToLatest(client.db)).resolves.toEqual(
      migrations.map((migrationName) =>
        expect.objectContaining({ migrationName, direction: 'Up', status: 'Success' }),
      ),
    );
  });
});
