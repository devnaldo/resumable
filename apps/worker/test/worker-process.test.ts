import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '@resumable/database';
import { ExecutionStore } from '@resumable/execution';

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const WORKER_MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));

/**
 * Exit promises are created at spawn time. A fast worker can exit before the
 * assertion helper attaches a listener, which would otherwise look like a
 * shutdown timeout.
 */
const exitPromises = new WeakMap<ChildProcess, Promise<number | null>>();

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('separate worker processes', () => {
  let container: StartedPostgreSqlContainer;
  let client: DatabaseClient;
  let store: ExecutionStore;
  const children: ChildProcess[] = [];
  let tenant: { userId: string; workspaceId: string };

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_worker_processes')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();
    client = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: container.getConnectionUri() }),
        'resumable-worker-process-tests',
      ),
      { onPoolError: () => undefined },
    );
    await migrateToLatest(client.db);
    store = new ExecutionStore(client);
    tenant = await client.db.transaction().execute(async (trx) => {
      const user = await trx
        .insertInto('users')
        .values({
          email: `worker-process-${Date.now()}@example.com`,
          password_hash: 'not-a-real-hash',
          display_name: 'Worker process',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workspace = await trx
        .insertInto('workspaces')
        .values({ name: `Worker process ${Date.now()}`, created_by: user.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspace.id, user_id: user.id, role: 'owner' })
        .execute();
      return { userId: user.id, workspaceId: workspace.id };
    });
  });

  afterAll(async () => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await client?.close();
    await container?.stop();
  });

  async function startWorker(workerId: string, concurrency = '2'): Promise<ChildProcess> {
    const child = spawn(process.execPath, [WORKER_MAIN], {
      env: {
        ...process.env,
        DATABASE_URL: container.getConnectionUri(),
        WORKER_ID: workerId,
        WORKER_CONCURRENCY: concurrency,
        WORKER_LEASE_MS: '30000',
        WORKER_POLL_INTERVAL_MS: '50',
        WORKER_POLL_MAX_INTERVAL_MS: '500',
        WORKER_RECOVERY_INTERVAL_MS: '200',
        WORKER_RECOVERY_BATCH_SIZE: '20',
        WORKER_SHUTDOWN_DEADLINE_MS: '2000',
        LOG_LEVEL: 'silent',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    exitPromises.set(
      child,
      new Promise<number | null>((resolve) => {
        if (child.exitCode !== null) {
          resolve(child.exitCode);
          return;
        }
        child.once('exit', (code) => resolve(code));
      }),
    );
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      if (code !== 0 && code !== null) {
        console.error('worker exited', workerId, code, output);
      }
    });
    return child;
  }

  async function exitCode(child: ChildProcess, timeoutMs: number): Promise<number | null> {
    const exited = exitPromises.get(child);
    if (!exited) throw new Error('Worker was not started by this test.');
    let timer: NodeJS.Timeout | undefined;
    const code = await Promise.race([
      exited,
      new Promise<number | null>((resolve) => {
        timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve(null);
        }, timeoutMs);
        timer.unref();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return code;
  }

  async function createRun(label: string, taskCount = 6, delayMs = 50): Promise<string> {
    const nodes = Array.from({ length: taskCount }, (_, index) => ({
      id: `node_${index}`,
      type: 'tool',
      outputs: ['value'],
      config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs } },
    }));
    const workflow = await client.db
      .insertInto('workflows')
      .values({
        workspace_id: tenant.workspaceId,
        name: `${label} ${Date.now()}-${Math.random()}`,
        created_by: tenant.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await client.db
      .insertInto('workflow_versions')
      .values({
        workflow_id: workflow.id,
        version: 1,
        definition: { schemaVersion: '1', nodes },
        definition_hash: 'a'.repeat(64),
        created_by: tenant.userId,
      })
      .execute();
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.id,
      createdBy: tenant.userId,
      input: {},
      authorize: async () => undefined,
    });
    return run.run.id;
  }

  async function runWithWorker(workerId: string): Promise<void> {
    const runId = await createRun(workerId);
    const child = await startWorker(workerId);

    const deadline = Date.now() + 20_000;
    let status = 'running';
    while (Date.now() < deadline) {
      const current = await store.getRun(tenant.workspaceId, runId);
      status = current.status;
      if (status !== 'running') break;
      await wait(50);
    }
    expect(status).toBe('succeeded');

    const tasks = await store.listTasks(tenant.workspaceId, runId);
    expect(tasks).toHaveLength(6);
    expect(tasks.every((task) => task.status === 'succeeded' && task.attemptCount === 1)).toBe(
      true,
    );

    const attempts = await client.db
      .selectFrom('task_attempts')
      .select(['id', 'worker_id'])
      .where('run_id', '=', runId)
      .execute();
    expect(attempts).toHaveLength(6);
    expect(attempts.every((attempt) => attempt.worker_id.startsWith(workerId))).toBe(true);

    child.kill('SIGTERM');
    expect(await exitCode(child, 15_000)).toBe(0);
  }

  it('lets two simultaneous worker processes claim distinct tasks', async () => {
    const first = await startWorker('concurrent-worker-a', '1');
    const second = await startWorker('concurrent-worker-b', '1');

    await expect
      .poll(
        async () => {
          const result = await sql<{ application_name: string }>`
            SELECT DISTINCT application_name
            FROM pg_stat_activity
            WHERE application_name IN ('concurrent-worker-a-worker', 'concurrent-worker-b-worker')
          `.execute(client.db);
          return new Set(result.rows.map((row) => row.application_name)).size;
        },
        { timeout: 10_000 },
      )
      .toBe(2);

    const runId = await createRun('concurrent', 4, 750);
    const deadline = Date.now() + 20_000;
    let status = 'running';
    while (Date.now() < deadline) {
      const current = await store.getRun(tenant.workspaceId, runId);
      status = current.status;
      if (status !== 'running') break;
      await wait(50);
    }
    expect(status).toBe('succeeded');

    const tasks = await store.listTasks(tenant.workspaceId, runId);
    expect(tasks).toHaveLength(4);
    expect(tasks.every((task) => task.status === 'succeeded' && task.attemptCount === 1)).toBe(
      true,
    );
    const attempts = await client.db
      .selectFrom('task_attempts')
      .select(['worker_id'])
      .where('run_id', '=', runId)
      .execute();
    expect(attempts).toHaveLength(4);
    expect(new Set(attempts.map((attempt) => attempt.worker_id.split(':')[0])).size).toBe(2);

    for (const child of [first, second]) child.kill('SIGTERM');
    for (const child of [first, second]) {
      expect(await exitCode(child, 15_000)).toBe(0);
    }
  });

  it('executes runs across independent worker processes without duplicate attempts', async () => {
    await runWithWorker('process-worker-a');
    await runWithWorker('process-worker-b');
  });
});
