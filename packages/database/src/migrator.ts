import type { Kysely } from 'kysely';
import { Migrator, type MigrationInfo, type MigrationResult } from 'kysely/migration';
import { StaticMigrationProvider } from './migrations/index.js';
import type { Database } from './types.js';

export function createMigrator(db: Kysely<Database>): Migrator {
  return new Migrator({
    db,
    provider: new StaticMigrationProvider(),
  });
}

export async function migrateToLatest(db: Kysely<Database>): Promise<MigrationResult[]> {
  const { error, results } = await createMigrator(db).migrateToLatest();

  if (error) {
    throw error instanceof Error ? error : new Error('Database migration failed');
  }

  return results ?? [];
}

export async function migrateDownOne(db: Kysely<Database>): Promise<MigrationResult[]> {
  const { error, results } = await createMigrator(db).migrateDown();

  if (error) {
    throw error instanceof Error ? error : new Error('Database migration failed');
  }

  return results ?? [];
}

export async function getMigrationStatus(db: Kysely<Database>): Promise<MigrationInfo[]> {
  return [...(await createMigrator(db).getMigrations())];
}
