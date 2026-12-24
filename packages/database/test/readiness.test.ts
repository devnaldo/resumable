import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DatabaseReadinessProbe,
  DatabaseTimeoutError,
  ReadinessAdmissionError,
  createDatabase,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseConfig,
} from '../src/index.js';
import { startSilentPeer, startStallingProxy } from './helpers/tcp-peers.js';

function makeConfig(
  connectionString: string,
  overrides: {
    poolMax?: number;
    connectionTimeoutMs?: number;
    readinessTimeoutMs?: number;
    readinessMaxConcurrent?: number;
  } = {},
): DatabaseConfig {
  return toDatabaseConfig(
    parseDatabaseEnvironment({
      DATABASE_URL: connectionString,
      DATABASE_POOL_MAX: String(overrides.poolMax ?? 10),
      DATABASE_CONNECTION_TIMEOUT_MS: String(overrides.connectionTimeoutMs ?? 1_000),
      DATABASE_READINESS_TIMEOUT_MS: String(overrides.readinessTimeoutMs ?? 500),
      DATABASE_READINESS_MAX_CONCURRENT: String(overrides.readinessMaxConcurrent ?? 1),
    }),
    'resumable-readiness-tests',
  );
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await wait(10);
  }

  throw new Error('Condition was not met before timeout');
}

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';

describe('bounded PostgreSQL readiness', () => {
  let container: StartedPostgreSqlContainer;
  let host: string;
  let port: number;
  let baseUrl: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_test')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();
    host = container.getHost();
    port = container.getPort();
    baseUrl = `postgres://resumable:resumable@${host}:${port}/resumable_test`;
  });

  afterAll(async () => {
    await container?.stop();
  });

  it('bounds a silent TCP peer and closes its socket', async () => {
    const peer = await startSilentPeer();
    const probe = new DatabaseReadinessProbe(
      makeConfig(`postgres://u:p@127.0.0.1:${peer.port}/db`, {
        connectionTimeoutMs: 1_000,
        readinessTimeoutMs: 200,
      }),
    );

    try {
      const started = Date.now();
      await expect(probe.check(200)).rejects.toBeInstanceOf(DatabaseTimeoutError);
      expect(Date.now() - started).toBeLessThan(1_000);

      await wait(200);
      expect(peer.openSockets()).toBe(0);
    } finally {
      await probe.close();
      await peer.close();
    }
  });

  it('bounds a post-handshake query stall and recovers on the next probe', async () => {
    const proxy = await startStallingProxy(host, port);
    const probe = new DatabaseReadinessProbe(
      makeConfig(`postgres://resumable:resumable@127.0.0.1:${proxy.port}/resumable_test`, {
        connectionTimeoutMs: 1_000,
        readinessTimeoutMs: 250,
      }),
    );

    try {
      proxy.setStall(true);
      const started = Date.now();
      await expect(probe.check(250)).rejects.toBeInstanceOf(DatabaseTimeoutError);
      expect(Date.now() - started).toBeLessThan(1_000);

      await wait(200);
      expect(proxy.openSockets()).toBe(0);

      proxy.setStall(false);
      await expect(probe.check(1_000)).resolves.toBeUndefined();
    } finally {
      await probe.close();
      await proxy.close();
    }
  });

  it('rejects concurrent probes when admission is full', async () => {
    const proxy = await startStallingProxy(host, port);
    const probe = new DatabaseReadinessProbe(
      makeConfig(`postgres://resumable:resumable@127.0.0.1:${proxy.port}/resumable_test`, {
        connectionTimeoutMs: 1_000,
        readinessTimeoutMs: 250,
        readinessMaxConcurrent: 1,
      }),
    );

    try {
      proxy.setStall(true);
      const first = probe.check(250);
      await waitFor(() => proxy.connectionCount() > 0);

      await expect(probe.check(250)).rejects.toBeInstanceOf(ReadinessAdmissionError);
      await expect(first).rejects.toBeInstanceOf(DatabaseTimeoutError);

      proxy.setStall(false);
      await expect(probe.check(1_000)).resolves.toBeUndefined();
    } finally {
      await probe.close();
      await proxy.close();
    }
  });

  it('does not depend on the application Kysely pool being available', async () => {
    const saturated = createDatabase(makeConfig(baseUrl, { poolMax: 1 }), {
      onPoolError: () => undefined,
    });
    const held = await saturated.pool.connect();
    const probe = new DatabaseReadinessProbe(makeConfig(baseUrl));

    try {
      await expect(probe.check(1_000)).resolves.toBeUndefined();
    } finally {
      held.release();
      await probe.close();
      await saturated.close();
    }
  });

  it('closes an in-flight probe without waiting for a silent peer', async () => {
    const peer = await startSilentPeer();
    const probe = new DatabaseReadinessProbe(
      makeConfig(`postgres://u:p@127.0.0.1:${peer.port}/db`, {
        connectionTimeoutMs: 5_000,
        readinessTimeoutMs: 5_000,
      }),
    );

    try {
      const pending = probe.check(5_000);
      await waitFor(() => peer.connectionCount() > 0);

      const started = Date.now();
      await probe.close();
      await expect(pending).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(1_000);

      await wait(200);
      expect(peer.openSockets()).toBe(0);
      await expect(probe.check(100)).rejects.toBeInstanceOf(ReadinessAdmissionError);
    } finally {
      await probe.close();
      await peer.close();
    }
  });
});
