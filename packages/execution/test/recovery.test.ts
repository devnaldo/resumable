import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ExecutorRegistry, type NodeExecutor } from '@resumable/engine';
import { ExecutionStore, TaskRunner } from '../src/index.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function toolNode(
  id: string,
  config: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id, type: 'tool', outputs: ['value'], config, ...overrides };
}

describe('leases, retries, and recovery', () => {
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

  beforeEach(async () => {
    // Prevent a failed test from leaving an expired running attempt that
    // inflates the next recovery count. Tests in this file use a shared store.
    await store.recoverExpiredAttempts(100);
  });

  async function newRun(
    definition: Record<string, unknown>,
    options: { runner?: TaskRunner } = {},
  ) {
    const tenant = await seedTenant(client, 'recovery');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, definition);
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    return {
      tenant,
      run: run.run,
      runner: options.runner ?? new TaskRunner(store),
    };
  }

  async function expireAttempt(attemptId: string): Promise<void> {
    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', attemptId)
      .execute();
  }

  it('retries a retryable failure and succeeds on the next attempt', async () => {
    const contexts: Array<{ logical?: string | undefined; attempt?: string | undefined }> = [];
    const failFirst: NodeExecutor = {
      type: 'tool',
      effectSafety: 'pure',
      async execute(_node, _inputs, context) {
        contexts.push({
          logical: context.idempotencyKey,
          attempt: context.attemptIdempotencyKey,
        });
        if (context.attemptNumber === 1) {
          return {
            kind: 'failure',
            retryable: true,
            code: 'FIRST_ATTEMPT',
            message: 'First attempt fails.',
          };
        }
        return { kind: 'success', outputs: { value: { attempt: context.attemptNumber } } };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([failFirst]),
    });
    const { tenant, run } = await newRun(
      {
        schemaVersion: '1',
        nodes: [
          toolNode('a', { tool: 'custom' }, { retry: { maxAttempts: 2, backoffSeconds: 0 } }),
        ],
      },
      { runner },
    );

    const first = await runner.claimAndExecute('retry-worker', 30_000, run.id);
    expect(first?.completion.accepted).toBe(true);
    expect((await store.listTasks(tenant.workspaceId, run.id))[0]?.status).toBe('retry_wait');

    const second = await runner.claimAndExecute('retry-worker', 30_000, run.id);
    expect(second?.completion.accepted).toBe(true);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('succeeded');

    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(detail.attempts).toHaveLength(2);
    expect(detail.attempts.find((attempt) => attempt.attemptNumber === 2)?.state).toBe('succeeded');
    const events = await store.listEvents(tenant.workspaceId, run.id, '0', 100);
    expect(events.some((event) => event.type === 'task_retry_scheduled')).toBe(true);
    expect(contexts[0]?.logical).toBe(contexts[1]?.logical);
    expect(contexts[0]?.attempt).not.toBe(contexts[1]?.attempt);
  });

  it('persists retry backoff and does not claim before next_attempt_at', async () => {
    const contexts: Array<{ logical?: string | undefined; attempt?: string | undefined }> = [];
    const failFirst: NodeExecutor = {
      type: 'tool',
      effectSafety: 'pure',
      async execute(_node, _inputs, context) {
        contexts.push({
          logical: context.idempotencyKey,
          attempt: context.attemptIdempotencyKey,
        });
        if (context.attemptNumber === 1) {
          return {
            kind: 'failure',
            retryable: true,
            code: 'FIRST_ATTEMPT',
            message: 'First attempt fails.',
          };
        }
        return { kind: 'success', outputs: { value: { attempt: context.attemptNumber } } };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([failFirst]),
    });
    const { tenant, run } = await newRun(
      {
        schemaVersion: '1',
        nodes: [
          toolNode('a', { tool: 'custom' }, { retry: { maxAttempts: 2, backoffSeconds: 2 } }),
        ],
      },
      { runner },
    );

    await runner.claimAndExecute('backoff-worker', 30_000, run.id);
    expect(await store.claimTask('backoff-worker', 30_000, run.id)).toBeUndefined();

    await client.db
      .updateTable('tasks')
      .set({ next_attempt_at: sql`clock_timestamp() - interval '1 second'` })
      .where('run_id', '=', run.id)
      .execute();
    const second = await runner.claimAndExecute('backoff-worker', 30_000, run.id);
    expect(second?.completion.accepted).toBe(true);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('succeeded');
  });

  it('exhausts retryable failures and fails the run', async () => {
    const { tenant, run, runner } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'retryable_failure' } },
          { retry: { maxAttempts: 2, backoffSeconds: 0 } },
        ),
      ],
    });

    const first = await runner.claimAndExecute('exhaust-worker', 30_000, run.id);
    const second = await runner.claimAndExecute('exhaust-worker', 30_000, run.id);
    expect(first?.completion.accepted).toBe(true);
    expect(second?.completion.accepted).toBe(true);

    const state = await store.getRun(tenant.workspaceId, run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    expect(state.status).toBe('failed');
    expect(task.status).toBe('failed');
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(detail.attempts).toHaveLength(2);
  });

  it('does not retry a permanent failure', async () => {
    const { tenant, run, runner } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'permanent_failure' } },
          { retry: { maxAttempts: 5, backoffSeconds: 5 } },
        ),
      ],
    });

    const record = await runner.claimAndExecute('permanent-worker', 30_000, run.id);
    expect(record?.completion.accepted).toBe(true);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('failed');
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(detail.attempts).toHaveLength(1);
  });

  it('recovers an expired lease and completes the retry', async () => {
    const { tenant, run, runner } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 20 } },
          { retry: { maxAttempts: 2, backoffSeconds: 0 } },
        ),
      ],
    });

    const claim = await store.claimTask('crashed-worker', 30_000, run.id);
    expect(claim).toBeDefined();
    await expireAttempt(claim!.attemptId);
    expect(await store.recoverExpiredAttempts(10)).toBe(1);

    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    expect(task.status).toBe('retry_wait');
    const retry = await runner.claimAndExecute('recovered-worker', 30_000, run.id);
    expect(retry?.completion.accepted).toBe(true);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('succeeded');

    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(detail.attempts.map((attempt) => attempt.state).sort()).toEqual([
      'expired',
      'succeeded',
    ]);
  });

  it('rejects a stale completion after recovery reassigns the task', async () => {
    const { tenant, run, runner } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 10 } },
          { retry: { maxAttempts: 2, backoffSeconds: 0 } },
        ),
      ],
    });

    const stale = await store.claimTask('stale-worker', 30_000, run.id);
    await expireAttempt(stale!.attemptId);
    await store.recoverExpiredAttempts(10);
    const replacement = await store.claimTask('replacement-worker', 30_000, run.id);
    expect(replacement).toBeDefined();

    const oldCompletion = await store.completeSuccess(stale!, { value: { stale: true } });
    expect(oldCompletion.accepted).toBe(false);
    const newCompletion = await runner.executeClaim(replacement!);
    expect(newCompletion.completion.accepted).toBe(true);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('succeeded');
  });

  it('does not retry a non-idempotent effect after lease expiry', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode('a', { tool: 'external' }, { retry: { maxAttempts: 3, backoffSeconds: 0 } }),
      ],
    });
    const claim = await store.claimTask('non-idempotent-crash', 30_000, run.id);
    await store.recordEffectSafety(claim!, 'non_idempotent');
    await expireAttempt(claim!.attemptId);
    await store.recoverExpiredAttempts(10);

    const state = await store.getRun(tenant.workspaceId, run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(state.status).toBe('needs_attention');
    expect(task.status).toBe('unknown_outcome');
    expect(detail.attempts[0]?.state).toBe('expired');
    expect(detail.attempts).toHaveLength(1);
  });

  it('rejects a completion after the attempt lease expires', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [toolNode('a', { tool: 'fixture' })],
    });
    const claim = await store.claimTask('expired-completion', 1_000, run.id);
    expect(claim).toBeDefined();
    await expireAttempt(claim!.attemptId);

    // The authoritative completion predicate repeats the live-lease check after
    // row locks; this exercises the expired path without timing-sensitive lock
    // monitoring.
    const completion = await store.completeSuccess(claim!, { value: 'expired' });
    expect(completion).toEqual({ accepted: false, reason: 'stale_attempt' });
    expect(await store.renewLease(claim!, 1_000)).toBe(false);
    expect(await store.recoverExpiredAttempts(10)).toBe(1);

    const task = await store.getTask(tenant.workspaceId, run.id, claim!.taskId);
    expect(task.attempts[0]?.state).toBe('expired');
    expect(task.outputs).toBeNull();
  });

  it('preserves an unsafe sibling outcome when a parallel task fails', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [toolNode('a', { tool: 'external' }), toolNode('b', { tool: 'local' })],
    });
    const unsafe = (await store.claimTask('external', 30_000, run.id))!;
    const other = (await store.claimTask('parallel', 30_000, run.id))!;
    expect(await store.recordEffectSafety(unsafe, 'non_idempotent')).toBe(true);
    await store.completeFailure(other, {
      code: 'FIXTURE_FAILED',
      message: 'Failed.',
      retryable: false,
    });
    const task = await store.getTask(tenant.workspaceId, run.id, unsafe.taskId);
    expect(task.status).toBe('unknown_outcome');
    expect(task.attempts[0]?.state).toBe('unknown_outcome');
    expect(await store.renewLease(unsafe, 30_000)).toBe(false);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('needs_attention');
  });

  it('maps an ambiguous non-idempotent timeout to needs_attention', async () => {
    const slowAmbiguous: NodeExecutor = {
      type: 'tool',
      effectSafety: 'non_idempotent',
      async execute() {
        await new Promise((resolve) => setTimeout(resolve, 1_200));
        return { kind: 'success', outputs: { value: { maybeApplied: true } } };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([slowAmbiguous]),
    });
    const { tenant, run } = await newRun(
      {
        schemaVersion: '1',
        nodes: [
          toolNode(
            'a',
            { tool: 'external' },
            { retry: { maxAttempts: 2, backoffSeconds: 0 }, timeoutSeconds: 1 },
          ),
        ],
      },
      { runner },
    );

    const record = await runner.claimAndExecute('ambiguous-worker', 30_000, run.id);
    expect(record?.completion.accepted).toBe(true);
    const state = await store.getRun(tenant.workspaceId, run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(state.status).toBe('needs_attention');
    expect(task.status).toBe('unknown_outcome');
    expect(detail.attempts[0]?.state).toBe('unknown_outcome');
  });

  it('lets unknown outcome take precedence over cancellation', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [toolNode('a', { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } })],
    });
    const claim = await store.claimTask('cancel-unknown', 30_000, run.id);
    expect(await store.recordEffectSafety(claim!, 'non_idempotent')).toBe(true);
    await store.requestCancel(tenant.workspaceId, run.id, noopAuthorize);
    const result = await store.completeUnknownOutcome(claim!, {
      code: 'AMBIGUOUS_FIXTURE',
      message: 'The previous operation needs reconciliation.',
      retryable: false,
    });
    expect(result.accepted).toBe(true);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('needs_attention');
  });

  it('serializes concurrent recovery processes', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 10 } },
          { retry: { maxAttempts: 2, backoffSeconds: 0 } },
        ),
        toolNode(
          'b',
          { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 10 } },
          { retry: { maxAttempts: 2, backoffSeconds: 0 } },
        ),
      ],
    });

    const first = await store.claimTask('recovery-a', 30_000, run.id);
    const second = await store.claimTask('recovery-b', 30_000, run.id);
    await expireAttempt(first!.attemptId);
    await expireAttempt(second!.attemptId);

    const [countA, countB] = await Promise.all([
      store.recoverExpiredAttempts(10),
      store.recoverExpiredAttempts(10),
    ]);
    expect(countA + countB).toBe(2);
    const tasks = await store.listTasks(tenant.workspaceId, run.id);
    expect(tasks.every((task) => task.status === 'retry_wait')).toBe(true);
  });

  it('honors cancellation while recovering an expired attempt', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 5_000 } },
          { retry: { maxAttempts: 3, backoffSeconds: 0 } },
        ),
      ],
    });

    const claim = await store.claimTask('cancel-recovery', 30_000, run.id);
    await store.requestCancel(tenant.workspaceId, run.id, noopAuthorize);
    await expireAttempt(claim!.attemptId);
    await store.recoverExpiredAttempts(10);

    const state = await store.getRun(tenant.workspaceId, run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(state.status).toBe('cancelled');
    expect(task.status).toBe('cancelled');
    expect(detail.attempts[0]?.state).toBe('expired');
  });

  it('does not retry unsafe unknown outcomes', async () => {
    const { tenant, run, runner } = await newRun({
      schemaVersion: '1',
      nodes: [
        toolNode(
          'a',
          { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
          { retry: { maxAttempts: 3, backoffSeconds: 0 } },
        ),
      ],
    });

    const record = await runner.claimAndExecute('unknown-worker', 30_000, run.id);
    expect(record?.completion.accepted).toBe(true);
    const state = await store.getRun(tenant.workspaceId, run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    expect(state.status).toBe('needs_attention');
    expect(task.status).toBe('unknown_outcome');

    await store.recoverExpiredAttempts(10);
    await store.reconcileRuns(10);
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('needs_attention');
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(detail.attempts).toHaveLength(1);
  });

  it('preserves the original failure code when an unsafe effect becomes unknown', async () => {
    const executor: NodeExecutor = {
      type: 'tool',
      effectSafety: 'non_idempotent',
      async execute() {
        return {
          kind: 'failure',
          retryable: true,
          code: 'PROVIDER_AMBIGUOUS_FAILURE',
          message: 'The provider response was lost.',
        };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([executor]),
    });
    const { tenant, run } = await newRun(
      {
        schemaVersion: '1',
        nodes: [
          toolNode('a', { tool: 'external' }, { retry: { maxAttempts: 3, backoffSeconds: 0 } }),
        ],
      },
      { runner },
    );

    const record = await runner.claimAndExecute('ambiguous-failure', 30_000, run.id);
    expect(record?.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, run.id))[0]!;
    expect(task.status).toBe('unknown_outcome');
    expect(task.error).toMatchObject({
      code: 'PROVIDER_AMBIGUOUS_FAILURE',
      unknownOutcome: true,
    });
    const detail = await store.getTask(tenant.workspaceId, run.id, task.id);
    expect(detail.attempts[0]?.state).toBe('unknown_outcome');
    expect(detail.attempts[0]?.error).toMatchObject({
      code: 'PROVIDER_AMBIGUOUS_FAILURE',
      unknownOutcome: true,
    });
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('needs_attention');
  });

  it('preserves one unsafe effect and requires attention when a crash follows the effect', async () => {
    const effectKey = `effect:${Date.now()}:${Math.random()}`;
    const incrementEffect = async (): Promise<void> => {
      await sql`
        INSERT INTO app_metadata (key, value)
        VALUES (${effectKey}, '1')
        ON CONFLICT (key) DO UPDATE
        SET value = ((app_metadata.value)::int + 1)::text,
            updated_at = clock_timestamp()
      `.execute(client.db);
    };
    const effectingExecutor: NodeExecutor = {
      type: 'tool',
      effectSafety: 'non_idempotent',
      async execute() {
        await incrementEffect();
        return { kind: 'success', outputs: { value: { effectApplied: true } } };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([effectingExecutor]),
    });
    const { tenant, run } = await newRun(
      {
        schemaVersion: '1',
        nodes: [
          toolNode('a', { tool: 'external' }, { retry: { maxAttempts: 2, backoffSeconds: 0 } }),
        ],
      },
      { runner },
    );

    const abandoned = await store.claimTask('effect-worker-one', 30_000, run.id);
    expect(await store.recordEffectSafety(abandoned!, 'non_idempotent')).toBe(true);
    expect(await store.recordEffectSafety(abandoned!, 'pure')).toBe(false);
    await incrementEffect(); // The external effect happened before the worker died.
    await store.requestCancel(tenant.workspaceId, run.id, noopAuthorize);
    await expireAttempt(abandoned!.attemptId);
    await store.recoverExpiredAttempts(10);

    const retry = await runner.claimAndExecute('effect-worker-two', 30_000, run.id);
    expect(retry).toBeUndefined();
    const effect = await client.db
      .selectFrom('app_metadata')
      .select('value')
      .where('key', '=', effectKey)
      .executeTakeFirstOrThrow();
    expect(effect.value).toBe('1');
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe('needs_attention');
  });

  it('moves an inconsistent all-cancelled run to needs_attention', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [{ id: 'a', type: 'transform', outputs: ['value'], config: {} }],
    });
    await client.db
      .updateTable('tasks')
      .set({
        status: 'cancelled',
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('run_id', '=', run.id)
      .execute();

    expect(await store.reconcileRuns(10)).toBe(1);
    const state = await store.getRun(tenant.workspaceId, run.id);
    expect(state.status).toBe('needs_attention');
    expect(state.error).toMatchObject({ code: 'RUN_STATE_INCONSISTENT' });
  });

  it('reconciles a run left running with all tasks terminal', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [{ id: 'a', type: 'transform', outputs: ['value'], config: {} }],
    });

    const claim = await store.claimTask('reconcile-fixture', 30_000, run.id);
    await client.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('task_attempts')
        .set({
          state: 'succeeded',
          result: { value: { reconciled: true } },
          finished_at: sql`clock_timestamp()`,
        })
        .where('id', '=', claim!.attemptId)
        .execute();
      await trx
        .updateTable('tasks')
        .set({
          status: 'succeeded',
          outputs: { value: { reconciled: true } },
          current_attempt_id: null,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', claim!.taskId)
        .execute();
    });

    expect(await store.reconcileRuns(10)).toBe(1);
    const state = await store.getRun(tenant.workspaceId, run.id);
    expect(state.status).toBe('succeeded');
    expect(state.output).toEqual({ nodes: { a: { value: { reconciled: true } } } });
  });

  it('preserves completed outputs across a fresh store instance', async () => {
    const { tenant, run } = await newRun({
      schemaVersion: '1',
      nodes: [
        { id: 'a', type: 'transform', outputs: ['value'], config: {} },
        {
          id: 'b',
          type: 'transform',
          dependencies: ['a'],
          inputs: { value: '$nodes.a.outputs.value' },
          outputs: ['value'],
          config: {},
        },
      ],
    });

    const firstRunner = new TaskRunner(store);
    await firstRunner.claimAndExecute('restart-one', 30_000, run.id);
    const afterFirst = await store.listTasks(tenant.workspaceId, run.id);
    expect(afterFirst.find((task) => task.nodeId === 'a')?.status).toBe('succeeded');

    const restartedStore = new ExecutionStore(client);
    const restartedRunner = new TaskRunner(restartedStore);
    await restartedRunner.claimAndExecute('restart-two', 30_000, run.id);

    const final = await store.getRun(tenant.workspaceId, run.id);
    expect(final.status).toBe('succeeded');
    expect(Object.keys((final.output as { nodes: Record<string, unknown> }).nodes).sort()).toEqual([
      'a',
      'b',
    ]);
  });
});
