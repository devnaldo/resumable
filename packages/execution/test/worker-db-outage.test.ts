import { sql } from 'kysely';
import { getContainerRuntimeClient } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '@resumable/database';
import { ExecutionStore, WorkerRuntime } from '../src/index.js';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForDatabase(client: DatabaseClient, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await client.db.selectNoFrom(sql<number>`1`.as('ok')).execute();
      return;
    } catch {
      await wait(200);
    }
  }
  throw new Error('Database did not recover');
}

async function waitForRun(
  store: ExecutionStore,
  workspaceId: string,
  runId: string,
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await store.getRun(workspaceId, runId);
    if (run.status !== 'running' && run.status !== 'cancel_requested') return run.status;
    await wait(50);
  }
  throw new Error('Run did not finish');
}

describe('worker database outage recovery', () => {
  let database: ExecutionTestDatabase;
  let client: DatabaseClient;
  let store: ExecutionStore;

  beforeAll(async () => {
    database = await startExecutionTestDatabase();
    client = database.client;
    store = new ExecutionStore(client);
  });

  afterAll(async () => {
    await client?.close();
    await database?.container.stop();
  });

  async function seedRun(executionStore: ExecutionStore) {
    const tenant = await seedTenant(client, 'outage');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'a',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 50 } },
        },
      ],
    });
    const run = await executionStore.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    return { tenant, run: run.run };
  }

  it('survives a live PostgreSQL outage, then recovers durably with a fresh connection', async () => {
    const first = await seedRun(store);
    let errors = 0;
    const runtime = new WorkerRuntime(store, {
      workerId: 'outage-worker',
      concurrency: 2,
      leaseMs: 30_000,
      pollIntervalMs: 50,
      pollMaxIntervalMs: 250,
      recoveryIntervalMs: 500,
      logger(event) {
        if (event.type === 'error') errors += 1;
      },
    });
    const running = runtime.run();
    try {
      expect(await waitForRun(store, first.tenant.workspaceId, first.run.id)).toBe('succeeded');
      const durableOutput = (await store.getRun(first.tenant.workspaceId, first.run.id)).output;

      const containers = (await getContainerRuntimeClient()).container;
      const ownedContainer = containers.getById(database.container.getId());
      const errorsBeforeOutage = errors;
      await containers.stop(ownedContainer, { timeout: 2 });
      await expect.poll(() => errors, { timeout: 10_000 }).toBeGreaterThan(errorsBeforeOutage);

      // The worker loop survives the outage; shutdown must still resolve while
      // the database is unavailable.
      await runtime.stop(5_000);
      await expect(running).resolves.toBeUndefined();

      // Drain the dead pool before restarting; the fresh client below must use
      // the restarted container's newly assigned host port.
      await client.close();
      await containers.start(ownedContainer);
      const inspect = await ownedContainer.inspect();
      const hostPort = inspect.NetworkSettings.Ports['5432/tcp']?.[0]?.HostPort;
      if (!hostPort) throw new Error('Restarted PostgreSQL has no mapped port');
      const uri = new URL(database.container.getConnectionUri());
      uri.port = hostPort;

      client = createDatabase(
        toDatabaseConfig(
          parseDatabaseEnvironment({ DATABASE_URL: uri.toString() }),
          'outage-worker-reconnected',
        ),
        { onPoolError: () => undefined },
      );
      await waitForDatabase(client);
      store = new ExecutionStore(client);

      const durable = await store.getRun(first.tenant.workspaceId, first.run.id);
      expect(durable.status).toBe('succeeded');
      expect(durable.output).toEqual(durableOutput);

      const second = await seedRun(store);
      const restarted = new WorkerRuntime(store, {
        workerId: 'outage-worker-restarted',
        concurrency: 2,
        leaseMs: 30_000,
        pollIntervalMs: 50,
        pollMaxIntervalMs: 250,
        recoveryIntervalMs: 500,
      });
      const restartedRunning = restarted.run();
      try {
        expect(await waitForRun(store, second.tenant.workspaceId, second.run.id)).toBe('succeeded');
      } finally {
        await restarted.stop(5_000);
        await expect(restartedRunning).resolves.toBeUndefined();
      }
    } finally {
      await runtime.stop(5_000).catch(() => undefined);
      await running.catch(() => undefined);
    }
  });
});
