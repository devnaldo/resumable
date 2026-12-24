import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DatabaseConfig } from './config.js';
import type { Database } from './types.js';

export interface CreateDatabaseOptions {
  onPoolError: (error: Error) => void;
  applicationName?: string;
  idleInTransactionTimeoutMs?: number;
}

export interface DatabaseClient {
  db: Kysely<Database>;
  pool: Pool;
  close(): Promise<void>;
}

export function createDatabase(
  config: DatabaseConfig,
  options: CreateDatabaseOptions,
): DatabaseClient {
  const pool = new Pool({
    connectionString: config.connectionString,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    application_name: options.applicationName ?? config.applicationName,
    ...(options.idleInTransactionTimeoutMs === undefined
      ? {}
      : { idle_in_transaction_session_timeout: options.idleInTransactionTimeoutMs }),
  });

  // An idle client error otherwise becomes an uncaught exception.
  pool.on('error', options.onPoolError);
  pool.on('connect', (client) => {
    client.on('error', options.onPoolError);
  });

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });

  let closed = false;

  return {
    db,
    pool,
    async close() {
      if (closed) {
        return;
      }

      closed = true;
      // Kysely initializes its driver lazily. If no query has run, db.destroy()
      // does nothing and would leave this externally supplied pool open. The
      // pool is owned by this factory, so ending it is the authoritative
      // cleanup and also releases clients used by Kysely.
      await pool.end();
    },
  };
}
