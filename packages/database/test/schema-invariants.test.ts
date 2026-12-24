import { sql } from 'kysely';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '../src/index.js';

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const DEFINITION_HASH = 'a'.repeat(64);

describe('schema-level security invariants', () => {
  let container: StartedPostgreSqlContainer;
  let client: DatabaseClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_invariants')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();

    client = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: container.getConnectionUri() }),
        'resumable-schema-tests',
      ),
      { onPoolError: () => undefined },
    );

    await migrateToLatest(client.db);
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  async function createUser(email: string): Promise<string> {
    const user = await client.db
      .insertInto('users')
      .values({
        email,
        password_hash: 'not-a-real-hash',
        display_name: email.split('@')[0] ?? 'user',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return user.id;
  }

  async function createWorkspace(ownerId: string, name: string): Promise<string> {
    return client.db.transaction().execute(async (trx) => {
      const workspace = await trx
        .insertInto('workspaces')
        .values({ name, created_by: ownerId })
        .returning('id')
        .executeTakeFirstOrThrow();

      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspace.id, user_id: ownerId, role: 'owner' })
        .execute();

      return workspace.id;
    });
  }

  it('enforces normalized unique user emails in PostgreSQL', async () => {
    const email = `unique-${Date.now()}@example.com`;
    await createUser(email);

    await expect(createUser(email)).rejects.toMatchObject({ code: '23505' });
    await expect(createUser(email.toUpperCase())).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects removing or demoting the last workspace owner at the database level', async () => {
    const ownerId = await createUser(`owner-${Date.now()}@example.com`);
    const workspaceId = await createWorkspace(ownerId, 'Owner invariant');

    await expect(
      client.db
        .deleteFrom('workspace_memberships')
        .where('workspace_id', '=', workspaceId)
        .where('user_id', '=', ownerId)
        .execute(),
    ).rejects.toThrow(/retain at least one owner/i);

    await expect(
      client.db
        .updateTable('workspace_memberships')
        .set({ role: 'member' })
        .where('workspace_id', '=', workspaceId)
        .where('user_id', '=', ownerId)
        .execute(),
    ).rejects.toThrow(/retain at least one owner/i);
  });

  it('requires an initial owner by commit and permits an atomic ownership transfer', async () => {
    const creator = await createUser('ownership-creator@example.com');
    const successor = await createUser('ownership-successor@example.com');

    await expect(
      client.db
        .insertInto('workspaces')
        .values({ name: 'Missing initial owner', created_by: creator })
        .execute(),
    ).rejects.toMatchObject({ code: 'P0001' });

    const workspaceId = await createWorkspace(creator, 'Ownership transfer');
    await client.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('workspace_memberships')
        .set({ role: 'member' })
        .where('workspace_id', '=', workspaceId)
        .where('user_id', '=', creator)
        .execute();
      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspaceId, user_id: successor, role: 'owner' })
        .execute();
    });

    await expect(
      client.db.deleteFrom('users').where('id', '=', successor).execute(),
    ).rejects.toMatchObject({ code: 'P0001' });
    await expect(
      client.db
        .selectFrom('workspace_memberships')
        .select('user_id')
        .where('workspace_id', '=', workspaceId)
        .where('role', '=', 'owner')
        .execute(),
    ).resolves.toEqual([{ user_id: successor }]);
  });

  it.each(['read committed', 'repeatable read'] as const)(
    'serializes concurrent ownership reductions under %s',
    async (isolation) => {
      const first = await createUser(`first-${isolation.replace(' ', '-')}@example.com`);
      const second = await createUser(`second-${isolation.replace(' ', '-')}@example.com`);
      const workspaceId = await createWorkspace(first, 'Concurrent ownership');
      await client.db
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspaceId, user_id: second, role: 'owner' })
        .execute();

      let releaseBoth!: () => void;
      const bothChanged = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      let changed = 0;
      const reduceOwner = (userId: string) =>
        client.db
          .transaction()
          .setIsolationLevel(isolation)
          .execute(async (trx) => {
            await trx
              .updateTable('workspace_memberships')
              .set({ role: 'member' })
              .where('workspace_id', '=', workspaceId)
              .where('user_id', '=', userId)
              .execute();
            changed += 1;
            if (changed === 2) releaseBoth();
            await bothChanged;
          });

      const results = await Promise.allSettled([reduceOwner(first), reduceOwner(second)]);
      expect(results).toContainEqual({ status: 'fulfilled', value: undefined });
      expect(results).toContainEqual({
        status: 'rejected',
        reason: expect.objectContaining({
          code: isolation === 'repeatable read' ? '40001' : 'P0001',
        }),
      });
      await expect(
        client.db
          .selectFrom('workspace_memberships')
          .select('user_id')
          .where('workspace_id', '=', workspaceId)
          .where('role', '=', 'owner')
          .execute(),
      ).resolves.toHaveLength(1);
    },
  );

  it('rejects unsupported API-key scopes at the database level', async () => {
    const ownerId = await createUser(`scopes-${Date.now()}@example.com`);
    const workspaceId = await createWorkspace(ownerId, 'Scope invariant');

    await expect(
      client.db
        .insertInto('api_keys')
        .values({
          workspace_id: workspaceId,
          created_by: ownerId,
          name: 'invalid',
          key_prefix: `df_invalid_${Date.now()}`,
          key_hash: 'b'.repeat(64),
          scopes: ['unsupported:scope'],
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('allows cascaded parent deletion while keeping direct version mutation blocked', async () => {
    const ownerId = await createUser(`cascade-${Date.now()}@example.com`);
    const workspaceId = await createWorkspace(ownerId, 'Cascade workspace');
    const workflow = await client.db
      .insertInto('workflows')
      .values({
        workspace_id: workspaceId,
        name: 'Cascade workflow',
        description: '',
        created_by: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await client.db
      .insertInto('workflow_versions')
      .values({
        workflow_id: workflow.id,
        version: 1,
        definition: { schemaVersion: '1', nodes: [] },
        definition_hash: DEFINITION_HASH,
        created_by: ownerId,
      })
      .execute();

    await client.db.deleteFrom('workspaces').where('id', '=', workspaceId).execute();

    const remaining = await client.db
      .selectFrom('workflow_versions')
      .select(sql<number>`count(*)`.as('count'))
      .where('workflow_id', '=', workflow.id)
      .executeTakeFirstOrThrow();
    expect(Number(remaining.count)).toBe(0);
  });

  it('keeps workflow versions immutable and uniquely numbered', async () => {
    const ownerId = await createUser(`workflow-${Date.now()}@example.com`);
    const workspaceId = await createWorkspace(ownerId, 'Workflow invariant');
    const workflow = await client.db
      .insertInto('workflows')
      .values({ workspace_id: workspaceId, name: 'Immutable workflow', created_by: ownerId })
      .returning('id')
      .executeTakeFirstOrThrow();

    await client.db
      .insertInto('workflow_versions')
      .values({
        workflow_id: workflow.id,
        version: 1,
        definition: { schemaVersion: '1', nodes: [] },
        definition_hash: DEFINITION_HASH,
        created_by: ownerId,
      })
      .execute();

    await expect(
      client.db
        .updateTable('workflow_versions')
        .set({ definition: sql`'{"changed":true}'::jsonb` })
        .where('workflow_id', '=', workflow.id)
        .execute(),
    ).rejects.toThrow(/immutable/i);

    await expect(
      client.db.deleteFrom('workflow_versions').where('workflow_id', '=', workflow.id).execute(),
    ).rejects.toThrow(/immutable/i);

    // Execution-run foreign keys also prevent truncate before the immutable
    // trigger can fire; either rejection protects version history.
    await expect(sql`truncate workflow_versions`.execute(client.db)).rejects.toThrow(
      /immutable|foreign key constraint/i,
    );

    await expect(
      client.db
        .insertInto('workflow_versions')
        .values({
          workflow_id: workflow.id,
          version: 1,
          definition: { schemaVersion: '1', nodes: [] },
          definition_hash: DEFINITION_HASH,
          created_by: ownerId,
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
