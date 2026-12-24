import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { builtinExecutors, ExecutorRegistry, validateWorkflowDefinition } from '@resumable/engine';
import {
  LlmNodeExecutor,
  LlmProviderError,
  LlmProviderRegistry,
  MockLlmProvider,
} from '@resumable/llm';
import {
  ExecutionStore,
  OperationalMetrics,
  StaleAttemptError,
  TaskRunner,
  readQueueMetrics,
} from '../src/index.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function llmDefinition(config: Record<string, unknown> = {}, tasks = 1): Record<string, unknown> {
  const candidate = {
    schemaVersion: '1',
    nodes: Array.from({ length: tasks }, (_, index) => ({
      id: tasks === 1 ? 'llm' : `llm_${index}`,
      type: 'llm',
      outputs: ['text'],
      config: {
        provider: 'simulated',
        model: 'mock-model',
        prompt: 'Say hello',
        ...config,
      },
    })),
  };
  const result = validateWorkflowDefinition(candidate);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return candidate;
}

describe('durable run budgets', () => {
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

  it('persists limits and reconciles provider-reported usage exactly', async () => {
    await client.db
      .insertInto('model_pricing')
      .values({
        provider: 'simulated',
        model: 'mock-model',
        version: 1,
        input_micros_per_million_tokens: 1_000_000,
        output_micros_per_million_tokens: 2_000_000,
        active: true,
      })
      .execute();
    const provider = new MockLlmProvider({
      handler: () => ({
        text: 'budgeted hello',
        usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6, reported: true },
      }),
    });
    const tenant = await seedTenant(client, 'budget-success');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({ maxOutputTokens: 20 }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 2_000, costLimitMicros: 1_000, modelCallLimit: 2 },
      authorize: noopAuthorize,
    });
    const metrics = new OperationalMetrics();
    const measuredStore = new ExecutionStore(client, metrics);
    const ready = await readQueueMetrics(client);
    expect(ready).toMatchObject({ claimableTasks: 1, pendingApprovals: 0, unknownTasks: 0 });
    expect(ready.oldestClaimableTaskAgeMs).toBeGreaterThanOrEqual(0);
    const runner = new TaskRunner(measuredStore, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    const record = await runner.claimAndExecute('budget-worker', 30_000, run.run.id);
    expect(record?.completion.accepted).toBe(true);
    const admission = await client.db
      .selectFrom('execution_events')
      .select('payload')
      .where('run_id', '=', run.run.id)
      .where('type', '=', 'effect_admitted')
      .executeTakeFirstOrThrow();
    expect(admission.payload).toMatchObject({ requiresModelJournal: true });
    const drained = await readQueueMetrics(client);
    expect(drained).toMatchObject({ claimableTasks: 0, oldestClaimableTaskAgeMs: null });
    const measured = metrics.snapshot(client, 10, drained);
    expect(measured).toMatchObject({
      counters: { modelCallsSucceeded: 1, providerTokens: 6 },
      estimatedCostMicros: '8',
      latency: { modelCall: { count: 1 } },
    });
    expect(JSON.stringify(measured)).not.toContain('budgeted hello');

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({
      tokenLimit: 2_000,
      costLimitMicros: '1000',
      modelCallLimit: 2,
      reservedTokens: 0,
      reservedCostMicros: '0',
      usedTokens: 6,
      usedCostMicros: '8',
      modelCalls: 1,
      toolCalls: 0,
    });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({
      kind: 'model',
      status: 'reconciled',
      actualTokens: 6,
      actualCostMicros: '8',
      usageSource: 'provider',
      costSource: 'pricing_estimate',
    });
  });

  it('rejects a model call that cannot fit the token budget before provider invocation', async () => {
    let providerCalls = 0;
    const provider = new MockLlmProvider({
      handler: () => {
        providerCalls += 1;
        return { text: 'should not run' };
      },
    });
    const tenant = await seedTenant(client, 'budget-exhausted');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, llmDefinition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 1 },
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    await runner.claimAndExecute('budget-worker', 30_000, run.run.id);

    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'BUDGET_EXHAUSTED' });
    expect(providerCalls).toBe(0);
    expect(
      await client.db
        .selectFrom('execution_model_calls')
        .select('id')
        .where('run_id', '=', run.run.id)
        .execute(),
    ).toHaveLength(0);
    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({
      reservedTokens: 0,
      usedTokens: 0,
      modelCalls: 0,
    });
  });

  it('reconciles provider usage that exceeds the reservation and records overage', async () => {
    const provider = new MockLlmProvider({
      handler: () => ({
        text: 'over estimate',
        usage: { inputTokens: 500, outputTokens: 500, totalTokens: 1_000, reported: true },
      }),
    });
    const tenant = await seedTenant(client, 'budget-overage');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({ maxOutputTokens: 10 }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 200 },
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    await runner.claimAndExecute('budget-worker', 30_000, run.run.id);

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({
      tokenLimit: 200,
      reservedTokens: 0,
      usedTokens: 1_000,
      modelCalls: 1,
    });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations[0]).toMatchObject({
      status: 'reconciled',
      actualTokens: 1_000,
      usageSource: 'provider',
    });
  });

  it('requires configured pricing when a monetary budget is present', async () => {
    let providerCalls = 0;
    const provider = new MockLlmProvider({
      handler: () => {
        providerCalls += 1;
        return { text: 'unpriced' };
      },
    });
    const tenant = await seedTenant(client, 'budget-unpriced');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({ model: 'unpriced-model', maxOutputTokens: 5 }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { costLimitMicros: 1_000 },
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    await runner.claimAndExecute('budget-worker', 30_000, run.run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'BUDGET_PRICING_UNAVAILABLE' });
    expect(providerCalls).toBe(0);
  });

  it('releases a reservation when non-execution is definitive', async () => {
    const tenant = await seedTenant(client, 'budget-release');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, llmDefinition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 2_000 },
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('budget-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    expect(
      await store.startModelCall(claim, {
        callKey: 'released-reservation',
        provider: 'simulated',
        model: 'mock-model',
        request: {},
        estimate: { inputTokens: 40, outputTokens: 10 },
      }),
    ).toEqual({ started: true });
    await store.finishModelCall(claim, {
      callKey: 'released-reservation',
      status: 'failed',
      error: { kind: 'authentication', message: 'safe' },
      latencyMs: 1,
    });

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({
      reservedTokens: 0,
      usedTokens: 0,
      reservedCostMicros: '0',
      usedCostMicros: '0',
      modelCalls: 1,
    });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations[0]).toMatchObject({
      status: 'released',
      actualTokens: 0,
      actualCostMicros: '0',
      usageSource: 'none',
      costSource: 'none',
    });
  });

  it('serializes concurrent reservations so only one can consume a shared budget', async () => {
    const tenant = await seedTenant(client, 'budget-concurrent');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({}, 2),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 150 },
      authorize: noopAuthorize,
    });
    const first = await store.claimTask('budget-a', 30_000, run.run.id);
    const second = await store.claimTask('budget-b', 30_000, run.run.id);
    if (!first || !second) throw new Error('Both tasks should be claimable');
    expect(await store.recordEffectSafety(first, 'non_idempotent')).toBe(true);
    expect(await store.recordEffectSafety(second, 'non_idempotent')).toBe(true);

    const results = await Promise.all([
      store.startModelCall(first, {
        callKey: 'concurrent-a',
        provider: 'simulated',
        model: 'mock-model',
        request: {},
        estimate: { inputTokens: 100, outputTokens: 1 },
      }),
      store.startModelCall(second, {
        callKey: 'concurrent-b',
        provider: 'simulated',
        model: 'mock-model',
        request: {},
        estimate: { inputTokens: 100, outputTokens: 1 },
      }),
    ]);
    expect(results.filter((result) => result.started)).toHaveLength(1);
    expect(
      results.filter((result) => !result.started && result.reason === 'budget_exhausted'),
    ).toHaveLength(1);

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget.reservedTokens).toBe(101);
    expect(budget.modelCalls).toBe(1);
    expect(await store.listBudgetReservations(tenant.workspaceId, run.run.id)).toHaveLength(1);
  });

  it.each([
    'succeeded',
    'dispatched',
    'unknown',
    'journal-only',
    'legacy-only',
    'legacy-succeeded',
  ] as const)('uses a sibling model receipt with status %s when a budget fails', async (state) => {
    const tenant = await seedTenant(client, `budget-receipt-${state}`);
    const hasReceipt = state !== 'journal-only' && state !== 'legacy-only';
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({}, 2),
    );
    const { run } = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { modelCallLimit: hasReceipt ? 1 : 0 },
      authorize: noopAuthorize,
    });
    const admitted = (await store.claimTask('receipt-worker', 30_000, run.id))!;
    const exhausted = (await store.claimTask('budget-worker', 30_000, run.id))!;
    expect(
      await store.recordEffectSafety(
        admitted,
        'non_idempotent',
        state.startsWith('legacy-') ? undefined : true,
      ),
    ).toBe(true);
    expect(await store.recordEffectSafety(exhausted, 'non_idempotent')).toBe(true);
    const entry = { provider: 'simulated', model: 'mock-model', request: {} };
    const callKey = `receipt-${run.id}`;
    if (hasReceipt) {
      expect(await store.startModelCall(admitted, { ...entry, callKey })).toEqual({
        started: true,
      });
    }
    if (state === 'succeeded' || state === 'unknown' || state === 'legacy-succeeded') {
      await store.finishModelCall(admitted, {
        callKey,
        status: state === 'unknown' ? 'unknown' : 'succeeded',
        ...(state === 'unknown' ? {} : { response: { text: 'Recorded model output' } }),
      });
    }
    expect(
      await store.startModelCall(exhausted, { ...entry, callKey: `limited-${run.id}` }),
    ).toMatchObject({
      started: false,
      reason: 'budget_call_limit',
    });
    expect(
      await store.completeFailure(exhausted, {
        code: 'BUDGET_MODEL_CALL_LIMIT',
        message: 'Model-call limit reached.',
        retryable: false,
        ambiguous: false,
      }),
    ).toEqual({ accepted: true });

    const known = state === 'succeeded' || state === 'journal-only';
    expect((await store.getRun(tenant.workspaceId, run.id)).status).toBe(
      known ? 'failed' : 'needs_attention',
    );
    expect((await store.getTask(tenant.workspaceId, run.id, admitted.taskId)).status).toBe(
      known ? 'cancelled' : 'unknown_outcome',
    );
    expect(await store.listBudgetReservations(tenant.workspaceId, run.id)).toMatchObject(
      hasReceipt
        ? [{ status: known || state === 'legacy-succeeded' ? 'reconciled' : 'unknown' }]
        : [],
    );
  });

  it('charges standalone tool workflow nodes against the run tool-call budget', async () => {
    const tenant = await seedTenant(client, 'budget-node-tool');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        { id: 'tool_0', type: 'tool', outputs: ['value'], config: { tool: '__simulate__' } },
        { id: 'tool_1', type: 'tool', outputs: ['value'], config: { tool: '__simulate__' } },
      ],
    });
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { toolCallLimit: 1 },
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    const first = await runner.claimAndExecute('budget-worker', 30_000, run.run.id);
    expect(first?.completion.accepted).toBe(true);
    const second = await runner.claimAndExecute('budget-worker', 30_000, run.run.id);
    expect(second?.completion.accepted).toBe(true);

    const tasks = await store.listTasks(tenant.workspaceId, run.run.id);
    expect(tasks.map((task) => task.status).sort()).toEqual(['failed', 'succeeded']);
    const failed = tasks.find((task) => task.status === 'failed');
    expect(failed?.error).toMatchObject({ code: 'BUDGET_TOOL_CALL_LIMIT' });
    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({ toolCalls: 1, reservedTokens: 0, usedTokens: 0 });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({
      kind: 'tool',
      source: 'node_tool',
      status: 'reconciled',
    });
  });

  it('releases a standalone tool reservation when the attempt expires', async () => {
    const tenant = await seedTenant(client, 'budget-node-tool-recovery');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool_0',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__' },
          retry: { maxAttempts: 2, backoffSeconds: 0 },
        },
      ],
    });
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { toolCallLimit: 5 },
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('budget-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'pure')).toBe(true);
    expect(await store.reserveNodeToolCall(claim, 'node-tool-recovery')).toEqual({
      started: true,
    });
    expect(await store.reconcileOrphanedNodeToolReservations(10)).toBe(0);
    expect(await store.listBudgetReservations(tenant.workspaceId, run.run.id)).toEqual([
      expect.objectContaining({ source: 'node_tool', status: 'reserved' }),
    ]);
    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBeGreaterThanOrEqual(1);

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({ toolCalls: 1, reservedTokens: 0 });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations[0]).toMatchObject({ source: 'node_tool', status: 'released' });
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect({ attempts: task.attemptCount, max: task.maxAttempts }).toEqual({ attempts: 1, max: 2 });
    expect(task.status).toBe('retry_wait');
  });

  it('does not double count a duplicate reconciliation', async () => {
    const tenant = await seedTenant(client, 'budget-duplicate');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, llmDefinition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 2_000 },
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('budget-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    expect(
      await store.startModelCall(claim, {
        callKey: 'duplicate-reconcile',
        provider: 'simulated',
        model: 'mock-model',
        request: {},
        estimate: { inputTokens: 10, outputTokens: 5 },
      }),
    ).toEqual({ started: true });
    const entry = {
      callKey: 'duplicate-reconcile',
      status: 'succeeded' as const,
      response: { text: 'hello' },
      usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6, reported: true },
      latencyMs: 1,
    };
    await store.finishModelCall(claim, entry);
    await store.finishModelCall(claim, entry);

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({
      reservedTokens: 0,
      usedTokens: 6,
      modelCalls: 1,
    });
    expect(await store.listBudgetReservations(tenant.workspaceId, run.run.id)).toHaveLength(1);
    const events = await store.listEvents(tenant.workspaceId, run.run.id, '0', 200);
    expect(events.filter((event) => event.type === 'budget_reconciled')).toHaveLength(1);
  });

  it('retains estimated cost when a provider reports only the total token count', async () => {
    const model = 'total-usage-only';
    await client.db
      .insertInto('model_pricing')
      .values({
        provider: 'simulated',
        model,
        version: 1,
        input_micros_per_million_tokens: 1_000_000,
        output_micros_per_million_tokens: 2_000_000,
        active: true,
      })
      .execute();
    const tenant = await seedTenant(client, 'budget-total-usage');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({ model }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('budget-total-usage', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    const callKey = 'budget-total-usage';
    expect(
      await store.startModelCall(claim, {
        callKey,
        provider: 'simulated',
        model,
        request: {},
        estimate: { inputTokens: 10, outputTokens: 5 },
      }),
    ).toEqual({ started: true });
    await store.finishModelCall(claim, {
      callKey,
      status: 'succeeded',
      response: { text: 'recorded answer' },
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 11,
        reported: true,
        breakdownReported: false,
      },
    });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations[0]).toMatchObject({
      status: 'reconciled',
      actualTokens: 11,
      actualCostMicros: '20',
      usageSource: 'provider',
      costSource: 'pricing_estimate',
    });
  });

  it('records saturated accounting and refuses further calls without losing model evidence', async () => {
    const model = 'numeric-boundary';
    await client.db
      .insertInto('model_pricing')
      .values({
        provider: 'simulated',
        model,
        version: 1,
        input_micros_per_million_tokens: '9223372036854775807',
        output_micros_per_million_tokens: '9223372036854775807',
        active: true,
      })
      .execute();
    const tenant = await seedTenant(client, 'budget-numeric-boundary');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({ model }, 2),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const first = await store.claimTask('numeric-first', 30_000, run.run.id);
    const second = await store.claimTask('numeric-second', 30_000, run.run.id);
    if (!first || !second) throw new Error('Tasks were not claimed');
    const entry = {
      callKey: 'budget-numeric-first',
      provider: 'simulated',
      model,
      request: {},
      estimate: { inputTokens: 1, outputTokens: 1 },
    };
    expect(await store.recordEffectSafety(first, 'non_idempotent')).toBe(true);
    expect(await store.recordEffectSafety(second, 'non_idempotent')).toBe(true);
    expect(await store.startModelCall(first, entry)).toEqual({ started: true });
    await store.finishModelCall(first, {
      callKey: entry.callKey,
      status: 'succeeded',
      response: { text: 'recorded answer' },
      usage: {
        inputTokens: 2_000_000_000,
        outputTokens: 2_000_000_000,
        totalTokens: 4_000_000_000,
        reported: true,
      },
    });
    expect(
      await client.db
        .selectFrom('execution_model_calls')
        .select(['status', 'total_tokens', 'response'])
        .where('call_key', '=', entry.callKey)
        .executeTakeFirstOrThrow(),
    ).toEqual({
      status: 'succeeded',
      total_tokens: 2_147_483_647,
      response: { text: 'recorded answer' },
    });
    expect(await store.getRunBudget(tenant.workspaceId, run.run.id)).toMatchObject({
      reservedTokens: 0,
      reservedCostMicros: '0',
      usedTokens: 2_147_483_647,
      usedCostMicros: '9223372036854775807',
    });
    expect(
      await store.startModelCall(second, { ...entry, callKey: 'budget-numeric-second' }),
    ).toMatchObject({
      started: false,
      reason: 'budget_exhausted',
    });
    const events = await store.listEvents(tenant.workspaceId, run.run.id, '0', 200);
    expect(events.find((event) => event.type === 'budget_reconciled')?.payload).toMatchObject({
      accountingSaturated: true,
    });
  });

  it('rejects standalone model evidence after its lease has expired', async () => {
    const tenant = await seedTenant(client, 'stale-model-evidence');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, llmDefinition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('stale-model', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    const callKey = 'stale-model-evidence';
    expect(
      await store.startModelCall(claim, {
        callKey,
        provider: 'simulated',
        model: 'mock-model',
        request: {},
        estimate: { inputTokens: 1, outputTokens: 1 },
      }),
    ).toEqual({ started: true });
    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim.attemptId)
      .execute();
    await expect(
      store.finishModelCall(claim, { callKey, status: 'succeeded', response: { text: 'late' } }),
    ).rejects.toBeInstanceOf(StaleAttemptError);
    expect(await store.recoverExpiredAttempts(10)).toBe(1);
    expect(
      await client.db
        .selectFrom('execution_model_calls')
        .select(['status', 'response'])
        .where('call_key', '=', callKey)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'unknown', response: null });
  });

  it('conservatively consumes the reservation when a provider outcome is unknown', async () => {
    const provider = new MockLlmProvider({
      handler: () => {
        throw new LlmProviderError({
          kind: 'timeout',
          message: 'The provider timed out.',
          retryable: false,
          ambiguous: true,
        });
      },
    });
    const tenant = await seedTenant(client, 'budget-unknown');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      llmDefinition({ maxOutputTokens: 10 }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 2_000 },
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    await runner.claimAndExecute('budget-worker', 30_000, run.run.id);

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget.reservedTokens).toBe(0);
    expect(budget.usedTokens).toBeGreaterThan(0);
    expect(budget.modelCalls).toBe(1);
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations[0]).toMatchObject({
      status: 'unknown',
      usageSource: 'estimate',
    });
    expect(reservations[0]?.actualTokens).toBeGreaterThan(0);
  });

  it('recovers a reservation after a crash and converts it to conservative usage', async () => {
    const tenant = await seedTenant(client, 'budget-recovery');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, llmDefinition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 2_000 },
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('budget-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    expect(
      await store.startModelCall(claim, {
        callKey: 'recovered-reservation',
        provider: 'simulated',
        model: 'mock-model',
        request: {},
        estimate: { inputTokens: 25, outputTokens: 5 },
      }),
    ).toEqual({ started: true });
    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBeGreaterThanOrEqual(1);

    const budget = await store.getRunBudget(tenant.workspaceId, run.run.id);
    expect(budget).toMatchObject({
      reservedTokens: 0,
      reservedCostMicros: '0',
      usedTokens: 30,
      modelCalls: 1,
    });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, run.run.id);
    expect(reservations[0]).toMatchObject({
      status: 'unknown',
      actualTokens: 30,
      usageSource: 'estimate',
    });
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect(task.status).toBe('unknown_outcome');
  });
});
