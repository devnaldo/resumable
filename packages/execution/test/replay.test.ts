import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentNodeExecutor, AgentToolRegistry } from '@resumable/agent';
import { builtinExecutors, ExecutorRegistry, validateWorkflowDefinition } from '@resumable/engine';
import {
  LlmNodeExecutor,
  LlmProviderError,
  LlmProviderRegistry,
  MockLlmProvider,
} from '@resumable/llm';
import {
  ExecutionStore,
  createRecordedReplay,
  getRecordedReplay,
  getRunHistory,
  listRecordedReplays,
  TaskRunner,
} from '../src/index.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function definition(model = 'mock-model'): Record<string, unknown> {
  const candidate = {
    schemaVersion: '1',
    nodes: [
      {
        id: 'llm',
        type: 'llm',
        outputs: ['text'],
        config: { provider: 'simulated', model, prompt: 'Say hello' },
      },
    ],
  };
  const result = validateWorkflowDefinition(candidate);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return candidate;
}

describe('flight recorder and recorded-output replay', () => {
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

  async function successfulRun(prefix: string): Promise<{
    tenant: { userId: string; workspaceId: string };
    runId: string;
    provider: MockLlmProvider;
    requests: number;
  }> {
    const tenant = await seedTenant(client, prefix);
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, definition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 2_000 },
      authorize: noopAuthorize,
    });
    let requests = 0;
    const provider = new MockLlmProvider({
      handler: () => {
        requests += 1;
        return { text: 'replayable hello' };
      },
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    await runner.claimAndExecute('replay-worker', 30_000, run.run.id);
    return { tenant, runId: run.run.id, provider, requests };
  }

  it('reconstructs a successful run from recorded outputs without new provider calls', async () => {
    const source = await successfulRun('replay-success');
    expect(source.requests).toBe(1);
    const before = await client.db
      .selectFrom('execution_model_calls')
      .select('id')
      .where('run_id', '=', source.runId)
      .execute();
    const replay = await createRecordedReplay(client, {
      workspaceId: source.tenant.workspaceId,
      runId: source.runId,
      createdBy: source.tenant.userId,
      authorize: noopAuthorize,
    });
    expect(replay).toMatchObject({
      sourceRunId: source.runId,
      mode: 'recorded_output',
      status: 'succeeded',
    });
    expect(replay.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(source.requests).toBe(1);

    const stored = await getRecordedReplay(client, source.tenant.workspaceId, replay.id);
    expect(stored.transcript).toMatchObject({
      mode: 'recorded_output',
      sourceRunId: source.runId,
      sourceRunStatus: 'succeeded',
    });
    const transcript = stored.transcript as { modelCalls: Array<Record<string, unknown>> };
    expect(transcript.modelCalls).toHaveLength(1);
    expect(transcript.modelCalls[0]).toMatchObject({
      provider: 'simulated',
      model: 'mock-model',
      status: 'succeeded',
    });
    const after = await client.db
      .selectFrom('execution_model_calls')
      .select('id')
      .where('run_id', '=', source.runId)
      .execute();
    expect(after).toEqual(before);
    const sourceRun = await store.getRun(source.tenant.workspaceId, source.runId);
    expect(sourceRun.status).toBe('succeeded');
    expect(sourceRun.output).toMatchObject({ nodes: { llm: { text: 'replayable hello' } } });

    const listed = await listRecordedReplays(client, source.tenant.workspaceId, source.runId);
    expect(listed.map((entry) => entry.id)).toEqual([replay.id]);
  });

  it('records missing recordings instead of inventing a result', async () => {
    const tenant = await seedTenant(client, 'replay-missing');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, definition());
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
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
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    await runner.claimAndExecute('replay-worker', 30_000, run.run.id);
    const replay = await createRecordedReplay(client, {
      workspaceId: tenant.workspaceId,
      runId: run.run.id,
      createdBy: tenant.userId,
      authorize: noopAuthorize,
    });
    expect(replay.status).toBe('missing_recordings');
    expect(replay.divergence).toMatchObject({
      missing: [expect.objectContaining({ reason: 'unknown_outcome' })],
    });
  });

  it('detects divergence when recorded task output disagrees with the recording', async () => {
    const source = await successfulRun('replay-divergence');
    const task = (await store.listTasks(source.tenant.workspaceId, source.runId))[0]!;
    const attempt = await client.db
      .selectFrom('task_attempts')
      .select('id')
      .where('task_id', '=', task.id)
      .executeTakeFirstOrThrow();
    await client.db
      .insertInto('execution_model_calls')
      .values({
        workspace_id: source.tenant.workspaceId,
        run_id: source.runId,
        task_id: task.id,
        attempt_id: attempt.id,
        call_key: `divergent-${Date.now()}`,
        provider: 'simulated',
        model: 'mock-model',
        status: 'succeeded',
        request: { model: 'mock-model', messages: [] },
        response: {
          provider: 'simulated',
          model: 'mock-model',
          text: 'different recorded output',
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, reported: true },
          latencyMs: 1,
        },
        input_tokens: 1,
        output_tokens: 1,
        total_tokens: 2,
        finished_at: sql`clock_timestamp()`,
      })
      .execute();
    const replay = await createRecordedReplay(client, {
      workspaceId: source.tenant.workspaceId,
      runId: source.runId,
      createdBy: source.tenant.userId,
      authorize: noopAuthorize,
    });
    expect(replay.status).toBe('diverged');
    expect(replay.divergence).toMatchObject({
      divergence: [expect.objectContaining({ reason: 'recorded_output_mismatch' })],
    });
  });

  it('replays recorded tool results for an agent run without executing a tool', async () => {
    const tenant = await seedTenant(client, 'replay-agent');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'agent',
          type: 'agent',
          outputs: ['text'],
          config: {
            agent: 'replay-agent',
            provider: 'simulated',
            model: 'mock-model',
            tools: ['calculator'],
          },
        },
      ],
    });
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      budget: { tokenLimit: 5_000, toolCallLimit: 4 },
      authorize: noopAuthorize,
    });
    let providerRequests = 0;
    let toolExecutions = 0;
    const provider = new MockLlmProvider({
      handler: () => {
        providerRequests += 1;
        return providerRequests === 1
          ? {
              text: null,
              finishReason: 'tool_calls',
              toolCalls: [
                { id: 'replay-tool', name: 'calculator', arguments: { expression: '2+2' } },
              ],
            }
          : { text: 'agent replay final' };
      },
    });
    const calculator = {
      name: 'calculator',
      description: 'calculate',
      effectSafety: 'pure' as const,
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string' } },
        required: ['expression'],
        additionalProperties: false,
      },
      async execute() {
        toolExecutions += 1;
        return { kind: 'success' as const, result: { value: 4 } };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new AgentNodeExecutor({
          providers: new LlmProviderRegistry([provider]),
          tools: new AgentToolRegistry([calculator]),
        }),
        ...builtinExecutors.filter((executor) => executor.type !== 'agent'),
      ]),
    });
    await runner.claimAndExecute('replay-agent-worker', 30_000, run.run.id);
    expect(providerRequests).toBe(2);
    expect(toolExecutions).toBe(1);

    const replay = await createRecordedReplay(client, {
      workspaceId: tenant.workspaceId,
      runId: run.run.id,
      createdBy: tenant.userId,
      authorize: noopAuthorize,
    });
    expect(replay.status).toBe('succeeded');
    const stored = await getRecordedReplay(client, tenant.workspaceId, replay.id);
    const transcript = stored.transcript as {
      modelCalls: unknown[];
      toolCalls: Array<Record<string, unknown>>;
    };
    expect(transcript.modelCalls).toHaveLength(2);
    expect(transcript.toolCalls).toHaveLength(1);
    expect(transcript.toolCalls[0]).toMatchObject({
      toolName: 'calculator',
      status: 'succeeded',
      result: { value: 4 },
    });
    expect(providerRequests).toBe(2);
    expect(toolExecutions).toBe(1);
  });

  it('reports transcript truncation instead of claiming a complete replay', async () => {
    const source = await successfulRun('replay-truncated');
    const task = (await store.listTasks(source.tenant.workspaceId, source.runId))[0]!;
    const attempt = await client.db
      .selectFrom('task_attempts')
      .select('id')
      .where('task_id', '=', task.id)
      .executeTakeFirstOrThrow();
    const base = Date.now();
    await client.db
      .insertInto('execution_model_calls')
      .values(
        Array.from({ length: 100 }, (_, index) => ({
          workspace_id: source.tenant.workspaceId,
          run_id: source.runId,
          task_id: task.id,
          attempt_id: attempt.id,
          call_key: `bulk-${base}-${index}`,
          provider: 'simulated',
          model: 'mock-model',
          status: 'succeeded' as const,
          request: { model: 'mock-model', messages: [] },
          response: {
            provider: 'simulated',
            model: 'mock-model',
            text: 'bulk',
            toolCalls: [],
            finishReason: 'stop',
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, reported: true },
            latencyMs: 1,
          },
          input_tokens: 1,
          output_tokens: 1,
          total_tokens: 2,
          finished_at: sql`clock_timestamp()`,
        })),
      )
      .execute();
    const replay = await createRecordedReplay(client, {
      workspaceId: source.tenant.workspaceId,
      runId: source.runId,
      createdBy: source.tenant.userId,
      authorize: noopAuthorize,
    });
    expect(replay.status).toBe('missing_recordings');
    expect(replay.divergence).toMatchObject({
      missing: [expect.objectContaining({ reason: 'transcript_truncated' })],
    });
  });

  it('bounds and redacts flight-recorder history payloads', async () => {
    const source = await successfulRun('replay-history');
    const history = await getRunHistory(client, source.tenant.workspaceId, source.runId, 20);
    expect(history.run.status).toBe('succeeded');
    expect(history.modelCalls).toHaveLength(1);
    expect(history.budget).toMatchObject({ usedTokens: expect.any(Number) });
    expect(history.timeline.length).toBeGreaterThan(0);
    expect(history.bounded.limit).toBe(20);

    const task = (await store.listTasks(source.tenant.workspaceId, source.runId))[0]!;
    const attempt = await client.db
      .selectFrom('task_attempts')
      .select('id')
      .where('task_id', '=', task.id)
      .executeTakeFirstOrThrow();
    await client.db
      .insertInto('execution_model_calls')
      .values({
        workspace_id: source.tenant.workspaceId,
        run_id: source.runId,
        task_id: task.id,
        attempt_id: attempt.id,
        call_key: `sensitive-${Date.now()}`,
        provider: 'simulated',
        model: 'mock-model',
        status: 'failed',
        request: {
          headers: { authorization: 'Bearer top-secret' },
          apiKey: 'sk-secret',
          nested: { token: 'secret-token', totalTokens: 2 },
        },
        error: { kind: 'authentication', message: 'safe' },
      })
      .execute();
    const redacted = await getRunHistory(client, source.tenant.workspaceId, source.runId, 20);
    const sensitive = redacted.modelCalls.find((call) =>
      String(call['callKey']).startsWith('sensitive-'),
    );
    expect(sensitive?.['request']).toMatchObject({
      headers: { authorization: '[REDACTED]' },
      apiKey: '[REDACTED]',
      nested: { token: '[REDACTED]', totalTokens: 2 },
    });
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('top-secret');
    expect(serialized).not.toContain('sk-secret');
    expect(serialized).not.toContain('secret-token');
    const bounded = await getRunHistory(client, source.tenant.workspaceId, source.runId, 1);
    expect(bounded.bounded.truncated).toBe(true);
  });

  it('isolates replay and history reads by workspace', async () => {
    const source = await successfulRun('replay-workspace');
    const other = await seedTenant(client, 'replay-other');
    const replay = await createRecordedReplay(client, {
      workspaceId: source.tenant.workspaceId,
      runId: source.runId,
      createdBy: source.tenant.userId,
      authorize: noopAuthorize,
    });
    await expect(getRecordedReplay(client, other.workspaceId, replay.id)).rejects.toMatchObject({
      name: 'ExecutionNotFoundError',
    });
    await expect(getRunHistory(client, other.workspaceId, source.runId, 10)).rejects.toMatchObject({
      name: 'ExecutionNotFoundError',
    });
    expect(await listRecordedReplays(client, other.workspaceId, source.runId)).toEqual([]);
    await expect(
      createRecordedReplay(client, {
        workspaceId: other.workspaceId,
        runId: source.runId,
        createdBy: other.userId,
        authorize: noopAuthorize,
      }),
    ).rejects.toMatchObject({ name: 'ExecutionNotFoundError' });
  });
});
