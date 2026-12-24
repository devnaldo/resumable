import { createDatabase } from './client.js';
import { parseDatabaseEnvironment, toDatabaseConfig } from './config.js';
import { formatSafeError } from './errors.js';
import { getMigrationStatus, migrateDownOne, migrateToLatest } from './migrator.js';

type MigrationCommand = 'latest' | 'status' | 'down';

function readCommand(): MigrationCommand {
  const command = process.argv[2] ?? 'latest';

  if (command === 'latest' || command === 'status' || command === 'down') {
    return command;
  }

  throw new Error(`Unknown migration command: ${command}. Use latest, status, or down.`);
}

async function main(): Promise<void> {
  const command = readCommand();
  const environment = parseDatabaseEnvironment();
  const client = createDatabase(toDatabaseConfig(environment, 'resumable-migrations'), {
    onPoolError: (error) => {
      console.error(`PostgreSQL pool error (${formatSafeError(error)})`);
    },
  });

  try {
    if (command === 'status') {
      const migrations = await getMigrationStatus(client.db);
      for (const migration of migrations) {
        console.log(
          `${migration.name}: ${migration.executedAt ? migration.executedAt.toISOString() : 'pending'}`,
        );
      }
      return;
    }

    const results =
      command === 'down' ? await migrateDownOne(client.db) : await migrateToLatest(client.db);

    if (results.length === 0) {
      console.log('No migrations to execute.');
      return;
    }

    for (const result of results) {
      console.log(`${result.direction} ${result.migrationName}: ${result.status}`);
    }
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Database migration failed: ${formatSafeError(error)}`);
  process.exitCode = 1;
});
