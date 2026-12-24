import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutorRegistry } from '@resumable/engine';
import { ExecutionStore, WorkerRuntime, type WorkerEvent } from '../src/index.js';
import {
  createDatabase,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRun(
  store: ExecutionStore,
  workspaceId: string,
  runId: string,
  timeoutMs = 20_000,
): Promise<Awaited<ReturnType<ExecutionStore['getRun']>>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await store.getRun(workspaceId, runId);
    if (run.status !== 'running' && run.status !== 'cancel_requested') return run;
    await wait(25);
  }
  const run = await store.getRun(workspaceId, runId);
  const tasks = await store.listTasks(workspaceId, runId);
  const events = await store.listEvents(workspaceId, runId, '0', 200);
  throw new Error(
    `Run did not finish before timeout: ${JSON.stringify({
      run: { status: run.status, error: run.error },
      tasks: tasks.map((task) => ({
        nodeId: task.nodeId,
        status: task.status,
        attemptCount: task.attemptCount,
        error: task.error,
      })),
      events: events.map((event) => event.type),
    })}`,
  );
}

describe('concurrent worker runtime', () => {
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

  async function seedRun(taskCount: number, delayMs = 50) {
    const tenant = await seedTenant(client, 'worker');
    const nodes = Array.from({ length: taskCount }, (_, index) => ({
      id: `node_${index}`,
      type: 'tool',
      outputs: ['value'],
      config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs } },
      ...(index === taskCount - 1 && taskCount > 1
        ? { dependencies: Array.from({ length: taskCount - 1 }, (_, dep) => `node_${dep}`) }
        : {}),
    }));
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes,
    });
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    return { tenant, run: run.run };
  }

  it('lets two independent runtimes execute and fan in without duplicate attempts', async () => {
    const { tenant, run } = await seedRun(6, 40);
    const events: WorkerEvent[] = [];
    const logger = (event: WorkerEvent) => events.push(event);

    const first = new WorkerRuntime(store, {
      workerId: 'worker-a',
      concurrency: 2,
      leaseMs: 30_000,
      pollIntervalMs: 25,
      pollMaxIntervalMs: 200,
      logger,
    });
    const second = new WorkerRuntime(store, {
      workerId: 'worker-b',
      concurrency: 2,
      leaseMs: 30_000,
      pollIntervalMs: 25,
      pollMaxIntervalMs: 200,
      logger,
    });

    const firstRun = first.run();
    const secondRun = second.run();
    const finished = await waitForRun(store, tenant.workspaceId, run.id);
    await Promise.all([first.stop(5_000), second.stop(5_000)]);
    await Promise.all([firstRun, secondRun]);

    expect(finished.status).toBe('succeeded');
    const tasks = await store.listTasks(tenant.workspaceId, run.id);
    expect(tasks).toHaveLength(6);
    expect(tasks.every((task) => task.status === 'succeeded' && task.attemptCount === 1)).toBe(
      true,
    );

    const claimed = events.filter((event) => event.type === 'claimed');
    const completed = events.filter((event) => event.type === 'completed');
    expect(claimed).toHaveLength(6);
    expect(completed).toHaveLength(6);
    expect(new Set(claimed.map((event) => event.taskId)).size).toBe(6);
  });

  it('honors a worker concurrency of one', async () => {
    const { tenant, run } = await seedRun(4, 25);
    const events: WorkerEvent[] = [];
    const runtime = new WorkerRuntime(store, {
      workerId: 'worker-serial',
      concurrency: 1,
      leaseMs: 30_000,
      pollIntervalMs: 20,
      pollMaxIntervalMs: 100,
      logger: (event) => events.push(event),
    });
    const running = runtime.run();
    await waitForRun(store, tenant.workspaceId, run.id);
    await runtime.stop(5_000);
    await running;

    const sequence = events
      .filter((event) => event.type === 'claimed' || event.type === 'completed')
      .map((event) => event.type);
    for (let index = 0; index < sequence.length; index += 2) {
      expect(sequence[index]).toBe('claimed');
      expect(sequence[index + 1]).toBe('completed');
    }
  });

  it('leaves an in-flight attempt recoverable when shutdown aborts execution', async () => {
    const { tenant, run } = await seedRun(1, 2_000);
    const runtime = new WorkerRuntime(store, {
      workerId: 'worker-recoverable-shutdown',
      concurrency: 1,
      leaseMs: 30_000,
      pollIntervalMs: 20,
      pollMaxIntervalMs: 100,
    });
    const running = runtime.run();
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const tasks = await store.listTasks(tenant.workspaceId, run.id);
      if (tasks[0]?.status === 'running') break;
      await wait(20);
    }
    await runtime.stop(5_000);
    await running;

    const tasks = await store.listTasks(tenant.workspaceId, run.id);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('running');
    expect(tasks[0]?.status).toBe('running');
    const detail = await store.getTask(tenant.workspaceId, run.id, tasks[0]!.id);
    expect(detail.attempts[0]?.state).toBe('running');
  });

  it('honors a stop request issued before run starts', async () => {
    const runtime = new WorkerRuntime(store, {
      workerId: 'worker-early-stop',
      concurrency: 1,
      leaseMs: 30_000,
      pollIntervalMs: 50,
      pollMaxIntervalMs: 200,
    });
    await runtime.stop(500);
    await expect(runtime.run()).resolves.toBeUndefined();
  });

  it('stops a non-cooperative worker without repeating an admitted unsafe effect', async () => {
    const tenant = await seedTenant(client, 'worker-noncooperative');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'external',
          type: 'tool',
          outputs: ['value'],
          retry: { maxAttempts: 3, backoffSeconds: 0 },
          config: { tool: 'fixture' },
        },
      ],
    });
    const { run } = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const marker = `worker-effect:${run.id}`;
    const runtime = new WorkerRuntime(store, {
      workerId: 'worker-noncooperative',
      concurrency: 1,
      leaseMs: 1_500,
      pollIntervalMs: 25,
      pollMaxIntervalMs: 100,
      defaultTimeoutMs: 500,
      registry: new ExecutorRegistry([
        {
          type: 'tool',
          effectSafety: 'non_idempotent',
          async execute() {
            await client.db
              .insertInto('app_metadata')
              .values({ key: marker, value: 'applied' })
              .execute();
            return new Promise<never>(() => undefined);
          },
        },
      ]),
    });

    await expect(runtime.run()).rejects.toThrow('Executor did not settle after cancellation.');
    await runtime.stop(2_000);
    expect(
      await client.db
        .selectFrom('app_metadata')
        .select('value')
        .where('key', '=', marker)
        .executeTakeFirst(),
    ).toEqual({ value: 'applied' });
    await expect.poll(() => store.recoverExpiredAttempts(), { timeout: 4_000 }).toBe(1);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('needs_attention');
    const tasks = await store.listTasks(tenant.workspaceId, run.id);
    expect(tasks).toMatchObject([{ status: 'unknown_outcome', attemptCount: 1 }]);
    expect(await store.claimTask('worker-replacement', 1_500, run.id)).toBeUndefined();
  });

  it('survives a lost database connection and continues its lifecycle', async () => {
    const disposable = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: database.container.getConnectionUri() }),
        'worker-db-loss',
      ),
      { onPoolError: () => undefined },
    );
    const disposableStore = new ExecutionStore(disposable);
    await disposable.close();

    const events: WorkerEvent[] = [];
    const runtime = new WorkerRuntime(disposableStore, {
      workerId: 'worker-db-loss',
      concurrency: 1,
      leaseMs: 30_000,
      pollIntervalMs: 50,
      pollMaxIntervalMs: 100,
      logger: (event) => events.push(event),
    });
    const running = runtime.run();
    await wait(250);
    await runtime.stop(2_000);
    await expect(running).resolves.toBeUndefined();
    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(events.some((event) => event.type === 'stopped')).toBe(true);
  });

  it('stops claiming and resolves after graceful shutdown', async () => {
    const events: WorkerEvent[] = [];
    const runtime = new WorkerRuntime(store, {
      workerId: 'worker-shutdown',
      concurrency: 2,
      leaseMs: 30_000,
      pollIntervalMs: 50,
      pollMaxIntervalMs: 200,
      logger: (event) => events.push(event),
    });
    const running = runtime.run();
    await wait(100);
    await runtime.stop(2_000);
    await running;

    expect(events.some((event) => event.type === 'started')).toBe(true);
    expect(events.some((event) => event.type === 'stopped')).toBe(true);
  });
});
