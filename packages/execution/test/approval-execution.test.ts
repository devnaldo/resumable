import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentNodeExecutor, AgentToolRegistry } from '@resumable/agent';
import { builtinExecutors, ExecutorRegistry } from '@resumable/engine';
import { LlmProviderError, LlmProviderRegistry, MockLlmProvider } from '@resumable/llm';
import { ExecutionStore, TaskRunner } from '../src/index.js';
import type { TaskExecutionRecord } from '../src/index.js';
import type { DatabaseClient } from '@resumable/database';
import {
  seedTenant,
  seedWorkflow,
  startExecutionTestDatabase,
  type ExecutionTestDatabase,
} from './helpers/database.js';

const noopAuthorize = async () => undefined;

function approvalWorkflow(expiresInSeconds?: number): Record<string, unknown> {
  return {
    schemaVersion: '1',
    nodes: [
      {
        id: 'approval',
        type: 'human_approval',
        outputs: ['approvalId', 'decision', 'decidedBy', 'decidedAt', 'reason'],
        config: {
          instructions: 'Review the change',
          reason: 'A human must review this step.',
          ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
        },
      },
      {
        id: 'after',
        type: 'transform',
        dependencies: ['approval'],
        inputs: { approval: '$nodes.approval.outputs.decision' },
        outputs: ['approval'],
        config: {},
      },
    ],
  };
}

