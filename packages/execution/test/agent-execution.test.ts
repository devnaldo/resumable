import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AgentNodeExecutor,
  AgentToolRegistry,
  defaultAgentTools,
  type AgentFaultInjection,
  type AgentTool,
} from '@resumable/agent';
import { builtinExecutors, ExecutorRegistry, validateWorkflowDefinition } from '@resumable/engine';
import {
  LlmProviderError,
  LlmProviderRegistry,
  MockLlmProvider,
  type LlmProvider,
  type LlmRequest,
  type MockLlmResult,
} from '@resumable/llm';
import {
  createRecordedReplay,
  ExecutionStore,
  TaskRunner,
  type ClaimedTask,
  type RunBudgetInput,
} from '../src/index.js';
import {
  businessInputs,
  businessInstructions,
  businessModel,
  businessReport,
  operation02cProvider,
} from './helpers/operation-02c-provider.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function agentDefinition(
  config: Record<string, unknown> = {},
  nodeOverrides: Record<string, unknown> = {},
  inputs: { name: string; type: string; required: boolean }[] = [],
): Record<string, unknown> {
  const candidate = {
    schemaVersion: '1',
    inputs,
    nodes: [
      {
        id: 'agent',
        type: 'agent',
        outputs: ['text'],
        config: {
          agent: 'test-agent',
          provider: 'simulated',
          model: 'mock-model',
          ...config,
        },
        ...nodeOverrides,
      },
    ],
  };
  const result = validateWorkflowDefinition(candidate);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return candidate;
}

function queueProvider(results: MockLlmResult[]): {
  provider: MockLlmProvider;
  requests: LlmRequest[];
} {
  const requests: LlmRequest[] = [];
  const provider = new MockLlmProvider({
    handler: (request) => {
      requests.push(request);
      const result = results.shift();
      if (!result) {
        throw new LlmProviderError({
          kind: 'invalid_request',
          message: 'No mock response queued.',
          retryable: false,
          ambiguous: false,
        });
      }
      return result;
    },
  });
  return { provider, requests };
}

