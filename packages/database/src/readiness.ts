import { Client } from 'pg';
import type { DatabaseConfig } from './config.js';
import { DatabaseTimeoutError } from './timeout.js';

export class ReadinessAdmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReadinessAdmissionError';
  }
}

export interface DatabaseReadinessProbeOptions {
  maxConcurrent?: number;
}

/**
 * A one-shot, dedicated PostgreSQL client for readiness. It does not consume
 * the application's Kysely pool, so a stuck probe cannot exhaust the pool
 * needed by future requests.
 *
 * Deadlines are enforced by pg's public connectionTimeoutMillis, query_timeout,
 * and statement_timeout options. A final timer destroys the socket to cover
 * peers that accept TCP and then go silent or stall after the handshake.
 */
export class DatabaseReadinessProbe {
  readonly #config: DatabaseConfig;
  readonly #maxConcurrent: number;
  readonly #activeClients = new Set<Client>();
  #active = 0;
  #closed = false;

  constructor(config: DatabaseConfig, options: DatabaseReadinessProbeOptions = {}) {
    this.#config = config;
    this.#maxConcurrent = options.maxConcurrent ?? config.readinessMaxConcurrent;
  }

  async check(timeoutMs = this.#config.readinessTimeoutMs): Promise<void> {
    if (this.#closed) {
      throw new ReadinessAdmissionError('Readiness probe is closed');
    }

    if (this.#active >= this.#maxConcurrent) {
      throw new ReadinessAdmissionError('Readiness probe is busy');
    }

    this.#active += 1;

    try {
      await this.#runProbe(timeoutMs);
    } finally {
      this.#active -= 1;
    }
  }

  async close(): Promise<void> {
    this.#closed = true;

    for (const client of this.#activeClients) {
      this.#destroyClient(client);
    }

    this.#activeClients.clear();
  }

  async #runProbe(timeoutMs: number): Promise<void> {
    const client = new Client({
      connectionString: this.#config.connectionString,
      application_name: `${this.#config.applicationName}-readiness`,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
      statement_timeout: timeoutMs,
    });

    // A destroyed socket or a server-side termination emits an error. The
    // probe result is reported by the rejected connect/query call below.
    client.on('error', () => undefined);
    this.#activeClients.add(client);

    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      this.#destroyClient(client);
    }, timeoutMs);

    try {
      await client.connect();
      await client.query('SELECT 1');

      if (timedOut) {
        throw new DatabaseTimeoutError(timeoutMs);
      }
    } catch (error) {
      if (timedOut) {
        throw new DatabaseTimeoutError(timeoutMs);
      }

      throw error;
    } finally {
      clearTimeout(deadline);
      this.#activeClients.delete(client);
      this.#disposeClient(client);
    }
  }

  #destroyClient(client: Client): void {
    try {
      if (!client.connection.stream.destroyed) {
        client.connection.stream.destroy(new DatabaseTimeoutError(this.#config.readinessTimeoutMs));
      }
    } catch {
      // The socket may not have been created yet; nothing remains to clean up.
    }
  }

  /**
   * Readiness is one-shot. We do not wait for pg's graceful Terminate handshake:
   * a silent peer can leave client.end() pending indefinitely. Closing the
   * socket is the deterministic resource release.
   */
  #disposeClient(client: Client): void {
    try {
      void client.end().catch(() => undefined);
    } catch {
      // Ignore synchronous end errors.
    }

    this.#destroyClient(client);
  }
}