describe('durable human approvals and operator resolution', () => {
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

  async function seedApprovalRun(
    executionStore = store,
    expiresInSeconds?: number,
  ): Promise<{
    tenant: { userId: string; workspaceId: string };
    runId: string;
    runner: TaskRunner;
    record: TaskExecutionRecord;
  }> {
    const tenant = await seedTenant(client, 'approval-execution');
    const workflow = await seedWorkflow(
      client,
      tenant.workspaceId,
      tenant.userId,
      approvalWorkflow(expiresInSeconds),
    );
    const run = await executionStore.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(executionStore, {
      registry: new ExecutorRegistry(builtinExecutors),
    });
    const record = await runner.claimAndExecute('approval-worker', 30_000, run.run.id);
    if (!record) throw new Error('Approval task was not claimed');
    return { tenant, runId: run.run.id, runner, record };
  }

  async function seedUnknownRun(
    label: string,
  ): Promise<{ tenant: { userId: string; workspaceId: string }; runId: string }> {
    const tenant = await seedTenant(client, label);
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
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
    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    await runner.claimAndExecute(`${label}-worker`, 30_000, run.run.id);
    expect((await store.getRun(tenant.workspaceId, run.run.id)).status).toBe('needs_attention');
    return { tenant, runId: run.run.id };
  }

  it('releases the worker slot while an approval is pending', async () => {
    const { tenant, runId, record } = await seedApprovalRun();
    expect(record.completion.accepted).toBe(true);
    expect(record.outcome.kind).toBe('waiting_approval');
    const task = (await store.listTasks(tenant.workspaceId, runId)).find(
      (entry) => entry.nodeId === 'approval',
    )!;
    expect(task.status).toBe('waiting_approval');
    expect(task.attemptCount).toBe(1);
    const attempt = await client.db
      .selectFrom('task_attempts')
      .select(['state', 'finished_at'])
      .where('run_id', '=', runId)
      .executeTakeFirstOrThrow();
    expect(attempt.state).toBe('succeeded');
    expect(attempt.finished_at).not.toBeNull();
    const run = await store.getRun(tenant.workspaceId, runId);
    expect(run.status).toBe('running');
    const approval = (await store.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0]!;
    expect(approval.status).toBe('pending');
    expect(approval.reason).toBe('A human must review this step.');

    // A second run can use the worker while the approval waits.
    const second = await seedApprovalRun();
    expect(second.record.completion.accepted).toBe(true);
  });

  it('survives a store restart and continues the workflow after approval', async () => {
    const { tenant, runId } = await seedApprovalRun();
    const restarted = new ExecutionStore(client);
    const pending = (await restarted.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0]!;
    const decided = await restarted.decideApproval(
      tenant.workspaceId,
      pending.id,
      tenant.userId,
      { decision: 'approve', reason: 'Reviewed and approved.', idempotencyKey: 'approve-once' },
      noopAuthorize,
    );
    expect(decided.status).toBe('approved');
    expect(decided.decidedBy).toBe(tenant.userId);
    const task = (await restarted.listTasks(tenant.workspaceId, runId)).find(
      (entry) => entry.nodeId === 'approval',
    )!;
    expect(task.status).toBe('succeeded');
    expect(task.outputs).toMatchObject({ decision: 'approved' });

    const runner = new TaskRunner(restarted, {
      registry: new ExecutorRegistry(builtinExecutors),
    });
    const after = await runner.claimAndExecute('approval-worker', 30_000, runId);
    expect(after?.completion.accepted).toBe(true);
    const run = await restarted.getRun(tenant.workspaceId, runId);
    expect(run.status).toBe('succeeded');
  });

  it('is idempotent for repeated decisions and rejects a conflicting decision', async () => {
    const { tenant, runId } = await seedApprovalRun();
    const approval = (await store.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0]!;
    const first = await store.decideApproval(
      tenant.workspaceId,
      approval.id,
      tenant.userId,
      { decision: 'approve', reason: 'ok', idempotencyKey: 'same-key' },
      noopAuthorize,
    );
    const duplicate = await store.decideApproval(
      tenant.workspaceId,
      approval.id,
      tenant.userId,
      { decision: 'approve', reason: 'ok again', idempotencyKey: 'same-key' },
      noopAuthorize,
    );
    expect(duplicate.status).toBe(first.status);
    await expect(
      store.decideApproval(
        tenant.workspaceId,
        approval.id,
        tenant.userId,
        { decision: 'reject', reason: 'no', idempotencyKey: 'other-key' },
        noopAuthorize,
      ),
    ).rejects.toMatchObject({ name: 'ExecutionConflictError' });
    await expect(
      store.decideApproval(
        tenant.workspaceId,
        approval.id,
        tenant.userId,
        { decision: 'reject', reason: 'conflict', idempotencyKey: 'same-key' },
        noopAuthorize,
      ),
    ).rejects.toMatchObject({ name: 'ExecutionConflictError' });
    const events = await client.db
      .selectFrom('human_approval_events')
      .select('type')
      .where('approval_id', '=', approval.id)
      .execute();
    expect(events.map((event) => event.type)).toEqual(['requested', 'approved']);
    const run = await store.getRun(tenant.workspaceId, runId);
    expect(run.status).toBe('running');
  });

  it('serializes concurrent conflicting approval decisions', async () => {
    const { tenant } = await seedApprovalRun();
    const approval = (await store.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0]!;
    const results = await Promise.allSettled([
      store.decideApproval(
        tenant.workspaceId,
        approval.id,
        tenant.userId,
        { decision: 'approve', reason: 'concurrent approve', idempotencyKey: 'concurrent-approve' },
        noopAuthorize,
      ),
      store.decideApproval(
        tenant.workspaceId,
        approval.id,
        tenant.userId,
        { decision: 'reject', reason: 'concurrent reject', idempotencyKey: 'concurrent-reject' },
        noopAuthorize,
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((result) => result.status === 'rejected');
    expect(failed?.status).toBe('rejected');
    if (failed?.status === 'rejected') {
      expect(failed.reason).toMatchObject({ name: 'ExecutionConflictError' });
    }
    const detail = await store.getApproval(tenant.workspaceId, approval.id);
    expect(['approved', 'rejected']).toContain(detail.status);
    expect(
      detail.events.filter((event) => ['approved', 'rejected'].includes(event.type)),
    ).toHaveLength(1);
  });

  it('cancels a pending approval when the run is cancelled', async () => {
    const { tenant, runId } = await seedApprovalRun();
    const approval = (await store.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0]!;
    const cancelled = await store.requestCancel(tenant.workspaceId, runId, noopAuthorize);
    expect(cancelled.status).toBe('cancelled');
    const detail = await store.getApproval(tenant.workspaceId, approval.id);
    expect(detail.status).toBe('cancelled');
    const task = (await store.listTasks(tenant.workspaceId, runId)).find(
      (entry) => entry.nodeId === 'approval',
    )!;
    expect(task.status).toBe('cancelled');
  });

  it('expires a pending approval and fails the run', async () => {
    const { tenant, runId } = await seedApprovalRun(store, 60);
    const approval = (await store.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0]!;
    await client.db
      .updateTable('human_approvals')
      .set({ expires_at: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', approval.id)
      .execute();
    expect(await store.expireApprovals(10, tenant.workspaceId)).toBe(1);
    const detail = await store.getApproval(tenant.workspaceId, approval.id);
    expect(detail.status).toBe('expired');
    const task = (await store.listTasks(tenant.workspaceId, runId)).find(
      (entry) => entry.nodeId === 'approval',
    )!;
    expect(task.status).toBe('failed');
    expect(task.error).toMatchObject({ code: 'APPROVAL_EXPIRED' });
    const run = await store.getRun(tenant.workspaceId, runId);
    expect(run.status).toBe('failed');
  });

  it('records operator resolution without overwriting unknown attempt evidence', async () => {
    const tenant = await seedTenant(client, 'approval-resolution');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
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
    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    await runner.claimAndExecute('resolution-worker', 30_000, run.run.id);
    const unknownRun = await store.getRun(tenant.workspaceId, run.run.id);
    expect(unknownRun.status).toBe('needs_attention');
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect(task.status).toBe('unknown_outcome');
    const attemptBefore = await client.db
      .selectFrom('task_attempts')
      .select(['id', 'state'])
      .where('run_id', '=', run.run.id)
      .executeTakeFirstOrThrow();

    const resolution = await store.resolveRun(
      tenant.workspaceId,
      run.run.id,
      tenant.userId,
      {
        action: 'terminate',
        reason: 'External verification showed the effect did not occur.',
        evidence: { verifiedBy: 'operator', reference: 'case-1' },
        idempotencyKey: 'terminate-1',
      },
      noopAuthorize,
    );
    expect(resolution.resolutionType).toBe('terminate');
    const terminated = await store.getRun(tenant.workspaceId, run.run.id);
    expect(terminated.status).toBe('failed');
    expect(terminated.error).toMatchObject({ code: 'OPERATOR_TERMINATED' });
    const attemptAfter = await client.db
      .selectFrom('task_attempts')
      .select(['id', 'state'])
      .where('run_id', '=', run.run.id)
      .executeTakeFirstOrThrow();
    expect(attemptAfter).toEqual(attemptBefore);
    const duplicate = await store.resolveRun(
      tenant.workspaceId,
      run.run.id,
      tenant.userId,
      {
        action: 'terminate',
        reason: 'duplicate',
        idempotencyKey: 'terminate-1',
      },
      noopAuthorize,
    );
    expect(duplicate.id).toBe(resolution.id);
    await expect(
      store.resolveRun(
        tenant.workspaceId,
        run.run.id,
        tenant.userId,
        {
          action: 'resume_safe',
          reason: 'reused key with a different action',
          idempotencyKey: 'terminate-1',
        },
        noopAuthorize,
      ),
    ).rejects.toMatchObject({ name: 'ExecutionConflictError' });
    expect(await store.listResolutions(tenant.workspaceId, run.run.id)).toHaveLength(1);
  });

  it('serializes concurrent duplicate operator resolutions', async () => {
    const { tenant, runId } = await seedUnknownRun('resolution-concurrent');
    const input = {
      action: 'terminate' as const,
      reason: 'External verification confirmed no charge.',
      idempotencyKey: 'concurrent-resolution',
    };
    const results = await Promise.all([
      store.resolveRun(tenant.workspaceId, runId, tenant.userId, input, noopAuthorize),
      store.resolveRun(tenant.workspaceId, runId, tenant.userId, input, noopAuthorize),
    ]);
    expect(results[0].id).toBe(results[1].id);
    expect(await store.listResolutions(tenant.workspaceId, runId)).toHaveLength(1);
  });

  it('refuses to resolve a cancelled run', async () => {
    const tenant = await seedTenant(client, 'resolution-cancelled');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [{ id: 'step', type: 'transform', outputs: ['value'], config: {} }],
    });
    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: workflow.workflowId,
      createdBy: tenant.userId,
      input: {},
      authorize: noopAuthorize,
    });
    const cancelled = await store.requestCancel(tenant.workspaceId, run.run.id, noopAuthorize);
    expect(cancelled.status).toBe('cancelled');
    await expect(
      store.resolveRun(
        tenant.workspaceId,
        run.run.id,
        tenant.userId,
        {
          action: 'terminate',
          reason: 'late termination attempt',
          idempotencyKey: 'cancelled-resolution',
        },
        noopAuthorize,
      ),
    ).rejects.toMatchObject({ name: 'ExecutionConflictError' });
  });

  it('refuses to auto-resume an unsafe unknown effect and allows safe retry', async () => {
    const tenant = await seedTenant(client, 'approval-resolution-unsafe');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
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
    const unsafeRunner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        {
          type: 'tool',
          effectSafety: 'non_idempotent',
          async execute() {
            return {
              kind: 'unknown_outcome',
              code: 'UNSAFE_UNKNOWN',
              message: 'unsafe external effect is unknown',
            };
          },
        },
      ]),
    });
    await unsafeRunner.claimAndExecute('unsafe-worker', 30_000, run.run.id);
    await expect(
      store.resolveRun(
        tenant.workspaceId,
        run.run.id,
        tenant.userId,
        {
          action: 'resume_safe',
          reason: 'try again',
          idempotencyKey: 'resume-unsafe',
        },
        noopAuthorize,
      ),
    ).rejects.toMatchObject({ name: 'ExecutionConflictError' });
  });

  it('resumes a pure unknown task and its cancelled downstream chain', async () => {
    const tenant = await seedTenant(client, 'approval-safe-resume-chain');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
        },
        {
          id: 'after',
          type: 'transform',
          dependencies: ['tool'],
          inputs: { value: '$nodes.tool.outputs.value' },
          outputs: ['value'],
          config: {},
        },
        {
          id: 'final',
          type: 'transform',
          dependencies: ['after'],
          inputs: { value: '$nodes.after.outputs.value' },
          outputs: ['value'],
          config: {},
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
        {
          type: 'tool',
          effectSafety: 'pure',
          async execute(_node, _inputs, context) {
            if (context.attemptNumber === 1) {
              return {
                kind: 'unknown_outcome',
                code: 'SIMULATED_UNKNOWN_ONCE',
                message: 'The first pure attempt had an unknown outcome.',
              };
            }
            return { kind: 'success', outputs: { value: 'recovered' } };
          },
        },
        ...builtinExecutors.filter((executor) => executor.type !== 'tool'),
      ]),
    });
    await runner.claimAndExecute('safe-resume-worker', 30_000, run.run.id);
    expect((await store.getRun(tenant.workspaceId, run.run.id)).status).toBe('needs_attention');
    await store.resolveRun(
      tenant.workspaceId,
      run.run.id,
      tenant.userId,
      {
        action: 'resume_safe',
        reason: 'The simulated effect is pure and idempotent.',
        idempotencyKey: 'safe-resume-chain',
      },
      noopAuthorize,
    );
    expect(
      (await runner.claimAndExecute('safe-resume-worker', 30_000, run.run.id))?.completion.accepted,
    ).toBe(true);
    expect(
      (await runner.claimAndExecute('safe-resume-worker', 30_000, run.run.id))?.completion.accepted,
    ).toBe(true);
    expect(
      (await runner.claimAndExecute('safe-resume-worker', 30_000, run.run.id))?.completion.accepted,
    ).toBe(true);
    const finished = await store.getRun(tenant.workspaceId, run.run.id);
    expect(finished.status).toBe('succeeded');
    expect(finished.output).toMatchObject({
      nodes: {
        after: { value: 'recovered' },
        final: { value: 'recovered' },
      },
    });
  });

  it('refuses safe resume for a terminal agent execution', async () => {
    const tenant = await seedTenant(client, 'approval-agent-resume');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'agent',
          type: 'agent',
          outputs: ['text'],
          config: { agent: 'resume-agent', provider: 'simulated', model: 'mock-model', tools: [] },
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
    const provider = new MockLlmProvider({
      handler: () => {
        throw new LlmProviderError({
          kind: 'timeout',
          message: 'ambiguous provider timeout',
          retryable: false,
          ambiguous: true,
        });
      },
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new AgentNodeExecutor({
          providers: new LlmProviderRegistry([provider]),
          tools: new AgentToolRegistry([]),
        }),
        ...builtinExecutors.filter((executor) => executor.type !== 'agent'),
      ]),
    });
    await runner.claimAndExecute('agent-resume-worker', 30_000, run.run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.run.id))[0]!;
    expect(task.status).toBe('unknown_outcome');
    await expect(
      store.resolveRun(
        tenant.workspaceId,
        run.run.id,
        tenant.userId,
        {
          action: 'resume_safe',
          reason: 'attempt automatic agent resume',
          idempotencyKey: 'agent-resume',
        },
        noopAuthorize,
      ),
    ).rejects.toMatchObject({ name: 'ExecutionConflictError' });
  });

  it('attests a task outcome and resumes dependents explicitly', async () => {
    const tenant = await seedTenant(client, 'approval-attest');
    const workflow = await seedWorkflow(client, tenant.workspaceId, tenant.userId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
        },
        {
          id: 'after',
          type: 'transform',
          dependencies: ['tool'],
          inputs: { value: '$nodes.tool.outputs.value' },
          outputs: ['value'],
          config: {},
        },
        {
          id: 'final',
          type: 'transform',
          dependencies: ['after'],
          inputs: { value: '$nodes.after.outputs.value' },
          outputs: ['value'],
          config: {},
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
    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    await runner.claimAndExecute('attest-worker', 30_000, run.run.id);
    const task = (await store.listTasks(tenant.workspaceId, run.run.id)).find(
      (entry) => entry.nodeId === 'tool',
    )!;
    await store.resolveRun(
      tenant.workspaceId,
      run.run.id,
      tenant.userId,
      {
        action: 'attest_task_outcome',
        taskId: task.id,
        outcome: 'succeeded',
        outputs: { value: 'operator-verified' },
        reason: 'External tool verified the effect.',
        evidence: { ticket: 'OPS-1' },
        idempotencyKey: 'attest-1',
      },
      noopAuthorize,
    );
    const after = await runner.claimAndExecute('attest-worker', 30_000, run.run.id);
    expect(after?.completion.accepted).toBe(true);
    const final = await runner.claimAndExecute('attest-worker', 30_000, run.run.id);
    expect(final?.completion.accepted).toBe(true);
    const finished = await store.getRun(tenant.workspaceId, run.run.id);
    expect(finished.status).toBe('succeeded');
    expect(finished.output).toMatchObject({
      nodes: {
        after: { value: 'operator-verified' },
        final: { value: 'operator-verified' },
      },
    });
  });
});
