import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutorRegistry, type NodeExecutor } from '@resumable/engine';
import {
  ExecutionStore,
  InvalidRunInputError,
  IdempotencyConflictError,
  TaskRunner,
  type ClaimedTask,
  type CreateRunOptions,
} from '../src/index.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function transformNode(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id, type: 'transform', config: {}, ...overrides };
}

function definition(nodes: Record<string, unknown>[]): Record<string, unknown> {
  return { schemaVersion: '1', nodes };
}

async function drain(
  runner: TaskRunner,
  workerId: string,
  runId: string,
): Promise<Array<{ claim: ClaimedTask; accepted: boolean }>> {
  const results: Array<{ claim: ClaimedTask; accepted: boolean }> = [];
  for (let index = 0; index < 100; index += 1) {
    const record = await runner.claimAndExecute(workerId, 30_000, runId);
    if (!record) return results;
    results.push({ claim: record.claim, accepted: record.completion.accepted });
    if (!record.completion.accepted) {
      throw new Error(`Task drain rejected a completion: ${JSON.stringify(record.completion)}`);
    }
  }
  throw new Error('Task drain did not settle');
}

describe('durable execution store and task runtime', () => {
  let database: ExecutionTestDatabase;
  let client: DatabaseClient;
  let store: ExecutionStore;
  let runner: TaskRunner;

  beforeAll(async () => {
    database = await startExecutionTestDatabase();
    client = database.client;
    store = new ExecutionStore(client);
    runner = new TaskRunner(store);
  });

  afterAll(async () => {
    await client?.close();
    await database?.container.stop();
  });

  async function newRun(
    definitionBody: Record<string, unknown>,
    input: unknown = {},
    extra: Partial<CreateRunOptions> = {},
  ) {
    const tenant = await seedTenant(client, 'execution');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, definitionBody);
    const result = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input,
      authorize: noopAuthorize,
      ...extra,
    });
    return { tenant, workflow, result };
  }

  it('executes a linear workflow and persists ordered state/events', async () => {
    const { result } = await newRun(
      definition([
        transformNode('a', { outputs: ['value'] }),
        transformNode('b', {
          dependencies: ['a'],
          inputs: { value: '$nodes.a.outputs.value' },
          outputs: ['value'],
        }),
      ]),
    );

    const taskRuns = await drain(runner, 'worker-linear', result.run.id);
    expect(taskRuns).toHaveLength(2);
    expect(taskRuns.every((task) => task.accepted)).toBe(true);

    const run = await store.getRun(result.run.workspaceId, result.run.id);
    expect(run.status).toBe('succeeded');
    expect(run.output).toEqual({
      nodes: {
        a: expect.objectContaining({ value: expect.any(Object) }),
        b: expect.objectContaining({ value: expect.any(Object) }),
      },
    });

    const events = await store.listEvents(result.run.workspaceId, result.run.id, '0', 100);
    expect(events.map((event) => event.type)).toEqual([
      'run_started',
      'task_ready',
      'task_claimed',
      'effect_admitted',
      'task_succeeded',
      'task_ready',
      'task_claimed',
      'effect_admitted',
      'task_succeeded',
      'run_succeeded',
    ]);
  });

  it('executes parallel branches and a fan-in only after all dependencies succeed', async () => {
    const { result } = await newRun(
      definition([
        transformNode('root', { outputs: ['value'] }),
        transformNode('left', {
          dependencies: ['root'],
          inputs: { value: '$nodes.root.outputs.value' },
          outputs: ['value'],
        }),
        transformNode('right', {
          dependencies: ['root'],
          inputs: { value: '$nodes.root.outputs.value' },
          outputs: ['value'],
        }),
        transformNode('join', {
          dependencies: ['left', 'right'],
          inputs: {
            left: '$nodes.left.outputs.value',
            right: '$nodes.right.outputs.value',
          },
          outputs: ['value'],
        }),
      ]),
    );

    expect((await drain(runner, 'worker-fan', result.run.id)).length).toBe(4);
    const run = await store.getRun(result.run.workspaceId, result.run.id);
    expect(run.status).toBe('succeeded');
    const output = run.output as { nodes: Record<string, unknown> };
    expect(Object.keys(output.nodes).sort()).toEqual(['join', 'left', 'right', 'root']);
  });

  it('schedules a fan-in exactly once under concurrent upstream completion', async () => {
    const { result } = await newRun(
      definition([
        transformNode('a', { outputs: ['value'] }),
        transformNode('b', { outputs: ['value'] }),
        transformNode('join', {
          dependencies: ['a', 'b'],
          inputs: {
            a: '$nodes.a.outputs.value',
            b: '$nodes.b.outputs.value',
          },
          outputs: ['value'],
        }),
      ]),
    );

    const first = await store.claimTask('worker-a', 30_000);
    const second = await store.claimTask('worker-b', 30_000);
    expect(new Set([first?.taskId, second?.taskId]).size).toBe(2);

    await Promise.all([runner.executeClaim(first!), runner.executeClaim(second!)]);

    const tasks = await store.listTasks(result.run.workspaceId, result.run.id);
    const join = tasks.find((task) => task.nodeId === 'join');
    expect(join?.status).toBe('ready');

    const readyEvents = (
      await store.listEvents(result.run.workspaceId, result.run.id, '0', 200)
    ).filter(
      (event) =>
        event.type === 'task_ready' &&
        event.payload &&
        (event.payload as { nodeId?: string }).nodeId === 'join',
    );
    expect(readyEvents).toHaveLength(1);

    expect((await runner.claimAndExecute('worker-join', 30_000))?.completion.accepted).toBe(true);
    expect((await store.getRun(result.run.workspaceId, result.run.id)).status).toBe('succeeded');
  });

  it('rejects invalid run input without creating state', async () => {
    const tenant = await seedTenant(client, 'invalid-input');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      inputs: [{ name: 'topic', type: 'string', required: true }],
      nodes: [transformNode('a')],
    });

    await expect(
      store.createRun({
        workspaceId: tenant.workspaceId,
        workflowId: workflow.workflowId,
        createdBy: tenant.userId,
        input: { topic: 42 },
        authorize: noopAuthorize,
      }),
    ).rejects.toBeInstanceOf(InvalidRunInputError);

    const runs = await client.db
      .selectFrom('workflow_runs')
      .select('id')
      .where('workspace_id', '=', tenant.workspaceId)
      .execute();
    expect(runs).toHaveLength(0);
  });

  it('returns the same run for an identical idempotency request and rejects a different hash', async () => {
    const tenant = await seedTenant(client, 'idempotency');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      definition([transformNode('a')]),
    );
    const options = {
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      idempotencyKey: 'request-1',
      requestHash: 'a'.repeat(64),
      authorize: noopAuthorize,
    };

    const first = await store.createRun(options);
    const second = await store.createRun(options);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.run.id).toBe(first.run.id);

    await expect(
      store.createRun({ ...options, requestHash: 'b'.repeat(64) }),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
  });

  it('rolls back run creation when authorization fails', async () => {
    const tenant = await seedTenant(client, 'authorization-rollback');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      definition([transformNode('a')]),
    );

    await expect(
      store.createRun({
        workspaceId: tenant.workspaceId,
        workflowId: workflow.workflowId,
        createdBy: tenant.userId,
        input: {},
        authorize: async () => {
          throw new Error('denied');
        },
      }),
    ).rejects.toThrow('denied');

    const runs = await client.db
      .selectFrom('workflow_runs')
      .select('id')
      .where('workspace_id', '=', tenant.workspaceId)
      .execute();
    expect(runs).toHaveLength(0);
  });

  it('propagates a permanent task failure and cancels downstream tasks', async () => {
    const { result } = await newRun(
      definition([
        {
          id: 'fail',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'permanent_failure' } },
        },
        transformNode('after', { dependencies: ['fail'], outputs: ['value'] }),
      ]),
    );

    const records = await drain(runner, 'worker-failure', result.run.id);
    expect(records).toHaveLength(1);
    const run = await store.getRun(result.run.workspaceId, result.run.id);
    const tasks = await store.listTasks(result.run.workspaceId, result.run.id);
    expect(run.status).toBe('failed');
    expect(tasks.find((task) => task.nodeId === 'fail')?.status).toBe('failed');
    expect(tasks.find((task) => task.nodeId === 'after')?.status).toBe('cancelled');

    const events = await store.listEvents(result.run.workspaceId, result.run.id, '0', 100);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(['task_failed', 'task_cancelled', 'run_failed']),
    );
  });

  it('cancels pending work while allowing an admitted in-flight attempt to finish durably', async () => {
    let markStarted: () => void = () => undefined;
    let release: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const executor: NodeExecutor = {
      type: 'tool',
      effectSafety: 'pure',
      async execute() {
        markStarted();
        await gate;
        return { kind: 'success', outputs: { value: { ok: true } } };
      },
    };
    const customRunner = new TaskRunner(store, {
      registry: new ExecutorRegistry([executor]),
    });
    const { result } = await newRun(
      definition([
        { id: 'slow', type: 'tool', outputs: ['value'], config: { tool: 'fixture' } },
        transformNode('after', { dependencies: ['slow'], outputs: ['value'] }),
      ]),
    );

    const claim = await store.claimTask('worker-cancel', 30_000, result.run.id);
    expect(claim?.node.id).toBe('slow');
    const execution = customRunner.executeClaim(claim!);
    await started;
    const cancelled = await store.requestCancel(
      result.run.workspaceId,
      result.run.id,
      noopAuthorize,
    );
    expect(cancelled.status).toBe('cancel_requested');
    release();
    const completion = await execution;
    expect(completion.completion.accepted).toBe(true);

    const run = await store.getRun(result.run.workspaceId, result.run.id);
    const tasks = await store.listTasks(result.run.workspaceId, result.run.id);
    expect(run.status).toBe('cancelled');
    expect(tasks.find((task) => task.nodeId === 'slow')?.status).toBe('succeeded');
    expect(tasks.find((task) => task.nodeId === 'after')?.status).toBe('cancelled');
  });

  it('refuses effect admission when cancellation wins the race', async () => {
    const { tenant, result } = await newRun(
      definition([
        {
          id: 'slow',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 100 } },
        },
      ]),
    );
    const claim = await store.claimTask('cancel-before-admission', 30_000, result.run.id);
    expect(claim).toBeDefined();
    const cancelled = await store.requestCancel(
      result.run.workspaceId,
      result.run.id,
      noopAuthorize,
    );
    expect(cancelled.status).toBe('cancel_requested');

    const record = await runner.executeClaim(claim!);
    expect(record.completion.accepted).toBe(false);
    const events = await store.listEvents(result.run.workspaceId, result.run.id, '0', 100);
    expect(events.some((event) => event.type === 'effect_admitted')).toBe(false);

    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim!.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBe(1);
    const task = (await store.listTasks(tenant.workspaceId, result.run.id))[0]!;
    expect(task.status).toBe('cancelled');
    expect((await store.getRun(tenant.workspaceId, result.run.id)).status).toBe('cancelled');
  });

  it('persists a fenced effect admission before the executor runs', async () => {
    const observedClaim: { current: ClaimedTask | undefined } = { current: undefined };
    const observed: Array<{ effectStartedAt: Date | null; effectSafety: string; state: string }> =
      [];
    const executor: NodeExecutor = {
      type: 'tool',
      effectSafety: 'pure',
      async execute() {
        const attempt = await client.db
          .selectFrom('task_attempts')
          .select(['effect_started_at', 'effect_safety', 'state'])
          .where('id', '=', observedClaim.current!.attemptId)
          .executeTakeFirstOrThrow();
        observed.push({
          effectStartedAt: attempt.effect_started_at,
          effectSafety: attempt.effect_safety,
          state: attempt.state,
        });
        return { kind: 'success', outputs: { value: { admitted: true } } };
      },
    };
    const customRunner = new TaskRunner(store, {
      registry: new ExecutorRegistry([executor]),
    });
    const { result } = await newRun(
      definition([{ id: 'a', type: 'tool', outputs: ['value'], config: { tool: 'fixture' } }]),
    );
    observedClaim.current = await store.claimTask('admission-worker', 30_000, result.run.id);
    expect(observedClaim.current).toBeDefined();
    const record = await customRunner.executeClaim(observedClaim.current!);
    expect(record.completion.accepted).toBe(true);
    expect(observed).toHaveLength(1);
    expect(observed[0]?.effectStartedAt).toBeInstanceOf(Date);
    expect(observed[0]?.effectSafety).toBe('pure');
    expect(observed[0]?.state).toBe('running');

    const events = await store.listEvents(result.run.workspaceId, result.run.id, '0', 100);
    const admitted = events.find((event) => event.type === 'effect_admitted');
    expect(admitted).toBeDefined();
    expect(admitted?.payload).toMatchObject({ effectSafety: 'pure', attemptNumber: 1 });
  });

  it('does not start an executor when admission commits after its renewed lease expires', async () => {
    const { result } = await newRun(
      definition([
        transformNode('a', { outputs: ['value'], retry: { maxAttempts: 2, backoffSeconds: 0 } }),
      ]),
    );
    let invocations = 0;
    const customRunner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        {
          type: 'transform',
          effectSafety: 'pure',
          async execute() {
            invocations += 1;
            return { kind: 'success', outputs: { value: {} } };
          },
        },
      ]),
    });
    // Delay the admission transaction after it writes the new lease. The
    // client receives success from COMMIT after that database lease expires.
    await sql`
      CREATE FUNCTION delay_effect_admission() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(1.1);
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER delay_effect_admission AFTER UPDATE ON task_attempts
      FOR EACH ROW WHEN (
        OLD.worker_id = 'delayed-admission' AND
        OLD.effect_started_at IS NULL AND NEW.effect_started_at IS NOT NULL
      )
      EXECUTE FUNCTION delay_effect_admission();
    `.execute(client.db);
    try {
      const claim = await store.claimTask('delayed-admission', 1_000, result.run.id);
      expect(claim).toBeDefined();
      const execution = await customRunner.executeClaim(claim!);
      expect(invocations).toBe(0);
      expect(execution.completion).toEqual({ accepted: false, reason: 'lease_lost' });

      expect(await store.recoverExpiredAttempts()).toBe(1);
      const replacement = await runner.claimAndExecute('replacement', 1_000, result.run.id);
      expect(replacement?.completion.accepted).toBe(true);
      expect(BigInt(replacement!.claim.fenceToken)).toBeGreaterThan(BigInt(claim!.fenceToken));
      const task = (await store.listTasks(result.run.workspaceId, result.run.id))[0]!;
      expect(task.status).toBe('succeeded');
      const detail = await store.getTask(result.run.workspaceId, result.run.id, task.id);
      expect(detail.attempts.map((attempt) => [attempt.attemptNumber, attempt.state])).toEqual([
        [2, 'succeeded'],
        [1, 'expired'],
      ]);
    } finally {
      await sql`
        DROP TRIGGER delay_effect_admission ON task_attempts;
        DROP FUNCTION delay_effect_admission();
      `.execute(client.db);
    }
  });

  it('preserves cancellation evidence for an already-admitted unsafe effect', async () => {
    const { tenant, result } = await newRun(
      definition([
        {
          id: 'external',
          type: 'tool',
          outputs: ['value'],
          retry: { maxAttempts: 3, backoffSeconds: 0 },
          config: { tool: 'fixture' },
        },
      ]),
    );
    const claim = await store.claimTask('cancel-evidence', 30_000, result.run.id);
    expect(claim).toBeDefined();
    expect(await store.recordEffectSafety(claim!, 'non_idempotent')).toBe(true);

    const cancelled = await store.requestCancel(
      result.run.workspaceId,
      result.run.id,
      noopAuthorize,
    );
    expect(cancelled.status).toBe('cancel_requested');
    const events = await store.listEvents(result.run.workspaceId, result.run.id, '0', 100);
    expect(events.find((event) => event.type === 'run_cancel_requested')?.payload).toMatchObject({
      unsafeInFlight: 1,
    });
    expect(events.find((event) => event.type === 'unsafe_effect_in_flight')?.payload).toMatchObject(
      {
        nodeId: 'external',
        effectSafety: 'non_idempotent',
      },
    );

    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim!.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBe(1);

    const task = (await store.listTasks(tenant.workspaceId, result.run.id))[0]!;
    const detail = await store.getTask(tenant.workspaceId, result.run.id, task.id);
    expect(task.status).toBe('unknown_outcome');
    expect(detail.attempts[0]?.state).toBe('expired');
    expect((await store.getRun(tenant.workspaceId, result.run.id)).status).toBe('needs_attention');
    const finalEvents = await store.listEvents(tenant.workspaceId, result.run.id, '0', 200);
    expect(finalEvents.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'effect_admitted',
        'run_cancel_requested',
        'unsafe_effect_in_flight',
        'attempt_expired',
        'task_unknown_outcome',
        'run_needs_attention',
      ]),
    );
  });

  it('rejects outputs PostgreSQL JSONB cannot store before persistence', async () => {
    const { tenant, result } = await newRun(
      definition([{ id: 'a', type: 'tool', outputs: ['value'], config: { tool: 'fixture' } }]),
    );
    const claim = await store.claimTask('nul-output', 30_000, result.run.id);
    await expect(store.completeSuccess(claim!, { value: 'bad\0value' })).rejects.toThrow(
      /outputs are invalid/i,
    );
    const executor: NodeExecutor = {
      type: 'tool',
      effectSafety: 'pure',
      async execute() {
        return { kind: 'success', outputs: { value: 'bad\ud800value' } };
      },
    };
    const customRunner = new TaskRunner(store, {
      registry: new ExecutorRegistry([executor]),
    });
    const record = await customRunner.executeClaim(claim!);
    expect(record.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, result.run.id))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'INVALID_OUTPUT' });
    expect(task.outputs).toBeNull();
  });

  it('closes a concurrently running sibling attempt when another task fails', async () => {
    const { result } = await newRun(
      definition([
        {
          id: 'fail',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'permanent_failure' } },
        },
        {
          id: 'slow',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 500 } },
        },
      ]),
    );

    const firstClaim = await store.claimTask('sibling-one', 30_000, result.run.id);
    const secondClaim = await store.claimTask('sibling-two', 30_000, result.run.id);
    const claims = [firstClaim, secondClaim].filter((claim) => claim !== undefined);
    expect(claims).toHaveLength(2);
    const failClaim = claims.find((claim) => claim.node.id === 'fail');
    const slowClaim = claims.find((claim) => claim.node.id === 'slow');
    expect(failClaim).toBeDefined();
    expect(slowClaim).toBeDefined();

    const failing = await runner.executeClaim(failClaim!);
    expect(failing.completion.accepted).toBe(true);

    const slowTask = (await store.listTasks(result.run.workspaceId, result.run.id)).find(
      (task) => task.nodeId === 'slow',
    );
    const slowDetail = await store.getTask(result.run.workspaceId, result.run.id, slowTask!.id);
    expect(slowTask?.status).toBe('cancelled');
    expect(slowDetail.attempts[0]?.state).toBe('cancelled');
  });

  it('keeps a long-running attempt alive through lease renewal', async () => {
    const { result } = await newRun(
      definition([
        {
          id: 'slow',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 1_500 } },
        },
      ]),
    );

    const claim = await store.claimTask('heartbeat-worker', 1_000, result.run.id);
    expect(claim).toBeDefined();
    const executed = await runner.executeClaim(claim!);
    expect(executed.completion.accepted).toBe(true);
    expect((await store.getRun(result.run.workspaceId, result.run.id)).status).toBe('succeeded');
  });

  it('prevents duplicate claims and rejects a stale duplicate completion', async () => {
    const { result } = await newRun(definition([transformNode('a', { outputs: ['value'] })]));

    const [first, second] = await Promise.all([
      store.claimTask('worker-one', 30_000, result.run.id),
      store.claimTask('worker-two', 30_000, result.run.id),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    const claim = (first ?? second)!;

    expect((await runner.executeClaim(claim)).completion.accepted).toBe(true);
    const duplicate = await store.completeSuccess(claim, { value: { duplicate: true } });
    expect(duplicate.accepted).toBe(false);
    expect((await store.getRun(result.run.workspaceId, result.run.id)).status).toBe('succeeded');
  });

  it('enforces workspace isolation for run reads and version references', async () => {
    const firstTenant = await seedTenant(client, 'tenant-a');
    const secondTenant = await seedTenant(client, 'tenant-b');
    const workflow = await seedWorkflow(
      client,
      firstTenant.workspaceId,
      firstTenant.userId,
      definition([transformNode('a')]),
    );
    const run = await store.createRun({
      workspaceId: firstTenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: firstTenant.userId,
      input: {},
      authorize: noopAuthorize,
    });

    await expect(store.getRun(secondTenant.workspaceId, run.run.id)).rejects.toThrow(/not found/i);

    await expect(
      store.createRun({
        workspaceId: secondTenant.workspaceId,
        workflowId: workflow.workflowId,
        createdBy: secondTenant.userId,
        input: {},
        authorize: noopAuthorize,
      }),
    ).rejects.toThrow(/not found/i);
  });
});