describe('durable agent execution', () => {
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

  async function newAgentRun(options: {
    provider: LlmProvider;
    config?: Record<string, unknown>;
    nodeOverrides?: Record<string, unknown>;
    tools?: readonly AgentTool[];
    faults?: AgentFaultInjection;
    budget?: RunBudgetInput;
    input?: Record<string, number>;
  }): Promise<{
    tenant: { userId: string; workspaceId: string };
    runId: string;
    claim: ClaimedTask;
    runner: TaskRunner;
  }> {
    const tenant = await seedTenant(client, 'agent-execution');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      agentDefinition(
        options.config,
        options.nodeOverrides,
        Object.keys(options.input ?? {}).map((name) => ({ name, type: 'number', required: true })),
      ),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: options.input ?? {},
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
      authorize: noopAuthorize,
    });
    const executor = new AgentNodeExecutor({
      providers: new LlmProviderRegistry([options.provider]),
      tools: new AgentToolRegistry(options.tools ?? defaultAgentTools),
      ...(options.faults !== undefined ? { faults: options.faults } : {}),
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        executor,
        ...builtinExecutors.filter((entry) => entry.type !== 'agent'),
      ]),
    });
    const claim = await store.claimTask('agent-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Agent task was not claimed');
    return { tenant, runId: run.run.id, claim, runner };
  }

  async function executions(runId: string) {
    return client.db
      .selectFrom('agent_executions')
      .selectAll()
      .where('run_id', '=', runId)
      .execute();
  }

  async function checkpoints(executionId: string) {
    return client.db
      .selectFrom('agent_checkpoints')
      .select(['sequence', 'kind', 'state'])
      .where('agent_execution_id', '=', executionId)
      .orderBy('sequence', 'asc')
      .execute();
  }

  async function toolCalls(runId: string) {
    return client.db
      .selectFrom('agent_tool_calls')
      .selectAll()
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .execute();
  }

  it('executes a single-step agent and persists its execution/checkpoint history', async () => {
    const queued = queueProvider([{ text: 'final answer' }]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: [] },
    });
    const record = await runner.executeClaim(claim);
    expect(record.completion.accepted).toBe(true);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('succeeded');
    expect(task.outputs).toEqual({ text: 'final answer' });

    const rows = await executions(runId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'succeeded',
      model_calls: 1,
      tool_calls: 0,
      termination_reason: 'final_answer',
    });
    const history = await checkpoints(rows[0]!.id);
    expect(history.map((checkpoint) => checkpoint.kind)).toEqual(['model_response', 'final']);
    const modelCalls = await client.db
      .selectFrom('execution_model_calls')
      .select(['status', 'agent_execution_id', 'request'])
      .where('run_id', '=', runId)
      .execute();
    expect(modelCalls).toHaveLength(1);
    expect(modelCalls[0]).toMatchObject({
      status: 'succeeded',
      agent_execution_id: rows[0]!.id,
      request: { maxOutputTokens: 1_024 },
    });
    const events = await store.listEvents(tenant.workspaceId, runId, '0', 100);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'agent_started',
        'model_call_started',
        'agent_checkpoint',
        'model_call_finished',
        'agent_finished',
      ]),
    );
  });

  it('executes multiple tool calls and resumes the model with their results', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [
          { id: 'calc-1', name: 'calculator', arguments: { expression: '2+2' } },
          { id: 'lookup-1', name: 'mock_lookup', arguments: { key: 'alpha' } },
        ],
      },
      { text: 'tools done' },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator', 'mock_lookup'] },
    });
    const record = await runner.executeClaim(claim);
    expect(record.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.outputs).toEqual({ text: 'tools done' });
    const calls = await toolCalls(runId);
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.status === 'succeeded')).toBe(true);
    expect(calls[0]?.result).toEqual({ value: 4 });
    expect(calls[1]?.result).toMatchObject({ key: 'alpha', value: 'mock:alpha' });
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'succeeded', model_calls: 2, tool_calls: 2 });
    const history = await checkpoints(rows[0]!.id);
    expect(history.map((checkpoint) => checkpoint.kind)).toEqual(
      expect.arrayContaining(['model_response', 'tool_result', 'final']),
    );
    expect(queued.requests).toHaveLength(2);
    expect(queued.requests[1]?.messages.filter((message) => message.role === 'tool').length).toBe(
      2,
    );
  });

  it('resumes a business analysis, reconciles all calls, and replays its recorded report', async () => {
    const requests: LlmRequest[] = [];
    const provider = operation02cProvider((request) => requests.push(request));
    let interrupted = false;
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider,
      input: businessInputs,
      config: {
        model: businessModel,
        instructions: businessInstructions,
        tools: ['calculator'],
        responseFormat: { type: 'json_object' },
        maxIterations: 4,
        maxModelCalls: 4,
        maxToolCalls: 3,
      },
      nodeOverrides: {
        inputs: Object.fromEntries(
          Object.keys(businessInputs).map((name) => [name, `$inputs.${name}`]),
        ),
        outputs: Object.keys(businessReport),
        retry: { maxAttempts: 2, backoffSeconds: 0 },
      },
      faults: {
        afterModelCheckpoint: (state) => {
          if (state.modelCalls === 2 && !interrupted) {
            interrupted = true;
            throw new Error('Interrupt after committing the second model response.');
          }
        },
      },
      budget: { tokenLimit: 10_000, modelCallLimit: 4, toolCallLimit: 3 },
    });
    expect((await runner.executeClaim(claim)).completion.accepted).toBe(true);
    expect(interrupted).toBe(true);
    expect(requests).toHaveLength(2);
    expect(await toolCalls(runId)).toHaveLength(1);
    expect(await runner.claimAndExecute('business-recovery', 30_000, runId)).toMatchObject({
      completion: { accepted: true },
    });

    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task).toMatchObject({ status: 'succeeded', attemptCount: 2, outputs: businessReport });
    expect((await store.getRun(tenant.workspaceId, runId)).status).toBe('succeeded');
    const [execution] = await executions(runId);
    expect(execution).toMatchObject({ status: 'succeeded', model_calls: 4, tool_calls: 3 });
    const history = await checkpoints(execution!.id);
    expect(history.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(history.map(({ kind }) => kind)).toEqual([
      'model_response',
      'tool_result',
      'model_response',
      'tool_result',
      'model_response',
      'tool_result',
      'model_response',
      'final',
    ]);
    expect(history[7]?.state).toMatchObject({ finalOutput: businessReport });

    const recordedTools = await toolCalls(runId);
    const expectedCalls = [
      ['((150000-120000)/120000)*100', 25],
      ['150000-90000', 60000],
      ['(60000/150000)*100', 40],
    ] as const;
    expect(recordedTools).toHaveLength(3);
    expectedCalls.forEach(([expression, value], index) =>
      expect(recordedTools[index]).toMatchObject({
        tool_name: 'calculator',
        status: 'succeeded',
        arguments: { expression },
        result: { value },
      }),
    );
    expect(requests).toHaveLength(4);
    expect(
      requests.map(({ messages }) =>
        messages
          .filter((message) => message.role === 'tool')
          .map((message) => JSON.parse(message.content ?? 'null')),
      ),
    ).toEqual([
      [],
      expectedCalls.slice(0, 1).map(([, value]) => ({ ok: true, result: { value } })),
      expectedCalls.slice(0, 2).map(([, value]) => ({ ok: true, result: { value } })),
      expectedCalls.map(([, value]) => ({ ok: true, result: { value } })),
    ]);
    const modelCalls = () =>
      client.db
        .selectFrom('execution_model_calls')
        .select(['id', 'iteration', 'status', 'attempt_id'])
        .where('run_id', '=', runId)
        .orderBy('iteration', 'asc')
        .execute();
    const recordedModels = await modelCalls();
    expect(recordedModels.map(({ iteration, status }) => [iteration, status])).toEqual([
      [1, 'succeeded'],
      [2, 'succeeded'],
      [3, 'succeeded'],
      [4, 'succeeded'],
    ]);
    expect(recordedModels.slice(0, 2).every((call) => call.attempt_id === claim.attemptId)).toBe(
      true,
    );
    expect(recordedModels.slice(2).every((call) => call.attempt_id !== claim.attemptId)).toBe(true);
    expect(await store.getRunBudget(tenant.workspaceId, runId)).toMatchObject({
      modelCalls: 4,
      toolCalls: 3,
      reservedTokens: 0,
      usedTokens: 8,
      reservedCostMicros: '0',
    });
    const reservations = await store.listBudgetReservations(tenant.workspaceId, runId);
    expect(reservations).toHaveLength(7);
    expect(
      reservations.filter((row) => row.kind === 'model').map((row) => row.actualTokens),
    ).toEqual([2, 2, 2, 2]);
    expect(
      reservations.every((row) => row.status === 'reconciled' && row.finishedAt !== null),
    ).toBe(true);
    const events = await store.listEvents(tenant.workspaceId, runId, '0', 100);
    for (const type of ['budget_reserved', 'budget_reconciled']) {
      expect(events.filter((event) => event.type === type)).toHaveLength(7);
    }
    expect(events.filter((event) => event.type === 'agent_started')).toHaveLength(1);
    expect(
      await createRecordedReplay(client, {
        ...tenant,
        createdBy: tenant.userId,
        runId,
        authorize: noopAuthorize,
      }),
    ).toMatchObject({ mode: 'recorded_output', status: 'succeeded' });
    expect(requests).toHaveLength(4);
    expect(await modelCalls()).toEqual(recordedModels);
    expect(await toolCalls(runId)).toEqual(recordedTools);
  });

  it('feeds invalid and unauthorized tool requests back to the model without executing them', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'bad-1', name: 'calculator', arguments: { expression: 42 } }],
      },
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'bad-2', name: 'mock_lookup', arguments: { key: 'x' } }],
      },
      { text: 'recovered' },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'] },
    });
    const record = await runner.executeClaim(claim);
    expect(record.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.outputs).toEqual({ text: 'recovered' });
    const calls = await toolCalls(runId);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ tool_name: 'calculator', status: 'failed' });
    expect(calls[0]?.error).toMatchObject({ code: 'AGENT_TOOL_INVALID_ARGUMENTS' });
    expect(calls[1]).toMatchObject({ tool_name: 'mock_lookup', status: 'failed' });
    expect(calls[1]?.error).toMatchObject({ code: 'AGENT_TOOL_NOT_ALLOWED' });
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'succeeded', tool_calls: 2 });
  });

  it('enforces the tool-call limit', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [
          { id: 'limit-1', name: 'calculator', arguments: { expression: '1+1' } },
          { id: 'limit-2', name: 'calculator', arguments: { expression: '2+2' } },
        ],
      },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'], maxToolCalls: 1 },
    });
    await runner.executeClaim(claim);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('failed');
    expect(task.status).toBe('failed');
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      termination_reason: 'AGENT_MAX_TOOL_CALLS',
      tool_calls: 1,
    });
    expect(await toolCalls(runId)).toHaveLength(1);
  });

  it('enforces the model-call limit', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'model-limit', name: 'calculator', arguments: { expression: '2+2' } }],
      },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'], maxModelCalls: 1 },
    });
    await runner.executeClaim(claim);
    const run = await store.getRun(tenant.workspaceId, runId);
    expect(run.status).toBe('failed');
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      termination_reason: 'AGENT_MAX_MODEL_CALLS',
      model_calls: 1,
      tool_calls: 1,
    });
    expect(queued.requests).toHaveLength(1);
  });

  it('enforces the iteration limit across repeated tool use', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'iter-1', name: 'calculator', arguments: { expression: '1+1' } }],
      },
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'iter-2', name: 'calculator', arguments: { expression: '2+2' } }],
      },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'], maxIterations: 2, maxModelCalls: 8, maxToolCalls: 8 },
    });
    await runner.executeClaim(claim);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('failed');
    expect(task.status).toBe('failed');
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      termination_reason: 'AGENT_MAX_ITERATIONS',
      model_calls: 2,
      tool_calls: 2,
    });
    expect(await toolCalls(runId)).toHaveLength(2);
    expect(queued.requests).toHaveLength(2);
  });

  it('rejects an oversized agent context before dispatching a model call', async () => {
    const queued = queueProvider([]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: {
        tools: [],
        maxContextBytes: 1_024,
        systemPrompt: 'x'.repeat(4_000),
      },
    });
    await runner.executeClaim(claim);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('failed');
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'AGENT_CONTEXT_LIMIT' });
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      termination_reason: 'AGENT_CONTEXT_LIMIT',
      model_calls: 0,
      tool_calls: 0,
    });
    expect(queued.requests).toHaveLength(0);
    expect(
      await client.db
        .selectFrom('execution_model_calls')
        .select('id')
        .where('run_id', '=', runId)
        .execute(),
    ).toHaveLength(0);
  });

  it('feeds a tool-output schema violation back to the model without trusting the result', async () => {
    const invalidOutput: AgentTool = {
      name: 'broken_output',
      description: 'Returns a value that violates its declared output schema.',
      effectSafety: 'pure',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
      async execute() {
        return { kind: 'success', result: { value: 42 } };
      },
    };
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'bad-output', name: 'broken_output', arguments: {} }],
      },
      { text: 'recovered from bad output' },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['broken_output'] },
      tools: [invalidOutput],
    });
    const record = await runner.executeClaim(claim);
    expect(record.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('succeeded');
    expect(task.outputs).toEqual({ text: 'recovered from bad output' });
    const calls = await toolCalls(runId);
    expect(calls[0]).toMatchObject({ status: 'failed' });
    expect(calls[0]?.error).toMatchObject({ code: 'AGENT_TOOL_RESULT_INVALID' });
  });

  it('enforces the run model-call budget across agent iterations', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'budget-model', name: 'calculator', arguments: { expression: '1+1' } }],
      },
      { text: 'should not be requested' },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'], maxModelCalls: 8 },
      budget: { modelCallLimit: 1 },
    });
    await runner.executeClaim(claim);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'AGENT_BUDGET_MODEL_CALL_LIMIT' });
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      termination_reason: 'AGENT_BUDGET_MODEL_CALL_LIMIT',
      model_calls: 1,
      tool_calls: 1,
    });
    expect(queued.requests).toHaveLength(1);
    expect(
      await client.db
        .selectFrom('execution_model_calls')
        .select('id')
        .where('run_id', '=', runId)
        .execute(),
    ).toHaveLength(1);
    const budget = await store.getRunBudget(tenant.workspaceId, runId);
    expect(budget.modelCalls).toBe(1);
    expect(budget.reservedTokens).toBe(0);
  });

  it('enforces the run tool-call budget before executing the second tool', async () => {
    let executed = 0;
    const counting: AgentTool = {
      name: 'calculator',
      description: 'counting calculator',
      effectSafety: 'pure',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string' } },
        required: ['expression'],
        additionalProperties: false,
      },
      async execute() {
        executed += 1;
        return { kind: 'success', result: { value: executed } };
      },
    };
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [
          { id: 'budget-tool-1', name: 'calculator', arguments: { expression: '1+1' } },
          { id: 'budget-tool-2', name: 'calculator', arguments: { expression: '2+2' } },
        ],
      },
    ]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      tools: [counting],
      config: { tools: ['calculator'], maxToolCalls: 8 },
      budget: { toolCallLimit: 1 },
    });
    await runner.executeClaim(claim);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'AGENT_BUDGET_TOOL_CALL_LIMIT' });
    expect(executed).toBe(1);
    expect(await toolCalls(runId)).toHaveLength(1);
    const budget = await store.getRunBudget(tenant.workspaceId, runId);
    expect(budget.toolCalls).toBe(1);
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      termination_reason: 'AGENT_BUDGET_TOOL_CALL_LIMIT',
      tool_calls: 1,
    });
  });

  it('terminates an in-flight model call as unknown when the duration limit expires', async () => {
    const slow: LlmProvider = {
      name: 'simulated',
      complete(_request, options) {
        return new Promise((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('simulated late response')), 5_000);
          options.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(
                new LlmProviderError({
                  kind: 'aborted',
                  message: 'The provider request was aborted.',
                  retryable: false,
                  ambiguous: true,
                }),
              );
            },
            { once: true },
          );
        });
      },
    };
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: slow,
      config: { tools: [], maxDurationSeconds: 1 },
    });
    const record = await runner.executeClaim(claim);
    expect(record.completion.accepted).toBe(true);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('needs_attention');
    expect(task.status).toBe('unknown_outcome');
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'unknown_outcome' });
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .select(['status'])
      .where('run_id', '=', runId)
      .execute();
    expect(calls[0]?.status).toBe('unknown');
  });

  it('does not repeat a model call that was admitted before a crash', async () => {
    const queued = queueProvider([{ text: 'must not be requested' }]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: [] },
      budget: { tokenLimit: 2_000 },
      faults: {
        afterModelCallAdmission: () => {
          throw new Error('simulated crash after model admission');
        },
      },
    });
    const record = await runner.executeClaim(claim);
    expect(record.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('unknown_outcome');
    expect(queued.requests).toHaveLength(0);
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .select(['status'])
      .where('run_id', '=', runId)
      .execute();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe('unknown');
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'unknown_outcome' });
    const budget = await store.getRunBudget(tenant.workspaceId, runId);
    expect(budget.modelCalls).toBe(1);
    expect(budget.reservedTokens).toBe(0);
    expect(budget.usedTokens).toBeGreaterThan(0);
  });

  it('resumes from a committed model checkpoint after a crash and does not repeat the model call', async () => {
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'resume-calc', name: 'calculator', arguments: { expression: '3+3' } }],
      },
      { text: 'resumed final' },
    ]);
    let injected = false;
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'] },
      nodeOverrides: { retry: { maxAttempts: 2, backoffSeconds: 0 } },
      faults: {
        afterModelCheckpoint: () => {
          if (!injected) {
            injected = true;
            throw new Error('simulated crash after model checkpoint');
          }
        },
      },
    });
    const first = await runner.executeClaim(claim);
    expect(first.completion.accepted).toBe(true);
    const second = await runner.claimAndExecute('agent-worker', 30_000, runId);
    expect(second?.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('succeeded');
    expect(task.attemptCount).toBe(2);
    expect(queued.requests).toHaveLength(2);
    expect(await toolCalls(runId)).toHaveLength(1);
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'succeeded', model_calls: 2, tool_calls: 1 });
  });

  it('retries a safe tool after a crash between execution and checkpoint persistence', async () => {
    const base = defaultAgentTools.find((tool) => tool.name === 'calculator');
    if (!base) throw new Error('calculator fixture missing');
    let executionsCount = 0;
    const countingCalculator: AgentTool = {
      ...base,
      async execute(arguments_, context) {
        executionsCount += 1;
        return base.execute(arguments_, context);
      },
    };
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'safe-crash', name: 'calculator', arguments: { expression: '4+4' } }],
      },
      { text: 'safe retry final' },
    ]);
    let injected = false;
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['calculator'] },
      nodeOverrides: { retry: { maxAttempts: 2, backoffSeconds: 0 } },
      tools: [countingCalculator],
      faults: {
        afterToolExecution: () => {
          if (!injected) {
            injected = true;
            throw new Error('simulated crash after tool execution');
          }
        },
      },
    });
    await runner.executeClaim(claim);
    const second = await runner.claimAndExecute('agent-worker', 30_000, runId);
    expect(second?.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('succeeded');
    expect(executionsCount).toBe(2);
    const calls = await toolCalls(runId);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ status: 'succeeded' });
    expect(calls[0]?.completed_by_attempt_id).not.toBeNull();
    expect(queued.requests).toHaveLength(2);
  });

  it('does not repeat an unsafe tool after a crash between execution and checkpoint persistence', async () => {
    let executionsCount = 0;
    const unsafeTool: AgentTool = {
      name: 'external',
      description: 'Simulated non-idempotent tool.',
      effectSafety: 'non_idempotent',
      parameters: {
        type: 'object',
        properties: { operationId: { type: 'string' } },
        required: ['operationId'],
        additionalProperties: false,
      },
      async execute() {
        executionsCount += 1;
        return { kind: 'success', result: { applied: true } };
      },
    };
    const queued = queueProvider([
      {
        text: null,
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'unsafe-crash', name: 'external', arguments: { operationId: 'op-1' } }],
      },
      { text: 'should not be called' },
    ]);
    let injected = false;
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: ['external'] },
      nodeOverrides: { retry: { maxAttempts: 2, backoffSeconds: 0 } },
      tools: [unsafeTool],
      faults: {
        afterToolExecution: () => {
          if (!injected) {
            injected = true;
            throw new Error('simulated crash after unsafe tool execution');
          }
        },
      },
    });
    await runner.executeClaim(claim);
    const second = await runner.claimAndExecute('agent-worker', 30_000, runId);
    expect(second?.completion.accepted).toBe(true);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('needs_attention');
    expect(task.status).toBe('unknown_outcome');
    expect(executionsCount).toBe(1);
    expect(queued.requests).toHaveLength(1);
    const calls = await toolCalls(runId);
    expect(calls[0]).toMatchObject({ status: 'unknown' });
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'unknown_outcome' });
  });

  it('rejects stale agent checkpoint writes after lease reassignment', async () => {
    const queued = queueProvider([{ text: 'replacement' }]);
    const { runId, claim } = await newAgentRun({
      provider: queued.provider,
      config: { tools: [] },
      nodeOverrides: { retry: { maxAttempts: 2, backoffSeconds: 0 } },
    });
    expect(await store.recordEffectSafety(claim, 'idempotent')).toBe(true);
    const execution = await store.ensureAgentExecution(claim, {
      agentName: 'test-agent',
      provider: 'simulated',
      model: 'mock-model',
      config: {},
    });
    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBe(1);
    const replacement = await store.claimTask('replacement-agent', 30_000, runId);
    expect(replacement).toBeDefined();

    await expect(
      store.completeAgentModelCall(claim, {
        callKey: 'stale-agent-model',
        status: 'succeeded',
        response: { text: 'stale' },
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, reported: true },
        agentExecutionId: execution.id,
        iteration: 1,
        checkpoint: {
          sequence: 1,
          kind: 'model_response',
          state: {},
          iteration: 1,
          modelCalls: 1,
          toolCalls: 0,
        },
      }),
    ).rejects.toMatchObject({ name: 'StaleAttemptError' });
  });

  it('allows an admitted agent to finish while the run is cancel_requested', async () => {
    let releaseProvider: (() => void) | undefined;
    let markProviderCalled: (() => void) | undefined;
    const providerCalled = new Promise<void>((resolve) => {
      markProviderCalled = resolve;
    });
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const provider = new MockLlmProvider({
      handler: async () => {
        markProviderCalled?.();
        await providerGate;
        return { text: 'cancelled but complete' };
      },
    });
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider,
      config: { tools: [] },
    });
    const pending = runner.executeClaim(claim);
    await providerCalled;
    const cancelled = await store.requestCancel(tenant.workspaceId, runId, noopAuthorize);
    expect(cancelled.status).toBe('cancel_requested');
    releaseProvider?.();
    const record = await pending;
    expect(record.completion.accepted).toBe(true);
    const run = await store.getRun(tenant.workspaceId, runId);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(run.status).toBe('cancelled');
    expect(task.status).toBe('succeeded');
    const rows = await executions(runId);
    expect(rows[0]).toMatchObject({ status: 'succeeded' });
  });

  it('rejects a stale agent completion after lease reassignment', async () => {
    const queued = queueProvider([{ text: 'replacement final' }]);
    const { tenant, runId, claim, runner } = await newAgentRun({
      provider: queued.provider,
      config: { tools: [] },
      nodeOverrides: { retry: { maxAttempts: 2, backoffSeconds: 0 } },
    });
    expect(await store.recordEffectSafety(claim, 'idempotent')).toBe(true);
    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBe(1);
    const replacement = await store.claimTask('replacement-agent', 30_000, runId);
    expect(replacement).toBeDefined();
    const record = await runner.executeClaim(replacement!);
    expect(record.completion.accepted).toBe(true);
    const stale = await store.completeSuccess(claim, { text: 'stale' });
    expect(stale.accepted).toBe(false);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('succeeded');
    expect(task.attemptCount).toBe(2);
  });
});
