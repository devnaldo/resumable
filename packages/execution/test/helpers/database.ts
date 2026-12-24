import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  createDatabase,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '@resumable/database';

export const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';

export interface ExecutionTestDatabase {
  container: StartedPostgreSqlContainer;
  client: DatabaseClient;
}

export async function startExecutionTestDatabase(): Promise<ExecutionTestDatabase> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase('resumable_execution')
    .withUsername('resumable')
    .withPassword('resumable')
    .start();

  const client = createDatabase(
    toDatabaseConfig(
      parseDatabaseEnvironment({ DATABASE_URL: container.getConnectionUri() }),
      'resumable-execution-tests',
    ),
    { onPoolError: () => undefined },
  );
  await migrateToLatest(client.db);
  return { container, client };
}

export async function seedTenant(
  client: DatabaseClient,
  label: string,
): Promise<{ userId: string; workspaceId: string }> {
  return client.db.transaction().execute(async (trx) => {
    const user = await trx
      .insertInto('users')
      .values({
        email: `${label}-${Date.now()}-${Math.random()}@example.com`,
        password_hash: 'not-a-real-hash',
        display_name: label,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const workspace = await trx
      .insertInto('workspaces')
      .values({ name: `${label} workspace`, created_by: user.id })
      .returning('id')
      .executeTakeFirstOrThrow();

    await trx
      .insertInto('workspace_memberships')
      .values({ workspace_id: workspace.id, user_id: user.id, role: 'owner' })
      .execute();

    return { userId: user.id, workspaceId: workspace.id };
  });
}

export async function seedWorkflow(
  client: DatabaseClient,
  workspaceId: string,
  userId: string,
  definition: Record<string, unknown>,
): Promise<{ workflowId: string; versionId: string; version: number }> {
  const workflow = await client.db
    .insertInto('workflows')
    .values({
      workspace_id: workspaceId,
      name: `Workflow ${Date.now()}-${Math.random()}`,
      created_by: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const version = await client.db
    .insertInto('workflow_versions')
    .values({
      workflow_id: workflow.id,
      version: 1,
      definition,
      definition_hash: 'a'.repeat(64),
      created_by: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  return { workflowId: workflow.id, versionId: version.id, version: 1 };
}
