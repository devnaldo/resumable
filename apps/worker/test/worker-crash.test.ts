import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('worker crash and lease recovery', () => {
  let container: StartedPostgreSqlContainer;
  let client: DatabaseClient;
  let store: ExecutionStore;
  const children: ChildProcess[] = [];
  const childOutput = new Map<ChildProcess, string>();

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_worker_crash')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();
    client = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: container.getConnectionUri() }),
        'resumable-worker-crash-tests',
      ),
      { onPoolError: () => undefined },
    );
    await migrateToLatest(client.db);
    store = new ExecutionStore(client);
  });

  afterEach(async () => {
    await Promise.all(
      children
        .filter((child) => child.exitCode === null && child.signalCode === null)
        .map(async (child) => {
          const exit = exited(child, 5_000);
          child.kill('SIGKILL');
          await exit;
        }),
    );
    children.length = 0;
    childOutput.clear();
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  async function startWorker(workerId: string): Promise<ChildProcess> {
    const child = spawn(process.execPath, [WORKER_MAIN], {
      env: {
        ...process.env,
        DATABASE_URL: container.getConnectionUri(),
        OPENAI_API_KEY: '',
        GEMINI_API_KEY: '',
        GITHUB_TOKEN: '',
        WORKER_ID: workerId,
        WORKER_CONCURRENCY: '1',
        WORKER_LEASE_MS: '2000',
        WORKER_POLL_INTERVAL_MS: '50',
        WORKER_POLL_MAX_INTERVAL_MS: '500',
        WORKER_RECOVERY_INTERVAL_MS: '200',
        WORKER_RECOVERY_BATCH_SIZE: '20',
        WORKER_SHUTDOWN_DEADLINE_MS: '2000',
        LOG_LEVEL: 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    const capture = (chunk: Buffer): void => {
      childOutput.set(child, (childOutput.get(child) ?? '') + chunk.toString('utf8'));
    };
    child.stdout?.on('data', capture);
    child.stderr?.on('data', capture);
    child.once('exit', (code) => {
      if (code !== 0 && code !== null) {
        console.error('worker exited', workerId, code, childOutput.get(child));
      }
    });
    return child;
  }

  function exited(
    child: ChildProcess,
    timeoutMs: number,
  ): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    return new Promise((resolve, reject) => {
      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        clearTimeout(timer);
        resolve({ code, signal });
      };
      const timer = setTimeout(() => {
        child.removeListener('exit', onExit);
        child.kill('SIGKILL');
        reject(new Error('Worker did not exit before the test deadline.'));
      }, timeoutMs);
      child.once('exit', onExit);
    });
  }

  async function expectWorkerRecovery(signal: 'SIGKILL' | 'SIGSTOP'): Promise<void> {
    const tenant = await client.db.transaction().execute(async (trx) => {
      const user = await trx
        .insertInto('users')
        .values({
          email: `crash-${Date.now()}@example.com`,
          password_hash: 'not-a-real-hash',
          display_name: 'Crash recovery',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workspace = await trx
        .insertInto('workspaces')
        .values({ name: `Crash workspace ${Date.now()}`, created_by: user.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspace.id, user_id: user.id, role: 'owner' })
        .execute();
      return { userId: user.id, workspaceId: workspace.id };
    });

    const workflow = await client.db
      .insertInto('workflows')
      .values({
        workspace_id: tenant.workspaceId,
        name: `Crash workflow ${Date.now()}`,
        created_by: tenant.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await client.db
      .insertInto('workflow_versions')
      .values({
        workflow_id: workflow.id,
        version: 1,
        definition: {
          schemaVersion: '1',
          nodes: [
            { id: 'a', type: 'transform', outputs: ['value'], config: {} },
            {
              id: 'b',
              type: 'tool',
              dependencies: ['a'],
              outputs: ['value'],
              retry: { maxAttempts: 2, backoffSeconds: 0 },
              config: {
                tool: '__simulate__',
                parameters: { mode: 'delay', delayMs: 3000 },
              },
            },
          ],
        },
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

    const first = await startWorker('crash-worker-one');
    await expect
      .poll(
        async () => {
          const attempt = await client.db
            .selectFrom('task_attempts')
            .innerJoin('tasks', 'tasks.id', 'task_attempts.task_id')
            .innerJoin('run_budget_reservations', (join) =>
              join
                .onRef('run_budget_reservations.attempt_id', '=', 'task_attempts.id')
                .on('run_budget_reservations.source', '=', 'node_tool')
                .on('run_budget_reservations.status', '=', 'reserved'),
            )
            .select('task_attempts.effect_started_at')
            .where('task_attempts.run_id', '=', run.run.id)
            .where('tasks.node_id', '=', 'b')
            .where('task_attempts.state', '=', 'running')
            .executeTakeFirst();
          return Boolean(attempt?.effect_started_at);
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const committedA = (await store.listTasks(tenant.workspaceId, run.run.id)).find(
      (task) => task.nodeId === 'a',
    )!;
    expect(committedA.status).toBe('succeeded');

    if (signal === 'SIGKILL') {
      const firstExit = exited(first, 3_000);
      expect(first.kill(signal)).toBe(true);
      expect(await firstExit).toEqual({ code: null, signal });
    } else {
      expect(first.kill(signal)).toBe(true);
    }

    const second = await startWorker('crash-worker-two');
    const third = signal === 'SIGSTOP' ? await startWorker('crash-worker-three') : undefined;
    const recoverDeadline = Date.now() + 20_000;
    let status = 'running';
    while (Date.now() < recoverDeadline) {
      const current = await store.getRun(tenant.workspaceId, run.run.id);
      status = current.status;
      if (status !== 'running') break;
      await wait(100);
    }
    expect(
      status,
      JSON.stringify({
        error: (await store.getRun(tenant.workspaceId, run.run.id)).error,
        tasks: (await store.listTasks(tenant.workspaceId, run.run.id)).map((task) => ({
          node: task.nodeId,
          status: task.status,
          attempts: task.attemptCount,
        })),
      }),
    ).toBe('succeeded');

    const tasks = await store.listTasks(tenant.workspaceId, run.run.id);
    const taskA = tasks.find((task) => task.nodeId === 'a')!;
    const taskB = tasks.find((task) => task.nodeId === 'b')!;
    expect(taskA.status).toBe('succeeded');
    expect(taskA.attemptCount).toBe(1);
    expect(taskA.outputs).toEqual(committedA.outputs);
    expect(taskB.status).toBe('succeeded');
    expect(taskB.attemptCount).toBe(2);

    const attempts = await client.db
      .selectFrom('task_attempts')
      .select(['state', 'worker_id'])
      .where('run_id', '=', run.run.id)
      .where('task_id', '=', taskB.id)
      .orderBy('attempt_number', 'asc')
      .execute();
    expect(attempts.map((attempt) => attempt.state)).toEqual(['expired', 'succeeded']);
    expect(attempts[0]?.worker_id.startsWith('crash-worker-one')).toBe(true);
    expect(attempts[1]?.worker_id).toMatch(
      signal === 'SIGKILL' ? /^crash-worker-two:/ : /^crash-worker-(two|three):/,
    );

    if (signal === 'SIGSTOP') {
      // The same process wakes up after its replacement committed. Its late
      // result is rejected and the replacement remains authoritative.
      expect(first.kill('SIGCONT')).toBe(true);
      await expect
        .poll(() => childOutput.get(first), { timeout: 5_000 })
        .toContain('"outcome":"rejected"');
      expect((await store.getTask(tenant.workspaceId, run.run.id, taskB.id)).attempts).toHaveLength(
        2,
      );
      const firstExit = exited(first, 5_000);
      first.kill('SIGTERM');
      expect(await firstExit).toEqual({ code: 0, signal: null });
    }

    const finalRun = await store.getRun(tenant.workspaceId, run.run.id);
    expect(finalRun.output).toMatchObject({
      nodes: {
        a: { value: expect.any(Object) },
        b: { value: expect.any(Object) },
      },
    });

    const secondExit = exited(second, 5_000);
    second.kill('SIGTERM');
    expect(await secondExit).toEqual({ code: 0, signal: null });
    if (third) {
      const thirdExit = exited(third, 5_000);
      third.kill('SIGTERM');
      expect(await thirdExit).toEqual({ code: 0, signal: null });
    }
  }

  it.each(['SIGKILL', 'SIGSTOP'] as const)(
    'reassigns an expired lease after %s and preserves completed outputs',
    expectWorkerRecovery,
  );
});
