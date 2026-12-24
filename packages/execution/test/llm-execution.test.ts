import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { builtinExecutors, ExecutorRegistry, validateWorkflowDefinition } from '@resumable/engine';
import {
  LlmNodeExecutor,
  LlmProviderError,
  LlmProviderRegistry,
  MockLlmProvider,
} from '@resumable/llm';
import { ExecutionStore, TaskRunner, type ClaimedTask } from '../src/index.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function definition(config: Record<string, unknown>): Record<string, unknown> {
  const candidate = {
    schemaVersion: '1',
    nodes: [{ id: 'llm', type: 'llm', outputs: ['text'], config }],
  };
  const result = validateWorkflowDefinition(candidate);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return candidate;
}

describe('durable LLM execution', () => {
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

  async function runWithProvider(
    provider: MockLlmProvider,
    config: Record<string, unknown> = {},
  ): Promise<{
    tenant: { userId: string; workspaceId: string };
    runId: string;
    claim: ClaimedTask;
    runner: TaskRunner;
  }> {
    const tenant = await seedTenant(client, 'llm-execution');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      definition({
        provider: 'simulated',
        model: 'mock-model',
        prompt: 'Say hello',
        ...config,
      }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const llmExecutor = new LlmNodeExecutor({
      registry: new LlmProviderRegistry([provider]),
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        llmExecutor,
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    const claim = await store.claimTask('llm-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    return { tenant, runId: run.run.id, claim, runner };
  }

  it('fences rotation and disable before budget admission while retaining an admitted call', async () => {
    const tenant = await seedTenant(client, 'managed-admission');
    const { id } = await client.db
      .insertInto('provider_connections')
      .values({
        workspace_id: tenant.workspaceId,
        name: 'Gemini fixture',
        provider: 'gemini',
        created_by: tenant.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await client.db
      .insertInto('provider_keyring_verifiers')
      .values({
        key_id: 'managed-admission-fixture',
        verifier: Buffer.alloc(32),
      })
      .execute();
    await client.db
      .insertInto('provider_connection_credentials')
      .values({
        workspace_id: tenant.workspaceId,
        connection_id: id,
        generation: 1,
        format_version: 1,
        key_id: 'managed-admission-fixture',
        nonce: Buffer.alloc(12),
        auth_tag: Buffer.alloc(16),
        ciphertext: Buffer.alloc(1),
      })
      .execute();

    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      definition({ provider: 'gemini', model: 'fixture', prompt: 'Say hello', connectionId: id }),
    );
    const create = {
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    };
    const run = await store.createRun(create);
    const claim = await store.claimTask('managed-admission-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    const entry = {
      callKey: 'managed-generation-admission',
      provider: 'gemini',
      model: 'fixture',
      request: { model: 'fixture', messages: [{ role: 'user', content: 'hello' }] },
      connection: { id, generation: 1 },
    };

    await client.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('provider_connections')
        .where('id', '=', id)
        .set({ credential_generation: 2, revision: 2 })
        .execute();
      await trx
        .updateTable('provider_connection_credentials')
        .where('connection_id', '=', id)
        .set({ generation: 2 })
        .execute();
    });
    await expect(store.startModelCall(claim, entry)).resolves.toEqual({
      started: false,
      reason: 'connection_changed',
    });
    expect((await store.getRunBudget(tenant.workspaceId, run.run.id)).modelCalls).toBe(0);

    const rotated = { ...entry, connection: { id, generation: 2 } };
    await expect(store.startModelCall(claim, rotated)).resolves.toEqual({ started: true });
    await client.db
      .updateTable('provider_connections')
      .where('id', '=', id)
      .set({ state: 'disabled', revision: 3 })
      .execute();
    await expect(store.createRun(create)).rejects.toMatchObject({
      code: 'PROVIDER_CONNECTION_UNAVAILABLE',
    });
    await expect(
      store.startModelCall(claim, { ...rotated, callKey: 'blocked-after-disable' }),
    ).resolves.toEqual({
      started: false,
      reason: 'connection_unavailable',
    });
    expect((await store.getRunBudget(tenant.workspaceId, run.run.id)).modelCalls).toBe(1);
    await store.finishModelCall(claim, {
      callKey: rotated.callKey,
      status: 'succeeded',
      response: { text: 'The admitted call settled.' },
    });
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .where('run_id', '=', run.run.id)
      .select(['provider_connection_id', 'provider_credential_generation', 'status'])
      .execute();
    expect(calls).toEqual([
      { provider_connection_id: id, provider_credential_generation: 2, status: 'succeeded' },
    ]);
  });

  it('persists admission, model request/response, usage, latency, and events', async () => {
    let observedAdmission = false;
    const observedAttempt: { attemptId: string | undefined } = { attemptId: undefined };
    const provider = new MockLlmProvider({
      handler: async () => {
        const attempt = await client.db
          .selectFrom('task_attempts')
          .select(['effect_started_at', 'worker_id'])
          .where('id', '=', observedAttempt.attemptId ?? '00000000-0000-4000-8000-000000000000')
          .executeTakeFirst();
        observedAdmission = attempt?.effect_started_at instanceof Date;
        return {
          text: 'hello from mock',
          usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6, reported: true },
          providerRequestId: 'mock-provider-request',
        };
      },
    });
    const { tenant, runId, claim, runner } = await runWithProvider(provider);
    observedAttempt.attemptId = claim.attemptId;
    const result = await runner.executeClaim(claim);
    expect(result.completion.accepted).toBe(true);
    expect(observedAdmission).toBe(true);

    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('succeeded');
    expect(task.effectSafety).toBe('non_idempotent');
    expect(task.outputs).toMatchObject({ text: 'hello from mock' });

    const calls = await client.db
      .selectFrom('execution_model_calls')
      .selectAll()
      .where('run_id', '=', runId)
      .execute();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      provider: 'simulated',
      model: 'mock-model',
      status: 'succeeded',
      provider_request_id: 'mock-provider-request',
      input_tokens: 4,
      output_tokens: 2,
      total_tokens: 6,
    });
    expect(calls[0]?.request).toMatchObject({ model: 'mock-model' });
    expect(calls[0]?.response).toMatchObject({ text: 'hello from mock' });
    expect(calls[0]?.latency_ms).toBeGreaterThanOrEqual(0);

    const events = await store.listEvents(tenant.workspaceId, runId, '0', 100);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'effect_admitted',
        'model_call_started',
        'model_call_finished',
        'task_succeeded',
      ]),
    );
    expect(JSON.stringify(calls)).not.toMatch(/api[_-]?key|authorization|secret/i);
  });

  it('preserves a dispatched model call as unknown evidence after lease expiry', async () => {
    const tenant = await seedTenant(client, 'llm-recovery');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      definition({
        provider: 'simulated',
        model: 'mock-model',
        prompt: 'Should not be called',
      }),
    );
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const claim = await store.claimTask('llm-crash-worker', 30_000, run.run.id);
    if (!claim) throw new Error('Task was not claimed');
    expect(await store.recordEffectSafety(claim, 'non_idempotent')).toBe(true);
    expect(
      await store.startModelCall(claim, {
        callKey: `${run.run.id}:${claim.taskId}:dispatched`,
        provider: 'simulated',
        model: 'mock-model',
        request: { model: 'mock-model', messages: [{ role: 'user', content: 'hello' }] },
      }),
    ).toEqual({ started: true });

    await client.db
      .updateTable('task_attempts')
      .set({ lease_expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', claim.attemptId)
      .execute();
    expect(await store.recoverExpiredAttempts(10)).toBeGreaterThanOrEqual(1);

    const state = await store.getRun(tenant.workspaceId, run.run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .select(['status', 'error'])
      .where('run_id', '=', run.run.id)
      .execute();
    expect(state.status).toBe('needs_attention');
    expect(task.status).toBe('unknown_outcome');
    expect(calls[0]).toMatchObject({ status: 'unknown' });
    const events = await store.listEvents(tenant.workspaceId, run.run.id, '0', 200);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'model_call_started',
        'model_call_finished',
        'attempt_expired',
        'task_unknown_outcome',
        'run_needs_attention',
      ]),
    );
    expect(events.find((event) => event.type === 'model_call_finished')?.payload).toMatchObject({
      status: 'unknown',
      errorKind: 'ATTEMPT_LEASE_EXPIRED',
    });
  });

  it('maps structured JSON into declared outputs', async () => {
    const provider = new MockLlmProvider({
      handler: () => ({ text: '{"result":"structured-value"}' }),
    });
    const tenant = await seedTenant(client, 'llm-structured');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'llm',
          type: 'llm',
          outputs: ['result'],
          config: {
            provider: 'simulated',
            model: 'mock-model',
            prompt: 'Return JSON',
            responseFormat: { type: 'json_object' },
          },
        },
      ],
    });
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({ registry: new LlmProviderRegistry([provider]) }),
        ...builtinExecutors.filter((executor) => executor.type !== 'llm'),
      ]),
    });
    const result = await runner.claimAndExecute('structured-worker', 30_000, run.run.id);
    expect(result?.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect(task.outputs).toEqual({ result: 'structured-value' });
  });

  it('treats a definitive authentication error as a failure, not an unknown charge', async () => {
    const provider = new MockLlmProvider({
      handler: () => {
        throw new LlmProviderError({
          kind: 'authentication',
          message: 'The provider rejected the credentials.',
          retryable: false,
          ambiguous: false,
        });
      },
    });
    const { tenant, runId, claim, runner } = await runWithProvider(provider);
    const result = await runner.executeClaim(claim);
    expect(result.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'LLM_AUTHENTICATION' });
    expect((await store.getRun(tenant.workspaceId, runId)).status).toBe('failed');
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .select(['status', 'error'])
      .where('run_id', '=', runId)
      .execute();
    expect(calls[0]?.status).toBe('failed');
  });

  it('treats an ambiguous provider timeout as unknown_outcome/needs_attention', async () => {
    const provider = new MockLlmProvider({
      handler: () => {
        throw new LlmProviderError({
          kind: 'timeout',
          message: 'The provider request timed out.',
          retryable: false,
          ambiguous: true,
        });
      },
    });
    const { tenant, runId, claim, runner } = await runWithProvider(provider);
    const result = await runner.executeClaim(claim);
    expect(result.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('unknown_outcome');
    expect(task.error).toMatchObject({ code: 'LLM_TIMEOUT' });
    expect((await store.getRun(tenant.workspaceId, runId)).status).toBe('needs_attention');
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .select(['status'])
      .where('run_id', '=', runId)
      .execute();
    expect(calls[0]?.status).toBe('unknown');
  });

  it('fails safely when the requested provider is not configured', async () => {
    const provider = new MockLlmProvider();
    const { tenant, runId, claim, runner } = await runWithProvider(provider, {
      provider: 'openai',
    });
    const result = await runner.executeClaim(claim);
    expect(result.completion.accepted).toBe(true);
    const task = (await store.listTasks(tenant.workspaceId, runId))[0]!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'LLM_PROVIDER_NOT_CONFIGURED' });
    const calls = await client.db
      .selectFrom('execution_model_calls')
      .select(['id'])
      .where('run_id', '=', runId)
      .execute();
    expect(calls).toHaveLength(0);
  });
});
