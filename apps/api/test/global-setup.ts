import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import {
  createDatabase,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
} from '@resumable/database';

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject): Promise<void> {
  try {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_test')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();

    const connectionUrl = container.getConnectionUri();
    const client = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: connectionUrl }),
        'resumable-api-tests',
      ),
      { onPoolError: () => undefined },
    );

    try {
      await migrateToLatest(client.db);
    } finally {
      await client.close();
    }

    project.provide('databaseConnectionUrl', connectionUrl);
  } catch (error) {
    await teardown();
    throw error;
  }
}

export async function teardown(): Promise<void> {
  await container?.stop();
  container = undefined;
}
