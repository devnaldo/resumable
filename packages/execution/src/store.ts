import { sql, type Selectable, type Transaction } from 'kysely';
import {
  TERMINAL_RUN_STATUSES,
  type EffectSafety,
  computeRetryDelayMs,
  validateRunInput,
  validateTaskOutputs,
  validateWorkflowDefinition,
  type JsonValue,
  type ModelCallFinishEntry,
  type ModelCallStartEntry,
  type JournalStartResult,
  type AgentCheckpointInput,
  type AgentExecutionFinish,
  type AgentExecutionInit,
  type AgentExecutionSnapshot,
  type AgentModelCallComplete,
  type AgentToolCallComplete,
  type AgentToolCallStart,
  type NormalizedWorkflowDefinition,
  runtimeJsonObjectSize,
} from '@resumable/engine';
import type {
  Database,
  DatabaseClient,
  ExecutionAttemptStatus,
  ExecutionRunStatus,
  ExecutionTaskStatus,
  HumanApprovalsTable,
  RunBudgetsTable,
  TaskAttemptsTable,
  TasksTable,
  WorkflowRunsTable,
} from '@resumable/database';
import {
  ExecutionConflictError,
  ProviderConnectionUnavailableError,
  ExecutionNotFoundError,
  IdempotencyConflictError,
  InvalidRunInputError,
  StaleAttemptError,
} from './errors.js';
import type { OperationalMetrics } from './metrics.js';
import type {
  ApprovalDecisionInput,
  ApprovalDetail,
  ApprovalEventSummary,
  ApprovalRequestInput,
  ApprovalSummary,
  ApprovalWaitResult,
  AttemptSummary,
  BudgetReservationSummary,
  ClaimedTask,
  CompleteTaskResult,
  CreateRunOptions,
  CreateRunResult,
  ExecutionEventSummary,
  OperatorResolutionInput,
  OperatorResolutionSummary,
  RunBudgetInput,
  RunBudgetSummary,
  RunSummary,
  TaskDetail,
  TaskFailure,
  TaskSummary,
} from './types.js';

interface RunJoinedRow {
  id: string;
  workspace_id: string;
  workflow_id: string;
  workflow_version_id: string;
  version: number;
  status: ExecutionRunStatus;
  input: unknown;
  output: unknown;
  error: unknown;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  cancel_requested_at: Date | null;
}

interface TaskRow {
  id: string;
  workspace_id: string;
  run_id: string;
  node_id: string;
  node_type: string;
  status: ExecutionTaskStatus;
  attempt_count: number;
  max_attempts: number;
  operator_attempt_allowance: number;
  effect_safety: EffectSafety;
  next_attempt_at: Date | null;
  outputs: unknown;
  error: unknown;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

interface AttemptRow {
  id: string;
  workspace_id: string;
  run_id: string;
  task_id: string;
  attempt_number: number;
  fence_token: string;
  worker_id: string;
  state: ExecutionAttemptStatus;
  effect_safety: EffectSafety;
  lease_expires_at: Date;
  heartbeat_at: Date;
  started_at: Date;
  finished_at: Date | null;
  result: unknown;
  error: unknown;
}

interface EventRow {
  id: string;
  workspace_id: string;
  run_id: string;
  task_id: string | null;
  attempt_id: string | null;
  type: string;
  payload: unknown;
  created_at: Date;
}

function toIso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

function isRunIdempotencyViolation(error: unknown): boolean {
  return (
    isUniqueViolation(error) &&
    String((error as { constraint?: unknown }).constraint).includes('run_idempotency')
  );
}

function hasAmbiguousEffect(
  attempt: Pick<Selectable<TaskAttemptsTable>, 'effect_started_at' | 'effect_safety'>,
): boolean {
  return (
    attempt.effect_started_at !== null &&
    (attempt.effect_safety === 'non_idempotent' || attempt.effect_safety === 'unknown')
  );
}

function sanitizeTaskFailure(failure: TaskFailure): TaskFailure {
  const code =
    typeof failure?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(failure.code)
      ? failure.code
      : 'TASK_EXECUTION_ERROR';
  const message =
    typeof failure?.message === 'string'
      ? failure.message.slice(0, 512).replace(/[\0\p{Surrogate}]/gu, '')
      : 'Task execution failed.';
  return {
    code,
    message,
    retryable: failure?.retryable === true,
    ...(failure?.ambiguous === true
      ? { ambiguous: true }
      : failure?.ambiguous === false
        ? { ambiguous: false }
        : {}),
  };
}

type RunListRow = Omit<RunJoinedRow, 'input' | 'output' | 'error'>;
type RunListSummary = Omit<RunSummary, 'input' | 'output' | 'error'>;

function toRunListSummary(row: RunListRow): RunListSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workflowId: row.workflow_id,
    workflowVersionId: row.workflow_version_id,
    workflowVersion: row.version,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
    cancelRequestedAt: toIso(row.cancel_requested_at),
  };
}

function toRunSummary(row: RunJoinedRow): RunSummary {
  return { ...toRunListSummary(row), input: row.input, output: row.output, error: row.error };
}

function toTaskSummary(row: TaskRow): TaskSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    nodeId: row.node_id,
    nodeType: row.node_type,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    operatorAttemptAllowance: row.operator_attempt_allowance,
    effectSafety: row.effect_safety,
    nextAttemptAt: toIso(row.next_attempt_at),
    outputs: row.outputs,
    error: row.error,
    createdAt: new Date(row.created_at).toISOString(),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
  };
}

function toAttemptSummary(row: AttemptRow): AttemptSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    taskId: row.task_id,
    attemptNumber: row.attempt_number,
    fenceToken: row.fence_token,
    workerId: row.worker_id,
    state: row.state,
    effectSafety: row.effect_safety,
    leaseExpiresAt: new Date(row.lease_expires_at).toISOString(),
    heartbeatAt: new Date(row.heartbeat_at).toISOString(),
    startedAt: new Date(row.started_at).toISOString(),
    finishedAt: toIso(row.finished_at),
    result: row.result,
    error: row.error,
  };
}

function toEventSummary(row: EventRow): ExecutionEventSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    taskId: row.task_id,
    attemptId: row.attempt_id,
    type: row.type,
    payload: row.payload,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const RUN_LIST_JOIN_SELECT = [
  'runs.id',
  'runs.workspace_id',
  'runs.workflow_id',
  'runs.workflow_version_id',
  'runs.status',
  'runs.created_at',
  'runs.started_at',
  'runs.finished_at',
  'runs.cancel_requested_at',
  'versions.version',
] as const;

const RUN_JOIN_SELECT = [
  ...RUN_LIST_JOIN_SELECT,
  'runs.input',
  'runs.output',
  'runs.error',
] as const;

const MAX_MODEL_CALL_RECORD_BYTES = 131_072;
const MAX_AGENT_STATE_BYTES = 131_072;
const MAX_POSTGRES_INTEGER = 2_147_483_647;
const MAX_POSTGRES_BIGINT = 9_223_372_036_854_775_807n;
const OPERATIONAL_EVENT_TYPES = new Set([
  'task_retry_scheduled',
  'attempt_expired',
  'task_unknown_outcome',
  'model_call_finished',
  'budget_reconciled',
]);

function modelErrorKind(error: unknown): string | undefined {
  const kind =
    typeof error === 'object' && error !== null ? (error as { kind?: unknown }).kind : undefined;
  return typeof kind === 'string' ? kind : undefined;
}

function safeOptionalText(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = value.replace(/[\0\p{Surrogate}]/gu, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, maximum) : undefined;
}

function normalizeBudgetInteger(value: number | string | undefined, label: string): bigint | null {
  if (value === undefined) return null;
  let parsed: bigint;
  try {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
      throw new RangeError('Expected a safe integer.');
    }
    parsed = BigInt(value);
  } catch {
    throw new ExecutionConflictError(`${label} is invalid.`);
  }
  if (parsed < 0n || parsed > MAX_POSTGRES_BIGINT) {
    throw new ExecutionConflictError(`${label} is invalid.`);
  }
  return parsed;
}

function normalizeBudgetLimit(value: number | undefined, label: string): number | null {
  if (value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_POSTGRES_INTEGER) {
    throw new ExecutionConflictError(`${label} is invalid.`);
  }
  return value;
}

function normalizeTokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function normalizeUsage(usage: {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reported: boolean;
  breakdownReported?: false;
}) {
  const input = normalizeTokenCount(usage.inputTokens);
  const output = normalizeTokenCount(usage.outputTokens);
  const total = Math.max(input + output, normalizeTokenCount(usage.totalTokens));
  return {
    inputTokens: Math.min(input, MAX_POSTGRES_INTEGER),
    outputTokens: Math.min(output, MAX_POSTGRES_INTEGER),
    totalTokens: Math.min(total, MAX_POSTGRES_INTEGER),
    saturated: total > MAX_POSTGRES_INTEGER,
    reported: usage.reported === true,
    breakdownReported: usage.breakdownReported !== false,
  };
}

function estimateCostMicros(
  inputTokens: number,
  outputTokens: number,
  inputMicrosPerMillion: string,
  outputMicrosPerMillion: string,
): bigint {
  const input = BigInt(Math.max(0, Math.trunc(inputTokens)));
  const output = BigInt(Math.max(0, Math.trunc(outputTokens)));
  const million = 1_000_000n;
  const inputCost = (input * BigInt(inputMicrosPerMillion) + million - 1n) / million;
  const outputCost = (output * BigInt(outputMicrosPerMillion) + million - 1n) / million;
  return inputCost + outputCost;
}

function toApprovalSummary(row: {
  id: string;
  workspace_id: string;
  run_id: string;
  task_id: string;
  status: string;
  instructions: string | null;
  reason: string | null;
  context: unknown;
  requested_by: string | null;
  expires_at: Date | null;
  decided_by: string | null;
  decision_reason: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
}): ApprovalSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    taskId: row.task_id,
    status: row.status as ApprovalSummary['status'],
    instructions: row.instructions,
    reason: row.reason,
    context: row.context,
    requestedBy: row.requested_by,
    expiresAt: toIso(row.expires_at),
    decidedBy: row.decided_by,
    decisionReason: row.decision_reason,
    decidedAt: toIso(row.decided_at),
    createdAt: toIso(row.created_at) as string,
    updatedAt: toIso(row.updated_at) as string,
  };
}

function toApprovalEvent(row: {
  id: string;
  type: string;
  actor_user_id: string | null;
  idempotency_key: string | null;
  reason: string | null;
  payload: unknown;
  created_at: Date;
}): ApprovalEventSummary {
  return {
    id: row.id,
    type: row.type as ApprovalEventSummary['type'],
    actorUserId: row.actor_user_id,
    idempotencyKey: row.idempotency_key,
    reason: row.reason,
    payload: row.payload,
    createdAt: toIso(row.created_at) as string,
  };
}

function toOperatorResolutionSummary(row: {
  id: string;
  run_id: string;
  task_id: string | null;
  resolution_type: string;
  outcome: string | null;
  reason: string;
  evidence: unknown;
  operator_user_id: string;
  idempotency_key: string;
  created_at: Date;
}): OperatorResolutionSummary {
  return {
    id: row.id,
    runId: row.run_id,
    taskId: row.task_id,
    resolutionType: row.resolution_type as OperatorResolutionSummary['resolutionType'],
    outcome: row.outcome as OperatorResolutionSummary['outcome'],
    reason: row.reason,
    evidence: row.evidence,
    operatorUserId: row.operator_user_id,
    idempotencyKey: row.idempotency_key,
    createdAt: toIso(row.created_at) as string,
  };
}

export class ExecutionStore {
  #claimCursor: { id: string; nextAt: string; createdAt: string } | undefined;
  #recoveryCursor: { id: string; leaseExpiresAt: string } | undefined;
  readonly #observedTransactions = new WeakMap<
    Transaction<Database>,
    Array<{ type: string; payload: unknown }>
  >();

  constructor(
    readonly database: DatabaseClient,
    private readonly metrics?: OperationalMetrics,
  ) {}

  private async observeTransaction<T>(
    callback: (trx: Transaction<Database>) => Promise<T>,
  ): Promise<T> {
    const transaction = this.database.db.transaction();
    if (this.metrics === undefined) return transaction.execute(callback);
    const events: Array<{ type: string; payload: unknown }> = [];
    const result = await transaction.execute((trx) => {
      this.#observedTransactions.set(trx, events);
      return callback(trx);
    });
    for (const event of events) this.metrics.recordExecutionEvent(event.type, event.payload);
    return result;
  }

  async requestApprovalAndWait(
    claim: ClaimedTask,
    input: ApprovalRequestInput,
  ): Promise<ApprovalWaitResult> {
    const instructions = safeOptionalText(input.instructions, 2_000);
    const reason = safeOptionalText(input.reason, 2_000);
    const contextSize = runtimeJsonObjectSize(input.context);
    if (contextSize === undefined || contextSize > MAX_AGENT_STATE_BYTES) {
      throw new ExecutionConflictError('Approval request context is invalid.');
    }
    if (
      input.expiresInSeconds !== undefined &&
      (!Number.isSafeInteger(input.expiresInSeconds) ||
        input.expiresInSeconds < 60 ||
        input.expiresInSeconds > 604_800)
    ) {
      throw new ExecutionConflictError('Approval expiration is invalid.');
    }
    const approvalKey = `${claim.runId}:${claim.taskId}`;
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const run = await this.lockRun(trx, claim.workspaceId, claim.runId);
      if (!run) throw new ExecutionNotFoundError('Workflow run not found.');
      if (run.cancel_requested_at !== null) {
        return {
          approvalId: '',
          status: 'cancelled',
          decisionReason: 'Run cancellation was requested before approval.',
          decidedBy: null,
          decidedAt: null,
          alreadyFinalized: false,
        };
      }
      if (TERMINAL_RUN_STATUSES.has(run.status)) {
        throw new ExecutionConflictError('Workflow run is terminal.');
      }
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) throw new StaleAttemptError();
      const task = await this.lockTask(trx, claim.workspaceId, claim.runId, claim.taskId);
      if (!task || task.status !== 'running' || task.current_attempt_id !== attempt.id) {
        throw new StaleAttemptError();
      }

      let approval = await trx
        .selectFrom('human_approvals')
        .selectAll()
        .where('approval_key', '=', approvalKey)
        .forUpdate()
        .executeTakeFirst();
      if (!approval) {
        const inserted = await trx
          .insertInto('human_approvals')
          .values({
            workspace_id: claim.workspaceId,
            run_id: claim.runId,
            task_id: claim.taskId,
            approval_key: approvalKey,
            status: 'pending',
            instructions: instructions ?? null,
            reason: reason ?? null,
            context: input.context,
            requested_by: run.created_by,
            expires_at:
              input.expiresInSeconds === undefined
                ? null
                : sql`clock_timestamp() + (${input.expiresInSeconds} * interval '1 second')`,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        approval = inserted;
        await trx
          .insertInto('human_approval_events')
          .values({
            workspace_id: claim.workspaceId,
            run_id: claim.runId,
            task_id: claim.taskId,
            approval_id: inserted.id,
            type: 'requested',
            actor_user_id: null,
            idempotency_key: null,
            reason: reason ?? null,
            payload: {
              instructions: instructions ?? null,
              expiresAt: toIso(inserted.expires_at),
            },
          })
          .execute();
        await this.appendEvent(trx, {
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          attemptId: claim.attemptId,
          type: 'approval_requested',
          payload: {
            approvalId: inserted.id,
            reason: reason ?? null,
            expiresAt: toIso(inserted.expires_at),
          },
        });
      }

      if (approval.status === 'pending' && approval.id !== undefined) {
        await trx
          .updateTable('task_attempts')
          .set({
            state: 'succeeded',
            finished_at: sql`clock_timestamp()`,
            result: { approvalId: approval.id },
          })
          .where('id', '=', attempt.id)
          .execute();
        await trx
          .updateTable('tasks')
          .set({
            status: 'waiting_approval',
            current_attempt_id: null,
            outputs: null,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', task.id)
          .execute();
        await this.appendEvent(trx, {
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          attemptId: claim.attemptId,
          type: 'task_waiting_approval',
          payload: { approvalId: approval.id },
        });
      }

      return {
        approvalId: approval.id,
        status: approval.status as ApprovalWaitResult['status'],
        decisionReason: approval.decision_reason,
        decidedBy: approval.decided_by,
        decidedAt: toIso(approval.decided_at),
        alreadyFinalized: false,
      };
    });
  }

  async decideApproval(
    workspaceId: string,
    approvalId: string,
    actorUserId: string,
    input: ApprovalDecisionInput,
    authorize: (trx: Transaction<Database>) => Promise<void>,
  ): Promise<ApprovalSummary> {
    const reason = safeOptionalText(input.reason, 2_000);
    if (reason === undefined) {
      throw new ExecutionConflictError('An approval decision reason is required.');
    }
    const idempotencyKey = safeOptionalText(input.idempotencyKey, 200);
    if (idempotencyKey === undefined) {
      throw new ExecutionConflictError('An approval decision idempotency key is required.');
    }
    return this.database.db.transaction().execute(async (trx) => {
      const pre = await trx
        .selectFrom('human_approvals')
        .select(['id', 'run_id', 'workspace_id'])
        .where('id', '=', approvalId)
        .where('workspace_id', '=', workspaceId)
        .executeTakeFirst();
      if (!pre) throw new ExecutionNotFoundError('Approval not found.');
      await this.lockRunEventStream(trx, pre.run_id);
      await authorize(trx);
      const run = await this.lockRun(trx, workspaceId, pre.run_id);
      if (!run) throw new ExecutionNotFoundError('Workflow run not found.');
      const approval = await trx
        .selectFrom('human_approvals')
        .selectAll()
        .where('id', '=', approvalId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const existingEvent = await trx
        .selectFrom('human_approval_events')
        .select(['type'])
        .where('approval_id', '=', approval.id)
        .where('idempotency_key', '=', idempotencyKey)
        .executeTakeFirst();
      const desiredType = input.decision === 'approve' ? 'approved' : 'rejected';
      if (approval.status !== 'pending') {
        if (
          existingEvent !== undefined &&
          (existingEvent.type === desiredType || approval.status === 'expired')
        ) {
          return toApprovalSummary(approval);
        }
        throw new ExecutionConflictError(
          existingEvent === undefined
            ? 'Approval has already been decided.'
            : 'The idempotency key was already used for a conflicting decision.',
        );
      }
      if (approval.expires_at !== null && approval.expires_at.getTime() <= Date.now()) {
        await this.expireApprovalInTransaction(
          trx,
          run,
          approval,
          'Approval expired before a decision was submitted.',
          idempotencyKey,
          actorUserId,
        );
        const refreshed = await trx
          .selectFrom('human_approvals')
          .selectAll()
          .where('id', '=', approval.id)
          .executeTakeFirstOrThrow();
        return toApprovalSummary(refreshed);
      }

      const task = await this.lockTask(trx, workspaceId, approval.run_id, approval.task_id);
      if (!task) throw new ExecutionNotFoundError('Approval task not found.');
      const decidedAt = sql<Date>`clock_timestamp()`;
      const updated = await trx
        .updateTable('human_approvals')
        .set({
          status: input.decision === 'approve' ? 'approved' : 'rejected',
          decided_by: actorUserId,
          decision_reason: reason,
          decided_at: decidedAt,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', approval.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('human_approval_events')
        .values({
          workspace_id: workspaceId,
          run_id: approval.run_id,
          task_id: approval.task_id,
          approval_id: approval.id,
          type: desiredType,
          actor_user_id: actorUserId,
          idempotency_key: idempotencyKey,
          reason,
          payload: { decision: input.decision },
        })
        .execute();

      if (input.decision === 'approve') {
        if (task.status === 'waiting_approval') {
          const outputs = {
            approvalId: approval.id,
            decision: 'approved',
            decidedBy: actorUserId,
            decidedAt: toIso(updated.decided_at) as string,
            reason,
          };
          await trx
            .updateTable('tasks')
            .set({
              status: 'succeeded',
              outputs,
              error: null,
              current_attempt_id: null,
              finished_at: sql`clock_timestamp()`,
              updated_at: sql`clock_timestamp()`,
            })
            .where('id', '=', task.id)
            .execute();
          await this.appendEvent(trx, {
            workspaceId,
            runId: approval.run_id,
            taskId: approval.task_id,
            type: 'approval_approved',
            payload: { approvalId: approval.id, actorUserId, reason },
          });
          await this.appendEvent(trx, {
            workspaceId,
            runId: approval.run_id,
            taskId: approval.task_id,
            type: 'task_succeeded',
            payload: { nodeId: task.node_id, operatorApproval: true },
          });
          if (run.cancel_requested_at === null) {
            await this.scheduleDependents(trx, workspaceId, approval.run_id, approval.task_id);
          }
          await this.finalizeRun(
            trx,
            workspaceId,
            approval.run_id,
            run.cancel_requested_at !== null,
          );
        }
      } else if (task.status === 'waiting_approval') {
        await this.rejectApprovalTask(
          trx,
          run,
          task,
          approval,
          'APPROVAL_REJECTED',
          reason,
          actorUserId,
        );
      }
      return toApprovalSummary(updated);
    });
  }

  async expireApprovals(limit = 20, workspaceId?: string): Promise<number> {
    const bounded = Math.min(100, Math.max(1, Math.trunc(limit)));
    let query = this.database.db
      .selectFrom('human_approvals')
      .select(['id'])
      .where('status', '=', 'pending')
      .where('expires_at', 'is not', null)
      .where(sql<boolean>`expires_at <= clock_timestamp()`)
      .orderBy('expires_at', 'asc')
      .limit(bounded);
    if (workspaceId !== undefined) {
      query = query.where('workspace_id', '=', workspaceId);
    }
    const rows = await query.execute();
    let expired = 0;
    for (const row of rows) {
      if (await this.expireApprovalById(row.id)) expired += 1;
    }
    return expired;
  }

  async listApprovals(
    workspaceId: string,
    status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled' | undefined,
    limit: number,
    offset: number,
  ): Promise<ApprovalSummary[]> {
    await this.expireApprovals(50, workspaceId);
    let query = this.database.db
      .selectFrom('human_approvals')
      .selectAll()
      .where('workspace_id', '=', workspaceId);
    if (status !== undefined) query = query.where('status', '=', status);
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(Math.min(100, Math.max(1, Math.trunc(limit))))
      .offset(Math.max(0, Math.trunc(offset)))
      .execute();
    return rows.map(toApprovalSummary);
  }

  async getApproval(workspaceId: string, approvalId: string): Promise<ApprovalDetail> {
    await this.expireApprovals(20, workspaceId);
    const row = await this.database.db
      .selectFrom('human_approvals')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('id', '=', approvalId)
      .executeTakeFirst();
    if (!row) throw new ExecutionNotFoundError('Approval not found.');
    const events = await this.database.db
      .selectFrom('human_approval_events')
      .selectAll()
      .where('approval_id', '=', approvalId)
      .orderBy('id', 'asc')
      .execute();
    return { ...toApprovalSummary(row), events: events.map(toApprovalEvent) };
  }

  async resolveRun(
    workspaceId: string,
    runId: string,
    actorUserId: string,
    input: OperatorResolutionInput,
    authorize: (trx: Transaction<Database>) => Promise<void>,
  ): Promise<OperatorResolutionSummary> {
    const reason = safeOptionalText(input.reason, 2_000);
    const idempotencyKey = safeOptionalText(input.idempotencyKey, 200);
    if (reason === undefined || idempotencyKey === undefined) {
      throw new ExecutionConflictError('A resolution reason and idempotency key are required.');
    }
    const evidenceSize = input.evidence === undefined ? 0 : runtimeJsonObjectSize(input.evidence);
    if (evidenceSize === undefined || evidenceSize > MAX_AGENT_STATE_BYTES) {
      throw new ExecutionConflictError('Operator resolution evidence is invalid.');
    }
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, runId);
      await authorize(trx);
      const run = await this.lockRun(trx, workspaceId, runId);
      if (!run) throw new ExecutionNotFoundError('Workflow run not found.');
      const existing = await trx
        .selectFrom('operator_resolutions')
        .selectAll()
        .where('workspace_id', '=', workspaceId)
        .where('run_id', '=', runId)
        .where('idempotency_key', '=', idempotencyKey)
        .executeTakeFirst();
      if (existing) {
        const sameRequest =
          existing.resolution_type === input.action &&
          existing.task_id === (input.taskId ?? null) &&
          existing.outcome ===
            (input.action === 'attest_task_outcome' ? (input.outcome ?? null) : null);
        if (!sameRequest) {
          throw new ExecutionConflictError(
            'The idempotency key was already used for a conflicting resolution.',
          );
        }
        return toOperatorResolutionSummary(existing);
      }
      if (run.status !== 'needs_attention') {
        throw new ExecutionConflictError('Only a needs_attention run can be operator-resolved.');
      }
      const inserted = await trx
        .insertInto('operator_resolutions')
        .values({
          workspace_id: workspaceId,
          run_id: runId,
          task_id: input.taskId ?? null,
          resolution_type: input.action,
          outcome: input.action === 'attest_task_outcome' ? (input.outcome ?? null) : null,
          reason,
          evidence: input.evidence ?? null,
          operator_user_id: actorUserId,
          idempotency_key: idempotencyKey,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      if (input.action === 'terminate' || input.action === 'confirm_failure') {
        const code =
          input.action === 'terminate' ? 'OPERATOR_TERMINATED' : 'OPERATOR_CONFIRMED_FAILURE';
        await trx
          .updateTable('workflow_runs')
          .set({
            status: 'failed',
            error: { code, reason, operatorUserId: actorUserId },
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', runId)
          .execute();
        await this.appendEvent(trx, {
          workspaceId,
          runId,
          type: 'run_failed',
          payload: { code, operatorAttested: true, resolutionId: inserted.id },
        });
        return toOperatorResolutionSummary(inserted);
      }

      if (input.action === 'resume_safe') {
        const unknownTasks = await trx
          .selectFrom('tasks')
          .selectAll()
          .where('workspace_id', '=', workspaceId)
          .where('run_id', '=', runId)
          .where('status', '=', 'unknown_outcome')
          .orderBy('id', 'asc')
          .forUpdate()
          .execute();
        if (unknownTasks.length === 0) {
          throw new ExecutionConflictError('There are no unknown-outcome tasks to resume.');
        }
        if (run.cancel_requested_at !== null) {
          throw new ExecutionConflictError('A cancelled run cannot be resumed.');
        }
        if (unknownTasks.some((task) => !['pure', 'idempotent'].includes(task.effect_safety))) {
          throw new ExecutionConflictError(
            'A task with an unsafe or unknown external effect cannot be automatically resumed.',
          );
        }
        const terminalAgentExecutions = await trx
          .selectFrom('agent_executions')
          .select(['task_id', 'status'])
          .where('workspace_id', '=', workspaceId)
          .where('run_id', '=', runId)
          .where(
            'task_id',
            'in',
            unknownTasks.map((task) => task.id),
          )
          .where('status', '<>', 'running')
          .executeTakeFirst();
        if (terminalAgentExecutions) {
          throw new ExecutionConflictError(
            'A terminal agent execution cannot be automatically resumed; attest or terminate it explicitly.',
          );
        }
        for (const task of unknownTasks) {
          const dispatchedModel = await trx
            .selectFrom('execution_model_calls')
            .select('id')
            .where('task_id', '=', task.id)
            .where('status', '=', 'dispatched')
            .executeTakeFirst();
          const dispatchedTool = await trx
            .selectFrom('agent_tool_calls')
            .select('id')
            .where('task_id', '=', task.id)
            .where('status', '=', 'dispatched')
            .executeTakeFirst();
          if (dispatchedModel || dispatchedTool) {
            throw new ExecutionConflictError(
              'A task still has an unresolved external call and cannot be automatically resumed.',
            );
          }
        }
        await this.rearmCancelledDescendants(
          trx,
          workspaceId,
          runId,
          unknownTasks.map((task) => String(task.id)),
        );
        for (const task of unknownTasks) {
          await trx
            .updateTable('tasks')
            .set({
              status: 'ready',
              error: null,
              outputs: null,
              current_attempt_id: null,
              next_attempt_at: sql`clock_timestamp()`,
              operator_attempt_allowance: sql`operator_attempt_allowance + 1`,
              finished_at: null,
              updated_at: sql`clock_timestamp()`,
            })
            .where('id', '=', task.id)
            .execute();
          await this.appendEvent(trx, {
            workspaceId,
            runId,
            taskId: task.id,
            type: 'task_ready',
            payload: { nodeId: task.node_id, operatorResume: true },
          });
        }
        await trx
          .updateTable('workflow_runs')
          .set({
            status: 'running',
            error: null,
            finished_at: null,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', runId)
          .execute();
        await this.appendEvent(trx, {
          workspaceId,
          runId,
          type: 'run_resumed',
          payload: { operatorAttested: true, resolutionId: inserted.id },
        });
        return toOperatorResolutionSummary(inserted);
      }

      if (input.action === 'attest_task_outcome') {
        if (input.taskId === undefined || input.outcome === undefined) {
          throw new ExecutionConflictError('Task outcome attestation requires a task and outcome.');
        }
        const task = await this.lockTask(trx, workspaceId, runId, input.taskId);
        if (!task || task.status !== 'unknown_outcome') {
          throw new ExecutionConflictError('Only an unknown-outcome task can be attested.');
        }
        if (input.outcome === 'succeeded') {
          const outputs = input.outputs ?? { operatorAttested: true };
          const outputsSize = runtimeJsonObjectSize(outputs);
          if (outputsSize === undefined || outputsSize > MAX_AGENT_STATE_BYTES) {
            throw new ExecutionConflictError('Operator-attested task outputs are invalid.');
          }
          await trx
            .updateTable('tasks')
            .set({
              status: 'succeeded',
              outputs,
              error: null,
              current_attempt_id: null,
              finished_at: sql`clock_timestamp()`,
              updated_at: sql`clock_timestamp()`,
            })
            .where('id', '=', task.id)
            .execute();
          await this.appendEvent(trx, {
            workspaceId,
            runId,
            taskId: task.id,
            type: 'task_succeeded',
            payload: {
              nodeId: task.node_id,
              operatorAttested: true,
              resolutionId: inserted.id,
              evidence: input.evidence ?? null,
            },
          });
          await trx
            .updateTable('workflow_runs')
            .set({
              status: 'running',
              error: null,
              finished_at: null,
              updated_at: sql`clock_timestamp()`,
            })
            .where('id', '=', runId)
            .execute();
          await this.appendEvent(trx, {
            workspaceId,
            runId,
            type: 'run_resumed',
            payload: { operatorAttested: true, resolutionId: inserted.id },
          });
          if (run.cancel_requested_at === null) {
            await this.scheduleDependents(trx, workspaceId, runId, task.id, true);
          }
          await this.finalizeRun(trx, workspaceId, runId, run.cancel_requested_at !== null);
        } else {
          const failure: TaskFailure = {
            code: 'OPERATOR_ATTESTED_FAILURE',
            retryable: false,
            message: reason,
            ambiguous: false,
          };
          await trx
            .updateTable('tasks')
            .set({
              status: 'failed',
              error: failure,
              current_attempt_id: null,
              finished_at: sql`clock_timestamp()`,
              updated_at: sql`clock_timestamp()`,
            })
            .where('id', '=', task.id)
            .execute();
          await this.appendEvent(trx, {
            workspaceId,
            runId,
            taskId: task.id,
            type: 'task_failed',
            payload: {
              nodeId: task.node_id,
              code: failure.code,
              operatorAttested: true,
              resolutionId: inserted.id,
            },
          });
          await this.finishRunAfterError(trx, task, failure, false);
        }
      }
      return toOperatorResolutionSummary(inserted);
    });
  }

  async listResolutions(
    workspaceId: string,
    runId: string,
    limit = 50,
  ): Promise<OperatorResolutionSummary[]> {
    const rows = await this.database.db
      .selectFrom('operator_resolutions')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(Math.min(100, Math.max(1, Math.trunc(limit))))
      .execute();
    return rows.map(toOperatorResolutionSummary);
  }

  async createRun(options: CreateRunOptions): Promise<CreateRunResult> {
    if (options.idempotencyKey !== undefined && options.requestHash === undefined) {
      throw new ExecutionConflictError('Idempotency key requires a request hash.');
    }
    const budgetInput: RunBudgetInput = options.budget ?? {};
    const tokenLimit = normalizeBudgetLimit(budgetInput.tokenLimit, 'Token budget');
    const costLimitMicros = normalizeBudgetInteger(budgetInput.costLimitMicros, 'Cost budget');
    const modelCallLimit = normalizeBudgetLimit(budgetInput.modelCallLimit, 'Model-call budget');
    const toolCallLimit = normalizeBudgetLimit(budgetInput.toolCallLimit, 'Tool-call budget');

    try {
      const result = await this.database.db.transaction().execute(async (trx) => {
        await options.authorize(trx);

        if (options.idempotencyKey !== undefined) {
          const existing = await this.findRunByIdempotencyKey(
            trx,
            options.workspaceId,
            options.idempotencyKey,
          );
          if (existing) {
            if (existing.request_hash !== options.requestHash) {
              throw new IdempotencyConflictError();
            }
            return { run: existing.run, created: false };
          }
        }

        const version = await this.findWorkflowVersion(trx, options);
        if (!version) {
          throw new ExecutionNotFoundError('Workflow version not found.');
        }

        const validated = validateWorkflowDefinition(version.definition);
        if (!validated.valid) {
          throw new ExecutionConflictError('Stored workflow definition is invalid.');
        }

        const selectedConnections = validated.definition.nodes.flatMap((node) =>
          (node.type === 'llm' || node.type === 'agent') && node.config.connectionId
            ? [{ id: node.config.connectionId, provider: node.config.provider }]
            : [],
        );
        if (selectedConnections.length > 0) {
          const available = await trx
            .selectFrom('provider_connections as connection')
            .innerJoin('provider_connection_credentials as credential', (join) =>
              join
                .onRef('credential.workspace_id', '=', 'connection.workspace_id')
                .onRef('credential.connection_id', '=', 'connection.id')
                .onRef('credential.generation', '=', 'connection.credential_generation'),
            )
            .select(['connection.id', 'connection.provider'])
            .where('connection.workspace_id', '=', options.workspaceId)
            .where('connection.state', '=', 'enabled')
            .where('connection.id', 'in', [...new Set(selectedConnections.map(({ id }) => id))])
            .orderBy('connection.id')
            .forShare('connection')
            .execute();
          const providers = new Map(available.map(({ id, provider }) => [id, provider]));
          if (selectedConnections.some(({ id, provider }) => providers.get(id) !== provider)) {
            throw new ProviderConnectionUnavailableError();
          }
        }

        const inputResult = validateRunInput(validated.definition, options.input);
        if (!inputResult.valid) {
          throw new InvalidRunInputError(
            inputResult.issues.map((issue) => ({
              path: issue.path.map(String).join('.'),
              message: issue.message,
            })),
          );
        }

        const run = await trx
          .insertInto('workflow_runs')
          .values({
            workspace_id: options.workspaceId,
            workflow_id: options.workflowId,
            workflow_version_id: version.id,
            created_by: options.createdBy,
            status: 'running',
            input: inputResult.input,
          })
          .returning([
            'id',
            'workspace_id',
            'workflow_id',
            'workflow_version_id',
            'status',
            'input',
            'output',
            'error',
            'created_at',
            'started_at',
            'finished_at',
            'cancel_requested_at',
          ])
          .executeTakeFirstOrThrow();

        await trx
          .insertInto('run_budgets')
          .values({
            workspace_id: options.workspaceId,
            run_id: run.id,
            token_limit: tokenLimit,
            cost_limit_micros: costLimitMicros === null ? null : costLimitMicros.toString(),
            model_call_limit: modelCallLimit,
            tool_call_limit: toolCallLimit,
          })
          .execute();

        await this.materializeRun(
          trx,
          run.id,
          options.workspaceId,
          validated.definition,
          validated.graph,
        );

        if (options.idempotencyKey !== undefined) {
          await trx
            .insertInto('run_idempotency_keys')
            .values({
              workspace_id: options.workspaceId,
              idempotency_key: options.idempotencyKey,
              request_hash: options.requestHash ?? '',
              run_id: run.id,
            })
            .execute();
        }

        return {
          run: toRunSummary({ ...run, version: version.version } as RunJoinedRow),
          created: true,
        };
      });

      return result;
    } catch (error) {
      if (options.idempotencyKey !== undefined && isRunIdempotencyViolation(error)) {
        const existing = await this.database.db.transaction().execute(async (trx) => {
          await options.authorize(trx);
          return this.findRunByIdempotencyKey(
            trx,
            options.workspaceId,
            options.idempotencyKey as string,
          );
        });
        if (!existing) {
          throw error;
        }
        if (existing.request_hash !== options.requestHash) {
          throw new IdempotencyConflictError();
        }
        return { run: existing.run, created: false };
      }
      throw error;
    }
  }

  async listRuns(workspaceId: string, limit: number, offset: number): Promise<RunListSummary[]> {
    const rows = await this.database.db
      .selectFrom('workflow_runs as runs')
      .innerJoin('workflow_versions as versions', 'versions.id', 'runs.workflow_version_id')
      .select(RUN_LIST_JOIN_SELECT)
      .where('runs.workspace_id', '=', workspaceId)
      .orderBy('runs.created_at', 'desc')
      .orderBy('runs.id', 'desc')
      .limit(limit)
      .offset(offset)
      .execute();
    return rows.map((row) => toRunListSummary(row as RunListRow));
  }

  async getRun(workspaceId: string, runId: string): Promise<RunSummary> {
    const row = await this.database.db
      .selectFrom('workflow_runs as runs')
      .innerJoin('workflow_versions as versions', 'versions.id', 'runs.workflow_version_id')
      .select(RUN_JOIN_SELECT)
      .where('runs.workspace_id', '=', workspaceId)
      .where('runs.id', '=', runId)
      .executeTakeFirst();
    if (!row) throw new ExecutionNotFoundError('Workflow run not found.');
    return toRunSummary(row as RunJoinedRow);
  }

  async listTasks(workspaceId: string, runId: string): Promise<TaskSummary[]> {
    await this.assertRunExists(workspaceId, runId);
    const rows = await this.database.db
      .selectFrom('tasks')
      .select([
        'id',
        'workspace_id',
        'run_id',
        'node_id',
        'node_type',
        'status',
        'attempt_count',
        'max_attempts',
        'operator_attempt_allowance',
        'effect_safety',
        'next_attempt_at',
        'outputs',
        'error',
        'created_at',
        'started_at',
        'finished_at',
      ])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .orderBy('node_id', 'asc')
      .execute();
    return rows.map((row) => toTaskSummary(row as TaskRow));
  }

  async getTask(workspaceId: string, runId: string, taskId: string): Promise<TaskDetail> {
    const task = await this.database.db
      .selectFrom('tasks')
      .select([
        'id',
        'workspace_id',
        'run_id',
        'node_id',
        'node_type',
        'status',
        'attempt_count',
        'max_attempts',
        'operator_attempt_allowance',
        'effect_safety',
        'next_attempt_at',
        'outputs',
        'error',
        'created_at',
        'started_at',
        'finished_at',
      ])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('id', '=', taskId)
      .executeTakeFirst();
    if (!task) throw new ExecutionNotFoundError('Task not found.');
    const attempts = await this.database.db
      .selectFrom('task_attempts')
      .select([
        'id',
        'workspace_id',
        'run_id',
        'task_id',
        'attempt_number',
        'fence_token',
        'worker_id',
        'state',
        'effect_safety',
        'lease_expires_at',
        'heartbeat_at',
        'started_at',
        'finished_at',
        'result',
        'error',
      ])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('task_id', '=', taskId)
      .orderBy('attempt_number', 'desc')
      .execute();
    return {
      ...toTaskSummary(task as TaskRow),
      attempts: attempts.map((row) => toAttemptSummary(row as AttemptRow)),
    };
  }

  async listEvents(
    workspaceId: string,
    runId: string,
    afterId: string,
    limit: number,
  ): Promise<ExecutionEventSummary[]> {
    await this.assertRunExists(workspaceId, runId);
    const rows = await this.database.db
      .selectFrom('execution_events')
      .select([
        'id',
        'workspace_id',
        'run_id',
        'task_id',
        'attempt_id',
        'type',
        'payload',
        'created_at',
      ])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('id', '>', afterId)
      .orderBy('id', 'asc')
      .limit(limit)
      .execute();
    return rows.map((row) => toEventSummary(row as EventRow));
  }

  async requestCancel(
    workspaceId: string,
    runId: string,
    authorize: (trx: Transaction<Database>) => Promise<void>,
  ): Promise<RunSummary> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, runId);
      await authorize(trx);
      const run = await trx
        .selectFrom('workflow_runs')
        .selectAll()
        .where('workspace_id', '=', workspaceId)
        .where('id', '=', runId)
        .forUpdate()
        .executeTakeFirst();
      if (!run) throw new ExecutionNotFoundError('Workflow run not found.');

      const version = await trx
        .selectFrom('workflow_versions')
        .select('version')
        .where('id', '=', run.workflow_version_id)
        .executeTakeFirstOrThrow();

      if (TERMINAL_RUN_STATUSES.has(run.status)) {
        return toRunSummary({ ...run, version: version.version } as RunJoinedRow);
      }

      if (run.status !== 'cancel_requested') {
        // The run row is exclusively locked, so no claim/admission can add a
        // new in-flight unsafe effect while this snapshot is taken. Record the
        // evidence before mutation so cancellation cannot erase it later.
        const unsafeInFlight: Array<{
          task_id: string;
          node_id: string;
          attempt_id: string;
          effect_safety: EffectSafety;
        }> = await trx
          .selectFrom('tasks as tasks')
          .innerJoin('task_attempts as attempts', 'attempts.id', 'tasks.current_attempt_id')
          .select([
            'tasks.id as task_id',
            'tasks.node_id',
            'attempts.id as attempt_id',
            'tasks.effect_safety',
          ])
          .where('tasks.workspace_id', '=', workspaceId)
          .where('tasks.run_id', '=', runId)
          .where('tasks.status', '=', 'running')
          .where('attempts.state', '=', 'running')
          .where(sql<boolean>`attempts.effect_started_at IS NOT NULL`)
          .where('tasks.effect_safety', 'in', ['non_idempotent', 'unknown'])
          .orderBy('tasks.id', 'asc')
          .execute();

        await trx
          .updateTable('workflow_runs')
          .set({
            status: 'cancel_requested',
            cancel_requested_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', runId)
          .execute();
        await this.appendEvent(trx, {
          workspaceId,
          runId,
          type: 'run_cancel_requested',
          payload: { unsafeInFlight: unsafeInFlight.length },
        });
        for (const unsafe of unsafeInFlight) {
          await this.appendEvent(trx, {
            workspaceId,
            runId,
            taskId: unsafe.task_id,
            attemptId: unsafe.attempt_id,
            type: 'unsafe_effect_in_flight',
            payload: { nodeId: unsafe.node_id, effectSafety: unsafe.effect_safety },
          });
        }
      }

      const cancellable = await trx
        .selectFrom('tasks')
        .select(['id', 'node_id'])
        .where('workspace_id', '=', workspaceId)
        .where('run_id', '=', runId)
        .where('status', 'in', ['pending', 'ready', 'retry_wait', 'waiting_approval'])
        .forUpdate()
        .execute();

      for (const task of cancellable) {
        await trx
          .updateTable('tasks')
          .set({
            status: 'cancelled',
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', task.id)
          .execute();
        await this.cancelPendingApprovalForTask(trx, workspaceId, runId, task.id, 'RUN_CANCELLED');
        await this.appendEvent(trx, {
          workspaceId,
          runId,
          taskId: task.id,
          type: 'task_cancelled',
          payload: { nodeId: task.node_id, reason: 'run_cancelled' },
        });
      }

      const running = await trx
        .selectFrom('tasks')
        .select(sql<string>`count(*)`.as('count'))
        .where('workspace_id', '=', workspaceId)
        .where('run_id', '=', runId)
        .where('status', '=', 'running')
        .executeTakeFirstOrThrow();

      if (Number(running.count) === 0) {
        await trx
          .updateTable('workflow_runs')
          .set({
            status: 'cancelled',
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', runId)
          .execute();
        await this.appendEvent(trx, { workspaceId, runId, type: 'run_cancelled', payload: {} });
      }

      const refreshed = await trx
        .selectFrom('workflow_runs')
        .selectAll()
        .where('id', '=', runId)
        .executeTakeFirstOrThrow();
      return toRunSummary({ ...refreshed, version: version.version } as RunJoinedRow);
    });
  }

  async claimTask(
    workerId: string,
    leaseMs: number,
    runId?: string,
  ): Promise<ClaimedTask | undefined> {
    const pageSize = 20;
    let candidateQuery = this.database.db
      .selectFrom('tasks')
      .select([
        'id',
        'workspace_id',
        'run_id',
        sql<string>`next_attempt_at::text`.as('next_at'),
        sql<string>`created_at::text`.as('created_at_cursor'),
      ])
      .where('status', 'in', ['ready', 'retry_wait'])
      .where(sql<boolean>`next_attempt_at <= clock_timestamp()`)
      .orderBy('next_attempt_at', 'asc')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(pageSize);
    if (runId !== undefined) {
      candidateQuery = candidateQuery.where('run_id', '=', runId);
    } else if (this.#claimCursor) {
      const cursor = this.#claimCursor;
      candidateQuery = candidateQuery.where(
        sql<boolean>`(next_attempt_at, created_at, id) >
          (${cursor.nextAt}::timestamptz, ${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }
    const candidates = await candidateQuery.execute();
    const last = candidates.at(-1);
    if (runId === undefined) {
      this.#claimCursor =
        last !== undefined && candidates.length === pageSize
          ? { id: last.id, nextAt: last.next_at, createdAt: last.created_at_cursor }
          : undefined;
    }

    let invalidCandidate: ExecutionConflictError | undefined;
    for (const candidate of candidates) {
      try {
        const claimed = await this.tryClaimTask(
          candidate.id,
          candidate.workspace_id,
          candidate.run_id,
          workerId,
          leaseMs,
        );
        if (claimed) {
          if (runId === undefined) this.#claimCursor = undefined;
          return claimed;
        }
      } catch (error) {
        if (!(error instanceof ExecutionConflictError)) throw error;
        invalidCandidate = error;
      }
    }
    if (invalidCandidate) throw invalidCandidate;
    return undefined;
  }

  async renewLease(claim: ClaimedTask, leaseMs: number): Promise<boolean> {
    return this.database.db.transaction().execute(async (trx) => {
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) return false;
      const result = await trx
        .updateTable('task_attempts')
        .set({
          lease_expires_at: sql`clock_timestamp() + (${leaseMs} * interval '1 millisecond')`,
          heartbeat_at: sql`clock_timestamp()`,
        })
        .where('id', '=', attempt.id)
        .where(sql<boolean>`lease_expires_at > clock_timestamp()`)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    });
  }

  async completeSuccess(
    claim: ClaimedTask,
    outputs: Record<string, JsonValue>,
  ): Promise<CompleteTaskResult> {
    const validation = validateTaskOutputs(claim.node, outputs);
    if (!validation.valid) {
      throw new ExecutionConflictError('Task outputs are invalid.');
    }

    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const run = await this.lockRun(trx, claim.workspaceId, claim.runId);
      if (!run) return { accepted: false, reason: 'run_not_found' };
      if (TERMINAL_RUN_STATUSES.has(run.status)) {
        return { accepted: false, reason: 'run_terminal' };
      }

      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) return { accepted: false, reason: 'stale_attempt' };
      const task = await this.lockTask(trx, claim.workspaceId, claim.runId, claim.taskId);
      if (!task || task.status !== 'running' || task.current_attempt_id !== attempt.id) {
        return { accepted: false, reason: 'stale_attempt' };
      }
      if (await this.hasDispatchedModelCall(trx, String(attempt.id))) {
        return { accepted: false, reason: 'model_call_unresolved' };
      }

      const completed = await trx
        .updateTable('task_attempts')
        .set({
          state: 'succeeded',
          finished_at: sql`clock_timestamp()`,
          result: validation.outputs,
        })
        .where('id', '=', String(attempt.id))
        .where(sql<boolean>`lease_expires_at > clock_timestamp()`)
        .executeTakeFirst();
      if (completed.numUpdatedRows === 0n) return { accepted: false, reason: 'stale_attempt' };
      await trx
        .updateTable('tasks')
        .set({
          status: 'succeeded',
          outputs: validation.outputs,
          error: null,
          current_attempt_id: null,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', String(task.id))
        .execute();

      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: String(attempt.id),
        type: 'task_succeeded',
        payload: { nodeId: task.node_id, attemptNumber: attempt.attempt_number },
      });

      if (run.cancel_requested_at === null) {
        await this.scheduleDependents(trx, claim.workspaceId, claim.runId, claim.taskId);
      }

      await this.finalizeRun(trx, claim.workspaceId, claim.runId, run.cancel_requested_at !== null);
      return { accepted: true };
    });
  }

  async completeFailure(claim: ClaimedTask, failure: TaskFailure): Promise<CompleteTaskResult> {
    failure = sanitizeTaskFailure(failure);
    return this.observeTransaction(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const run = await this.lockRun(trx, claim.workspaceId, claim.runId);
      if (!run) return { accepted: false, reason: 'run_not_found' };
      if (TERMINAL_RUN_STATUSES.has(run.status)) {
        return { accepted: false, reason: 'run_terminal' };
      }

      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) return { accepted: false, reason: 'stale_attempt' };
      const task = await this.lockTask(trx, claim.workspaceId, claim.runId, claim.taskId);
      if (!task || task.status !== 'running' || task.current_attempt_id !== attempt.id) {
        return { accepted: false, reason: 'stale_attempt' };
      }

      const unresolvedModelCalls = await this.markDispatchedModelCallsUnknown(
        trx,
        String(attempt.id),
        failure.code,
      );
      if (
        unresolvedModelCalls > 0 ||
        (hasAmbiguousEffect(attempt) && failure.ambiguous !== false)
      ) {
        return this.finishUnknownAttempt(trx, task, attempt, {
          code: failure.code,
          retryable: false,
          message: failure.message,
          unknownOutcome: true,
        });
      }

      const error = { code: failure.code, retryable: failure.retryable, message: failure.message };
      const completed = await trx
        .updateTable('task_attempts')
        .set({ state: 'failed', finished_at: sql`clock_timestamp()`, error })
        .where('id', '=', String(attempt.id))
        .where(sql<boolean>`lease_expires_at > clock_timestamp()`)
        .executeTakeFirst();
      if (completed.numUpdatedRows === 0n) return { accepted: false, reason: 'stale_attempt' };

      if (run.cancel_requested_at !== null) {
        await trx
          .updateTable('tasks')
          .set({
            status: 'cancelled',
            error,
            current_attempt_id: null,
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', String(task.id))
          .execute();
        await this.appendEvent(trx, {
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          attemptId: String(attempt.id),
          type: 'task_cancelled',
          payload: { nodeId: task.node_id, reason: 'run_cancelled', code: failure.code },
        });
        await this.markAgentExecutionForTask(trx, task, 'cancelled', 'RUN_CANCELLED');
        await this.finalizeRun(trx, claim.workspaceId, claim.runId, true);
        return { accepted: true };
      }

      if (
        failure.retryable &&
        task.attempt_count < task.max_attempts + task.operator_attempt_allowance
      ) {
        const delayMs = computeRetryDelayMs({
          backoffSeconds: task.backoff_seconds,
          attemptNumber: task.attempt_count,
        });
        await trx
          .updateTable('tasks')
          .set({
            status: 'retry_wait',
            error,
            current_attempt_id: null,
            next_attempt_at: sql`clock_timestamp() + (${delayMs} * interval '1 millisecond')`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', String(task.id))
          .execute();
        await this.appendEvent(trx, {
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          attemptId: String(attempt.id),
          type: 'task_failed',
          payload: {
            nodeId: task.node_id,
            code: failure.code,
            retryable: true,
            exhausted: false,
          },
        });
        await this.appendEvent(trx, {
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          type: 'task_retry_scheduled',
          payload: { attemptNumber: task.attempt_count, delayMs },
        });
        return { accepted: true };
      }

      await trx
        .updateTable('tasks')
        .set({
          status: 'failed',
          error,
          current_attempt_id: null,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', String(task.id))
        .execute();
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: String(attempt.id),
        type: 'task_failed',
        payload: {
          nodeId: task.node_id,
          code: failure.code,
          retryable: failure.retryable,
          exhausted: failure.retryable,
        },
      });

      await this.markAgentExecutionForTask(trx, task, 'failed', failure.code);
      await this.finishRunAfterError(trx, task, failure, false);
      return { accepted: true };
    });
  }

  async completeUnknownOutcome(
    claim: ClaimedTask,
    failure: TaskFailure,
  ): Promise<CompleteTaskResult> {
    return this.observeTransaction(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const run = await this.lockRun(trx, claim.workspaceId, claim.runId);
      if (!run) return { accepted: false, reason: 'run_not_found' };
      if (TERMINAL_RUN_STATUSES.has(run.status)) {
        return { accepted: false, reason: 'run_terminal' };
      }

      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) return { accepted: false, reason: 'stale_attempt' };
      const task = await this.lockTask(trx, claim.workspaceId, claim.runId, claim.taskId);
      if (!task || task.status !== 'running' || task.current_attempt_id !== attempt.id) {
        return { accepted: false, reason: 'stale_attempt' };
      }

      return this.finishUnknownAttempt(trx, task, attempt, {
        ...sanitizeTaskFailure(failure),
        unknownOutcome: true,
      });
    });
  }

  async recordEffectSafety(
    claim: ClaimedTask,
    effectSafety: EffectSafety,
    requiresModelJournal?: true,
  ): Promise<boolean> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      // Admission is the linearization point between cancellation and external
      // execution. Cancellation that commits first prevents a new effect from
      // starting; admission that commits first is durable evidence that the
      // attempt was authorized, so its result or uncertain outcome must be kept.
      const run = await trx
        .selectFrom('workflow_runs')
        .select('id')
        .where('workspace_id', '=', claim.workspaceId)
        .where('id', '=', claim.runId)
        .where('status', '=', 'running')
        .forShare()
        .executeTakeFirst();
      if (!run) return false;

      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt || attempt.effect_started_at !== null) return false;
      const task = await this.lockTask(trx, claim.workspaceId, claim.runId, claim.taskId);
      if (!task || task.status !== 'running' || task.current_attempt_id !== attempt.id)
        return false;

      const started = await trx
        .updateTable('task_attempts')
        .set({
          effect_started_at: sql`clock_timestamp()`,
          effect_safety: effectSafety,
          lease_expires_at: sql`clock_timestamp() + (${claim.leaseMs} * interval '1 millisecond')`,
          heartbeat_at: sql`clock_timestamp()`,
        })
        .where('id', '=', attempt.id)
        .where(sql<boolean>`lease_expires_at > clock_timestamp()`)
        .executeTakeFirst();
      if (started.numUpdatedRows === 0n) return false;

      await trx
        .updateTable('tasks')
        .set({ effect_safety: effectSafety, updated_at: sql`clock_timestamp()` })
        .where('id', '=', task.id)
        .execute();

      // Append-only evidence that this fenced attempt was admitted to begin an
      // external effect. A crash after this point is an uncertain outcome for
      // unsafe effect classes, even if the executor never returned.
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'effect_admitted',
        payload: {
          nodeId: task.node_id,
          attemptNumber: attempt.attempt_number,
          effectSafety,
          ...(requiresModelJournal === true ? { requiresModelJournal: true } : {}),
        },
      });
      return true;
    });
  }

  async startModelCall(
    claim: ClaimedTask,
    entry: ModelCallStartEntry,
  ): Promise<JournalStartResult> {
    const requestSize = runtimeJsonObjectSize(entry.request);
    if (requestSize === undefined || requestSize > MAX_MODEL_CALL_RECORD_BYTES) {
      throw new ExecutionConflictError('Model-call request is invalid.');
    }
    const callKey = safeOptionalText(entry.callKey, 300);
    const provider = safeOptionalText(entry.provider, 100);
    const model = safeOptionalText(entry.model, 200);
    if (callKey === undefined || provider === undefined || model === undefined) {
      throw new ExecutionConflictError('Model-call identity is invalid.');
    }
    const estimatedInput = entry.estimate?.inputTokens ?? 0;
    const estimatedOutput = entry.estimate?.outputTokens ?? 0;
    const estimatedTokens = estimatedInput + estimatedOutput;
    if (
      !Number.isSafeInteger(estimatedInput) ||
      !Number.isSafeInteger(estimatedOutput) ||
      estimatedInput < 0 ||
      estimatedOutput < 0 ||
      estimatedTokens > MAX_POSTGRES_INTEGER
    ) {
      throw new ExecutionConflictError('Model-call estimate is invalid.');
    }

    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt || attempt.effect_started_at === null) {
        return { started: false, reason: 'stale_attempt' };
      }
      if (entry.connection) {
        const connection = await trx
          .selectFrom('provider_connections')
          .select(['state', 'provider', 'credential_generation'])
          .where('workspace_id', '=', claim.workspaceId)
          .where('id', '=', entry.connection.id)
          .forUpdate()
          .executeTakeFirst();
        if (!connection || connection.state !== 'enabled' || connection.provider !== provider) {
          return { started: false, reason: 'connection_unavailable' };
        }
        if (connection.credential_generation !== entry.connection.generation) {
          return { started: false, reason: 'connection_changed' };
        }
      }
      const budget = await this.lockBudget(trx, claim);
      if (budget.model_calls >= (budget.model_call_limit ?? MAX_POSTGRES_INTEGER)) {
        return {
          started: false,
          reason: 'budget_call_limit',
          detail: 'The run model-call budget is exhausted.',
        };
      }
      const pricing = await this.activePricing(trx, provider, model);
      if (!pricing && budget.cost_limit_micros !== null) {
        return {
          started: false,
          reason: 'pricing_unavailable',
          detail: 'No active model pricing is configured for this provider/model.',
        };
      }
      const estimatedCost = pricing
        ? estimateCostMicros(
            estimatedInput,
            estimatedOutput,
            pricing.input_micros_per_million_tokens,
            pricing.output_micros_per_million_tokens,
          )
        : 0n;
      if (
        budget.used_tokens === MAX_POSTGRES_INTEGER ||
        budget.used_tokens + budget.reserved_tokens + estimatedTokens >
          (budget.token_limit ?? MAX_POSTGRES_INTEGER)
      ) {
        return {
          started: false,
          reason: 'budget_exhausted',
          detail: 'The run token budget cannot admit this model call.',
        };
      }
      if (
        BigInt(budget.used_cost_micros) === MAX_POSTGRES_BIGINT ||
        BigInt(budget.used_cost_micros) + BigInt(budget.reserved_cost_micros) + estimatedCost >
          BigInt(budget.cost_limit_micros ?? MAX_POSTGRES_BIGINT)
      ) {
        return {
          started: false,
          reason: 'budget_exhausted',
          detail: 'The run cost budget cannot admit this model call.',
        };
      }

      const inserted = await trx
        .insertInto('execution_model_calls')
        .values({
          ...(entry.connection
            ? {
                provider_connection_id: entry.connection.id,
                provider_credential_generation: entry.connection.generation,
              }
            : {}),

          workspace_id: claim.workspaceId,
          run_id: claim.runId,
          task_id: claim.taskId,
          attempt_id: claim.attemptId,
          call_key: callKey,
          provider,
          model,
          status: 'dispatched',
          request: entry.request,
          agent_execution_id: entry.agentExecutionId ?? null,
          iteration: entry.iteration ?? null,
        })
        .onConflict((oc) => oc.column('call_key').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) return { started: false, reason: 'duplicate' };

      await trx
        .insertInto('run_budget_reservations')
        .values({
          workspace_id: claim.workspaceId,
          run_id: claim.runId,
          reservation_key: callKey,
          kind: 'model',
          source: 'model',
          task_id: claim.taskId,
          attempt_id: claim.attemptId,
          pricing_id: pricing?.id ?? null,
          status: 'reserved',
          estimated_tokens: estimatedTokens,
          estimated_cost_micros: estimatedCost.toString(),
          reserved_tokens: estimatedTokens,
          reserved_cost_micros: estimatedCost.toString(),
        })
        .execute();
      await trx
        .updateTable('run_budgets')
        .set({
          reserved_tokens: sql`reserved_tokens + ${estimatedTokens}`,
          reserved_cost_micros: sql`reserved_cost_micros + ${estimatedCost.toString()}::bigint`,
          model_calls: sql`model_calls + 1`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', budget.id)
        .execute();

      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'budget_reserved',
        payload: {
          reservationKey: callKey,
          kind: 'model',
          estimatedTokens,
          estimatedCostMicros: estimatedCost.toString(),
          ...(pricing ? { pricingVersion: pricing.version } : {}),
        },
      });
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'model_call_started',
        payload: {
          callKey,
          provider,
          model,
          ...(entry.agentExecutionId !== undefined
            ? { agentExecutionId: entry.agentExecutionId }
            : {}),
          ...(entry.iteration !== undefined ? { iteration: entry.iteration } : {}),
        },
      });
      return { started: true };
    });
  }

  async finishModelCall(claim: ClaimedTask, entry: ModelCallFinishEntry): Promise<void> {
    const responseSize = entry.response === undefined ? 0 : runtimeJsonObjectSize(entry.response);
    if (responseSize === undefined || responseSize > MAX_MODEL_CALL_RECORD_BYTES) {
      throw new ExecutionConflictError('Model-call response is invalid.');
    }
    const errorSize = entry.error === undefined ? 0 : runtimeJsonObjectSize(entry.error);
    if (errorSize === undefined || errorSize > MAX_MODEL_CALL_RECORD_BYTES) {
      throw new ExecutionConflictError('Model-call error is invalid.');
    }
    if (entry.status === 'succeeded' && entry.response === undefined) {
      throw new ExecutionConflictError('A successful model call requires a response.');
    }
    const callKey = safeOptionalText(entry.callKey, 300);
    if (callKey === undefined) {
      throw new ExecutionConflictError('Model-call identity is invalid.');
    }
    const providerRequestId = safeOptionalText(entry.providerRequestId, 200);
    const usage = normalizeUsage(
      entry.usage ?? {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        reported: false,
      },
    );
    const inputTokens = usage.inputTokens;
    const outputTokens = usage.outputTokens;
    const totalTokens = usage.totalTokens;
    const latencyMs =
      entry.latencyMs === undefined ? null : Math.max(0, Math.trunc(entry.latencyMs));

    await this.observeTransaction(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) throw new StaleAttemptError();

      const updated = await trx
        .updateTable('execution_model_calls')
        .set({
          status: entry.status,
          response: entry.response ?? null,
          provider_request_id: providerRequestId ?? null,
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          total_tokens: totalTokens,
          latency_ms: latencyMs,
          error: entry.error ?? null,
          finished_at: sql`clock_timestamp()`,
        })
        .where('call_key', '=', callKey)
        .where('attempt_id', '=', claim.attemptId)
        .where('status', '=', 'dispatched')
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) {
        const existing = await trx
          .selectFrom('execution_model_calls')
          .select('status')
          .where('call_key', '=', callKey)
          .where('attempt_id', '=', claim.attemptId)
          .executeTakeFirst();
        if (!existing) throw new ExecutionConflictError('Model call was not found.');
        return;
      }

      await this.reconcileModelBudget(trx, callKey, entry.status, usage);
      const errorKind = modelErrorKind(entry.error);
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'model_call_finished',
        payload: {
          callKey,
          status: entry.status,
          inputTokens,
          outputTokens,
          totalTokens,
          ...(latencyMs !== null ? { latencyMs } : {}),
          ...(errorKind !== undefined ? { errorKind } : {}),
        },
      });
    });
  }

  async ensureAgentExecution(
    claim: ClaimedTask,
    init: AgentExecutionInit,
  ): Promise<AgentExecutionSnapshot> {
    const configSize = runtimeJsonObjectSize(init.config);
    if (configSize === undefined || configSize > MAX_AGENT_STATE_BYTES) {
      throw new ExecutionConflictError('Agent configuration is invalid.');
    }
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt || attempt.effect_started_at === null) throw new StaleAttemptError();

      const inserted = await trx
        .insertInto('agent_executions')
        .values({
          workspace_id: claim.workspaceId,
          run_id: claim.runId,
          task_id: claim.taskId,
          agent_name: init.agentName,
          provider: init.provider,
          model: init.model,
          config: init.config,
          status: 'running',
        })
        .onConflict((oc) => oc.columns(['run_id', 'task_id']).doNothing())
        .returning('id')
        .executeTakeFirst();
      const execution = await trx
        .selectFrom('agent_executions')
        .selectAll()
        .where('workspace_id', '=', claim.workspaceId)
        .where('run_id', '=', claim.runId)
        .where('task_id', '=', claim.taskId)
        .executeTakeFirstOrThrow();
      if (inserted) {
        await this.appendEvent(trx, {
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          attemptId: claim.attemptId,
          type: 'agent_started',
          payload: {
            agentExecutionId: execution.id,
            agentName: init.agentName,
            provider: init.provider,
            model: init.model,
          },
        });
      }

      const checkpoint = await trx
        .selectFrom('agent_checkpoints')
        .select(['sequence', 'state'])
        .where('agent_execution_id', '=', execution.id)
        .orderBy('sequence', 'desc')
        .limit(1)
        .executeTakeFirst();
      const unresolvedModel = await trx
        .selectFrom('execution_model_calls')
        .select(['call_key', 'provider', 'model'])
        .where('agent_execution_id', '=', execution.id)
        .where('status', '=', 'dispatched')
        .orderBy('created_at', 'asc')
        .limit(1)
        .executeTakeFirst();
      const unresolvedTools = await trx
        .selectFrom('agent_tool_calls')
        .select(['call_key', 'tool_name', 'effect_safety', 'arguments', 'iteration', 'call_index'])
        .where('agent_execution_id', '=', execution.id)
        .where('status', '=', 'dispatched')
        .orderBy('created_at', 'asc')
        .execute();

      return {
        id: execution.id,
        status: execution.status,
        sequence: checkpoint?.sequence ?? 0,
        state: checkpoint?.state,
        iteration: execution.iteration,
        modelCalls: execution.model_calls,
        toolCalls: execution.tool_calls,
        terminationReason: execution.termination_reason,
        error: execution.error,
        unresolvedModelCall: unresolvedModel
          ? {
              callKey: unresolvedModel.call_key,
              provider: unresolvedModel.provider,
              model: unresolvedModel.model,
            }
          : null,
        unresolvedToolCalls: unresolvedTools.map((tool) => ({
          callKey: tool.call_key,
          toolName: tool.tool_name,
          effectSafety: tool.effect_safety,
          arguments: tool.arguments,
          iteration: tool.iteration,
          callIndex: tool.call_index,
        })),
      };
    });
  }

  async completeAgentModelCall(claim: ClaimedTask, entry: AgentModelCallComplete): Promise<void> {
    const responseSize = entry.response === undefined ? 0 : runtimeJsonObjectSize(entry.response);
    const errorSize = entry.error === undefined ? 0 : runtimeJsonObjectSize(entry.error);
    if (
      responseSize === undefined ||
      responseSize > MAX_MODEL_CALL_RECORD_BYTES ||
      errorSize === undefined ||
      errorSize > MAX_MODEL_CALL_RECORD_BYTES
    ) {
      throw new ExecutionConflictError('Agent model-call evidence is invalid.');
    }
    const stateSize = runtimeJsonObjectSize(entry.checkpoint.state);
    if (stateSize === undefined || stateSize > MAX_AGENT_STATE_BYTES) {
      throw new ExecutionConflictError('Agent checkpoint state is invalid.');
    }
    const callKey = safeOptionalText(entry.callKey, 300);
    if (callKey === undefined) throw new ExecutionConflictError('Agent model call is invalid.');
    const providerRequestId = safeOptionalText(entry.providerRequestId, 200);
    const usage = normalizeUsage(
      entry.usage ?? {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        reported: false,
      },
    );

    const latencyMs =
      entry.latencyMs === undefined ? null : Math.max(0, Math.trunc(entry.latencyMs));
    const errorKind = modelErrorKind(entry.error);
    await this.observeTransaction(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) throw new StaleAttemptError();
      const execution = await trx
        .selectFrom('agent_executions')
        .select(['id', 'status'])
        .where('workspace_id', '=', claim.workspaceId)
        .where('run_id', '=', claim.runId)
        .where('task_id', '=', claim.taskId)
        .forUpdate()
        .executeTakeFirst();
      if (!execution || execution.status !== 'running') {
        throw new ExecutionConflictError('Agent execution is not running.');
      }

      const updated = await trx
        .updateTable('execution_model_calls')
        .set({
          status: entry.status,
          response: entry.response ?? null,
          provider_request_id: providerRequestId ?? null,
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
          total_tokens: usage.totalTokens,
          latency_ms: latencyMs,
          error: entry.error ?? null,
          finished_at: sql`clock_timestamp()`,
        })
        .where('call_key', '=', callKey)
        .where('agent_execution_id', '=', execution.id)
        .where('attempt_id', '=', claim.attemptId)
        .where('status', '=', 'dispatched')
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) {
        throw new ExecutionConflictError('Agent model call is not dispatched.');
      }

      await this.reconcileModelBudget(trx, callKey, entry.status, usage);
      await this.insertAgentCheckpoint(trx, claim, execution.id, entry.checkpoint);
      await trx
        .updateTable('agent_executions')
        .set({
          iteration: entry.checkpoint.iteration,
          model_calls: entry.checkpoint.modelCalls,
          tool_calls: entry.checkpoint.toolCalls,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', execution.id)
        .execute();
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'model_call_finished',
        payload: {
          callKey,
          status: entry.status,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
          ...(latencyMs !== null ? { latencyMs } : {}),
          ...(errorKind !== undefined ? { errorKind } : {}),
          agentExecutionId: execution.id,
          iteration: entry.iteration,
        },
      });
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'agent_checkpoint',
        payload: {
          agentExecutionId: execution.id,
          sequence: entry.checkpoint.sequence,
          kind: entry.checkpoint.kind,
        },
      });
    });
  }

  async startAgentToolCall(
    claim: ClaimedTask,
    entry: AgentToolCallStart,
  ): Promise<JournalStartResult> {
    const argumentsSize = runtimeJsonObjectSize(entry.arguments);
    if (argumentsSize === undefined || argumentsSize > MAX_AGENT_STATE_BYTES) {
      throw new ExecutionConflictError('Agent tool arguments are invalid.');
    }
    const callKey = safeOptionalText(entry.callKey, 300);
    const toolName = safeOptionalText(entry.toolName, 100);
    if (callKey === undefined || toolName === undefined) {
      throw new ExecutionConflictError('Agent tool call identity is invalid.');
    }
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt || attempt.effect_started_at === null) {
        return { started: false, reason: 'stale_attempt' };
      }
      const execution = await trx
        .selectFrom('agent_executions')
        .select(['id', 'status'])
        .where('workspace_id', '=', claim.workspaceId)
        .where('run_id', '=', claim.runId)
        .where('task_id', '=', claim.taskId)
        .forUpdate()
        .executeTakeFirst();
      if (!execution || execution.status !== 'running') {
        return { started: false, reason: 'stale_attempt' };
      }
      const budget = await this.lockBudget(trx, claim);
      if (budget.tool_call_limit !== null && budget.tool_calls >= budget.tool_call_limit) {
        return {
          started: false,
          reason: 'budget_call_limit',
          detail: 'The run tool-call budget is exhausted.',
        };
      }

      const inserted = await trx
        .insertInto('agent_tool_calls')
        .values({
          workspace_id: claim.workspaceId,
          run_id: claim.runId,
          task_id: claim.taskId,
          attempt_id: claim.attemptId,
          agent_execution_id: execution.id,
          iteration: entry.iteration,
          call_index: entry.callIndex,
          call_key: callKey,
          tool_name: toolName,
          effect_safety: entry.effectSafety,
          status: 'dispatched',
          arguments: entry.arguments,
        })
        .onConflict((oc) => oc.column('call_key').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) return { started: false, reason: 'duplicate' };

      await trx
        .insertInto('run_budget_reservations')
        .values({
          workspace_id: claim.workspaceId,
          run_id: claim.runId,
          reservation_key: callKey,
          kind: 'tool',
          source: 'agent_tool',
          task_id: claim.taskId,
          attempt_id: claim.attemptId,
          status: 'reserved',
          estimated_tokens: 0,
          estimated_cost_micros: '0',
          reserved_tokens: 0,
          reserved_cost_micros: '0',
        })
        .execute();
      await trx
        .updateTable('run_budgets')
        .set({
          tool_calls: sql`tool_calls + 1`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', budget.id)
        .execute();

      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'budget_reserved',
        payload: {
          reservationKey: callKey,
          kind: 'tool',
          estimatedTokens: 0,
          estimatedCostMicros: '0',
        },
      });
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'agent_tool_call_started',
        payload: {
          callKey,
          toolName,
          effectSafety: entry.effectSafety,
          agentExecutionId: execution.id,
          iteration: entry.iteration,
          callIndex: entry.callIndex,
        },
      });
      return { started: true };
    });
  }

  async reserveNodeToolCall(
    claim: ClaimedTask,
    reservationKey: string,
  ): Promise<JournalStartResult> {
    const key = safeOptionalText(reservationKey, 300);
    if (key === undefined) {
      throw new ExecutionConflictError('Tool-call reservation identity is invalid.');
    }
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt || attempt.effect_started_at === null) {
        return { started: false, reason: 'stale_attempt' };
      }
      const budget = await this.lockBudget(trx, claim);
      if (budget.tool_call_limit !== null && budget.tool_calls >= budget.tool_call_limit) {
        return {
          started: false,
          reason: 'budget_call_limit',
          detail: 'The run tool-call budget is exhausted.',
        };
      }
      const inserted = await trx
        .insertInto('run_budget_reservations')
        .values({
          workspace_id: claim.workspaceId,
          run_id: claim.runId,
          reservation_key: key,
          kind: 'tool',
          source: 'node_tool',
          task_id: claim.taskId,
          attempt_id: claim.attemptId,
          status: 'reserved',
          estimated_tokens: 0,
          estimated_cost_micros: '0',
          reserved_tokens: 0,
          reserved_cost_micros: '0',
        })
        .onConflict((oc) => oc.column('reservation_key').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) return { started: false, reason: 'duplicate' };
      await trx
        .updateTable('run_budgets')
        .set({
          tool_calls: sql`tool_calls + 1`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', budget.id)
        .execute();
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'budget_reserved',
        payload: {
          reservationKey: key,
          kind: 'tool',
          source: 'node_tool',
          estimatedTokens: 0,
          estimatedCostMicros: '0',
        },
      });
      return { started: true };
    });
  }

  async finishNodeToolCall(
    claim: ClaimedTask,
    reservationKey: string,
    status: 'succeeded' | 'failed' | 'unknown',
  ): Promise<void> {
    const key = safeOptionalText(reservationKey, 300);
    if (key === undefined) {
      throw new ExecutionConflictError('Tool-call reservation identity is invalid.');
    }
    await this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) throw new StaleAttemptError();
      const reservation = await trx
        .selectFrom('run_budget_reservations')
        .select(['id', 'workspace_id', 'run_id'])
        .where('reservation_key', '=', key)
        .where('status', '=', 'reserved')
        .executeTakeFirst();
      if (!reservation) return;
      const reservationStatus =
        status === 'succeeded' ? 'reconciled' : status === 'unknown' ? 'unknown' : 'released';
      await trx
        .updateTable('run_budget_reservations')
        .set({
          status: reservationStatus,
          actual_tokens: 0,
          actual_cost_micros: '0',
          usage_source: 'none',
          cost_source: 'none',
          updated_at: sql`clock_timestamp()`,
          finished_at: sql`clock_timestamp()`,
        })
        .where('id', '=', reservation.id)
        .execute();
      await this.appendEvent(trx, {
        workspaceId: reservation.workspace_id,
        runId: reservation.run_id,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'budget_reconciled',
        payload: {
          reservationKey: key,
          kind: 'tool',
          source: 'node_tool',
          status: reservationStatus,
        },
      });
    });
  }

  async reconcileOrphanedNodeToolReservations(limit = 20): Promise<number> {
    const bounded = Math.min(100, Math.max(1, Math.trunc(limit)));
    return this.database.db.transaction().execute(async (trx) => {
      const candidates = await sql<{
        id: string;
        workspace_id: string;
        run_id: string;
        task_id: string | null;
        attempt_id: string | null;
        reservation_key: string;
      }>`
        SELECT reservations.id,
               reservations.workspace_id,
               reservations.run_id,
               reservations.task_id,
               reservations.attempt_id,
               reservations.reservation_key
        FROM run_budget_reservations AS reservations
        WHERE reservations.source = 'node_tool'
          AND reservations.status = 'reserved'
          AND EXISTS (
            SELECT 1
            FROM task_attempts AS attempts
            WHERE attempts.id = reservations.attempt_id
              AND attempts.state <> 'running'
          )
        ORDER BY reservations.created_at ASC
        LIMIT ${bounded}
      `.execute(trx);
      const runIds = [...new Set(candidates.rows.map((row) => row.run_id))].sort();
      for (const runId of runIds) {
        await this.lockRunEventStream(trx, runId);
      }
      if (candidates.rows.length === 0) return 0;

      const result = await trx
        .updateTable('run_budget_reservations')
        .set({
          status: 'released',
          actual_tokens: 0,
          actual_cost_micros: '0',
          usage_source: 'none',
          cost_source: 'none',
          updated_at: sql`clock_timestamp()`,
          finished_at: sql`clock_timestamp()`,
        })
        .where(
          'id',
          'in',
          candidates.rows.map((row) => row.id),
        )
        .where('status', '=', 'reserved')
        .returning(['workspace_id', 'run_id', 'task_id', 'attempt_id', 'reservation_key'])
        .execute();
      for (const row of result) {
        await this.appendEvent(trx, {
          workspaceId: row.workspace_id,
          runId: row.run_id,
          taskId: row.task_id ?? undefined,
          attemptId: row.attempt_id ?? undefined,
          type: 'budget_reconciled',
          payload: {
            reservationKey: row.reservation_key,
            kind: 'tool',
            source: 'node_tool',
            status: 'released',
          },
        });
      }
      return result.length;
    });
  }

  async completeAgentToolCall(claim: ClaimedTask, entry: AgentToolCallComplete): Promise<void> {
    const resultSize = entry.result === undefined ? 0 : runtimeJsonObjectSize(entry.result);
    const errorSize = entry.error === undefined ? 0 : runtimeJsonObjectSize(entry.error);
    const stateSize = runtimeJsonObjectSize(entry.checkpoint.state);
    if (
      resultSize === undefined ||
      resultSize > MAX_AGENT_STATE_BYTES ||
      errorSize === undefined ||
      errorSize > MAX_AGENT_STATE_BYTES ||
      stateSize === undefined ||
      stateSize > MAX_AGENT_STATE_BYTES
    ) {
      throw new ExecutionConflictError('Agent tool-call evidence is invalid.');
    }
    const callKey = safeOptionalText(entry.callKey, 300);
    if (callKey === undefined) throw new ExecutionConflictError('Agent tool call is invalid.');

    await this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) throw new StaleAttemptError();
      const execution = await trx
        .selectFrom('agent_executions')
        .select(['id', 'status'])
        .where('workspace_id', '=', claim.workspaceId)
        .where('run_id', '=', claim.runId)
        .where('task_id', '=', claim.taskId)
        .forUpdate()
        .executeTakeFirst();
      if (!execution || execution.status !== 'running') {
        throw new ExecutionConflictError('Agent execution is not running.');
      }
      const updated = await trx
        .updateTable('agent_tool_calls')
        .set({
          status: entry.status,
          result: entry.result ?? null,
          error: entry.error ?? null,
          completed_by_attempt_id: claim.attemptId,
          finished_at: sql`clock_timestamp()`,
        })
        .where('call_key', '=', callKey)
        .where('agent_execution_id', '=', execution.id)
        .where('status', '=', 'dispatched')
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) {
        throw new ExecutionConflictError('Agent tool call is not dispatched.');
      }
      await this.finalizeToolBudget(trx, callKey, entry.status);
      await this.insertAgentCheckpoint(trx, claim, execution.id, entry.checkpoint);
      await trx
        .updateTable('agent_executions')
        .set({
          iteration: entry.checkpoint.iteration,
          model_calls: entry.checkpoint.modelCalls,
          tool_calls: entry.checkpoint.toolCalls,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', execution.id)
        .execute();
      const errorKind =
        entry.error !== undefined &&
        typeof entry.error === 'object' &&
        entry.error !== null &&
        typeof (entry.error as { kind?: unknown }).kind === 'string'
          ? (entry.error as { kind: string }).kind
          : undefined;
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'agent_tool_call_finished',
        payload: {
          callKey,
          status: entry.status,
          agentExecutionId: execution.id,
          iteration: entry.checkpoint.iteration,
          ...(errorKind !== undefined ? { errorKind } : {}),
        },
      });
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'agent_checkpoint',
        payload: {
          agentExecutionId: execution.id,
          sequence: entry.checkpoint.sequence,
          kind: entry.checkpoint.kind,
        },
      });
    });
  }

  async finishAgentExecution(claim: ClaimedTask, entry: AgentExecutionFinish): Promise<void> {
    if (entry.error !== undefined) {
      const errorSize = runtimeJsonObjectSize(entry.error);
      if (errorSize === undefined || errorSize > MAX_AGENT_STATE_BYTES) {
        throw new ExecutionConflictError('Agent execution error is invalid.');
      }
    }
    if (entry.checkpoint !== undefined) {
      const stateSize = runtimeJsonObjectSize(entry.checkpoint.state);
      if (stateSize === undefined || stateSize > MAX_AGENT_STATE_BYTES) {
        throw new ExecutionConflictError('Agent checkpoint state is invalid.');
      }
    }
    await this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, claim.runId);
      const attempt = await this.lockCurrentAttempt(trx, claim);
      if (!attempt) throw new StaleAttemptError();
      const execution = await trx
        .selectFrom('agent_executions')
        .select(['id', 'status'])
        .where('workspace_id', '=', claim.workspaceId)
        .where('run_id', '=', claim.runId)
        .where('task_id', '=', claim.taskId)
        .forUpdate()
        .executeTakeFirst();
      if (!execution) throw new ExecutionConflictError('Agent execution was not found.');
      if (execution.status !== 'running') return;

      if (entry.status !== 'succeeded') {
        await this.markAgentUnresolvedUnknown(
          trx,
          {
            workspaceId: claim.workspaceId,
            runId: claim.runId,
            taskId: claim.taskId,
            attemptId: claim.attemptId,
          },
          execution.id,
          entry.reason || 'AGENT_TERMINATED',
        );
      } else if (await this.hasUnresolvedAgentCalls(trx, execution.id)) {
        throw new ExecutionConflictError('Agent succeeded with unresolved calls.');
      }

      if (entry.checkpoint !== undefined) {
        await this.insertAgentCheckpoint(trx, claim, execution.id, entry.checkpoint);
      }
      await trx
        .updateTable('agent_executions')
        .set({
          status: entry.status,
          termination_reason: entry.reason,
          error: entry.error ?? null,
          ...(entry.checkpoint !== undefined
            ? {
                iteration: entry.checkpoint.iteration,
                model_calls: entry.checkpoint.modelCalls,
                tool_calls: entry.checkpoint.toolCalls,
              }
            : {}),
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', execution.id)
        .execute();
      await this.appendEvent(trx, {
        workspaceId: claim.workspaceId,
        runId: claim.runId,
        taskId: claim.taskId,
        attemptId: claim.attemptId,
        type: 'agent_finished',
        payload: {
          agentExecutionId: execution.id,
          status: entry.status,
          reason: entry.reason,
        },
      });
    });
  }

  async recoverExpiredAttempts(limit = 20, onError?: (error: unknown) => void): Promise<number> {
    let query = this.database.db
      .selectFrom('task_attempts')
      .select(['id', sql<string>`lease_expires_at::text`.as('lease_cursor')])
      .where('state', '=', 'running')
      .where(sql<boolean>`lease_expires_at <= clock_timestamp()`)
      .orderBy('lease_expires_at', 'asc')
      .orderBy('id', 'asc')
      .limit(limit);
    if (this.#recoveryCursor) {
      const cursor = this.#recoveryCursor;
      query = query.where(
        sql<boolean>`(lease_expires_at, id) > (${cursor.leaseExpiresAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }
    const candidates = await query.execute();
    const last = candidates.at(-1);
    this.#recoveryCursor =
      last !== undefined && candidates.length === limit
        ? { id: last.id, leaseExpiresAt: last.lease_cursor }
        : undefined;

    let recovered = 0;
    for (const candidate of candidates) {
      try {
        if (await this.recoverExpiredAttempt(candidate.id)) recovered += 1;
      } catch (error) {
        if (onError) onError(error);
        else throw error;
      }
    }
    return recovered;
  }

  async reconcileRuns(limit = 20, onError?: (error: unknown) => void): Promise<number> {
    const runs = await this.database.db
      .selectFrom('workflow_runs as runs')
      .select(['runs.id', 'runs.workspace_id'])
      .where('runs.status', 'in', ['running', 'cancel_requested'])
      .where(
        sql<boolean>`NOT EXISTS (
          SELECT 1 FROM tasks
          WHERE tasks.run_id = runs.id
            AND tasks.workspace_id = runs.workspace_id
            AND tasks.status IN ('pending', 'ready', 'running', 'retry_wait', 'waiting_approval')
        )`,
      )
      .orderBy('runs.created_at', 'asc')
      .limit(limit)
      .execute();

    let reconciled = 0;
    for (const run of runs) {
      try {
        if (await this.reconcileRun(run.workspace_id, run.id)) reconciled += 1;
      } catch (error) {
        if (onError) onError(error);
        else throw error;
      }
    }
    return reconciled;
  }

  private async hasDispatchedModelCall(
    trx: Transaction<Database>,
    attemptId: string,
  ): Promise<boolean> {
    const row = await trx
      .selectFrom('execution_model_calls')
      .select('id')
      .where('attempt_id', '=', attemptId)
      .where('status', '=', 'dispatched')
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  private async markDispatchedModelCallsUnknown(
    trx: Transaction<Database>,
    attemptId: string,
    code: string,
  ): Promise<number> {
    const calls = await trx
      .updateTable('execution_model_calls')
      .set({
        status: 'unknown',
        error: { code },
        finished_at: sql`clock_timestamp()`,
      })
      .where('attempt_id', '=', attemptId)
      .where('status', '=', 'dispatched')
      .returning(['call_key', 'run_id', 'task_id', 'workspace_id'])
      .execute();
    for (const call of calls) {
      await this.reconcileModelBudget(trx, call.call_key, 'unknown');
      await this.appendEvent(trx, {
        workspaceId: call.workspace_id,
        runId: call.run_id,
        taskId: call.task_id,
        attemptId,
        type: 'model_call_finished',
        payload: { callKey: call.call_key, status: 'unknown', errorKind: code },
      });
    }
    return calls.length;
  }

  private async insertAgentCheckpoint(
    trx: Transaction<Database>,
    claim: ClaimedTask,
    agentExecutionId: string,
    checkpoint: AgentCheckpointInput,
  ): Promise<void> {
    const stateSize = runtimeJsonObjectSize(checkpoint.state);
    if (stateSize === undefined || stateSize > MAX_AGENT_STATE_BYTES) {
      throw new ExecutionConflictError('Agent checkpoint state is invalid.');
    }
    await trx
      .insertInto('agent_checkpoints')
      .values({
        workspace_id: claim.workspaceId,
        run_id: claim.runId,
        task_id: claim.taskId,
        agent_execution_id: agentExecutionId,
        sequence: checkpoint.sequence,
        kind: checkpoint.kind,
        state: checkpoint.state,
      })
      .execute();
  }

  private async hasUnresolvedAgentCalls(
    trx: Transaction<Database>,
    agentExecutionId: string,
  ): Promise<boolean> {
    const model = await trx
      .selectFrom('execution_model_calls')
      .select('id')
      .where('agent_execution_id', '=', agentExecutionId)
      .where('status', '=', 'dispatched')
      .limit(1)
      .executeTakeFirst();
    if (model) return true;
    const tool = await trx
      .selectFrom('agent_tool_calls')
      .select('id')
      .where('agent_execution_id', '=', agentExecutionId)
      .where('status', '=', 'dispatched')
      .limit(1)
      .executeTakeFirst();
    return tool !== undefined;
  }

  private async releaseNodeToolReservationsForAttempt(
    trx: Transaction<Database>,
    attemptId: string,
  ): Promise<number> {
    const rows = await trx
      .updateTable('run_budget_reservations')
      .set({
        status: 'released',
        actual_tokens: 0,
        actual_cost_micros: '0',
        usage_source: 'none',
        cost_source: 'none',
        updated_at: sql`clock_timestamp()`,
        finished_at: sql`clock_timestamp()`,
      })
      .where('attempt_id', '=', attemptId)
      .where('source', '=', 'node_tool')
      .where('status', '=', 'reserved')
      .returning(['workspace_id', 'run_id', 'task_id', 'reservation_key'])
      .execute();
    for (const row of rows) {
      await this.appendEvent(trx, {
        workspaceId: row.workspace_id,
        runId: row.run_id,
        taskId: row.task_id ?? undefined,
        attemptId,
        type: 'budget_reconciled',
        payload: {
          reservationKey: row.reservation_key,
          kind: 'tool',
          source: 'node_tool',
          status: 'released',
        },
      });
    }
    return rows.length;
  }

  private async markAgentExecutionForTask(
    trx: Transaction<Database>,
    task: Pick<Selectable<TasksTable>, 'id' | 'workspace_id' | 'run_id'>,
    status: 'failed' | 'cancelled' | 'unknown_outcome',
    reason: string,
  ): Promise<void> {
    const execution = await trx
      .updateTable('agent_executions')
      .set({
        status,
        termination_reason: reason,
        updated_at: sql`clock_timestamp()`,
        finished_at: sql`clock_timestamp()`,
      })
      .where('task_id', '=', task.id)
      .where('workspace_id', '=', task.workspace_id)
      .where('run_id', '=', task.run_id)
      .where('status', '=', 'running')
      .returning('id')
      .executeTakeFirst();
    if (execution) {
      await this.markAgentUnresolvedUnknown(
        trx,
        { workspaceId: task.workspace_id, runId: task.run_id, taskId: task.id },
        execution.id,
        reason,
      );
    }
  }

  private async markAgentUnresolvedUnknown(
    trx: Transaction<Database>,
    context: { workspaceId: string; runId: string; taskId: string; attemptId?: string },
    agentExecutionId: string,
    code: string,
  ): Promise<void> {
    const modelCalls = await trx
      .updateTable('execution_model_calls')
      .set({
        status: 'unknown',
        error: { code },
        finished_at: sql`clock_timestamp()`,
      })
      .where('agent_execution_id', '=', agentExecutionId)
      .where('status', '=', 'dispatched')
      .returning(['call_key'])
      .execute();
    for (const call of modelCalls) {
      await this.reconcileModelBudget(trx, call.call_key, 'unknown');
      await this.appendEvent(trx, {
        workspaceId: context.workspaceId,
        runId: context.runId,
        taskId: context.taskId,
        ...(context.attemptId !== undefined ? { attemptId: context.attemptId } : {}),
        type: 'model_call_finished',
        payload: {
          callKey: call.call_key,
          status: 'unknown',
          errorKind: code,
          agentExecutionId,
        },
      });
    }

    const toolCalls = await trx
      .updateTable('agent_tool_calls')
      .set({
        status: 'unknown',
        error: { code },
        finished_at: sql`clock_timestamp()`,
      })
      .where('agent_execution_id', '=', agentExecutionId)
      .where('status', '=', 'dispatched')
      .returning(['call_key', 'tool_name', 'effect_safety', 'iteration'])
      .execute();
    for (const call of toolCalls) {
      await this.finalizeToolBudget(trx, call.call_key, 'unknown');
      await this.appendEvent(trx, {
        workspaceId: context.workspaceId,
        runId: context.runId,
        taskId: context.taskId,
        ...(context.attemptId !== undefined ? { attemptId: context.attemptId } : {}),
        type: 'agent_tool_call_finished',
        payload: {
          callKey: call.call_key,
          toolName: call.tool_name,
          effectSafety: call.effect_safety,
          status: 'unknown',
          errorKind: code,
          agentExecutionId,
          iteration: call.iteration,
        },
      });
    }
  }

  async getRunBudget(workspaceId: string, runId: string): Promise<RunBudgetSummary> {
    const row = await this.database.db
      .selectFrom('run_budgets as budgets')
      .innerJoin('workflow_runs as runs', 'runs.id', 'budgets.run_id')
      .select([
        'budgets.run_id',
        'budgets.token_limit',
        'budgets.cost_limit_micros',
        'budgets.model_call_limit',
        'budgets.tool_call_limit',
        'budgets.reserved_tokens',
        'budgets.reserved_cost_micros',
        'budgets.used_tokens',
        'budgets.used_cost_micros',
        'budgets.model_calls',
        'budgets.tool_calls',
        'budgets.created_at',
        'budgets.updated_at',
      ])
      .where('budgets.workspace_id', '=', workspaceId)
      .where('budgets.run_id', '=', runId)
      .where('runs.workspace_id', '=', workspaceId)
      .executeTakeFirst();
    if (!row) throw new ExecutionNotFoundError('Run budget not found.');
    return {
      runId: row.run_id,
      tokenLimit: row.token_limit,
      costLimitMicros: row.cost_limit_micros,
      modelCallLimit: row.model_call_limit,
      toolCallLimit: row.tool_call_limit,
      reservedTokens: row.reserved_tokens,
      reservedCostMicros: row.reserved_cost_micros,
      usedTokens: row.used_tokens,
      usedCostMicros: row.used_cost_micros,
      modelCalls: row.model_calls,
      toolCalls: row.tool_calls,
      createdAt: toIso(row.created_at) as string,
      updatedAt: toIso(row.updated_at) as string,
    };
  }

  async listBudgetReservations(
    workspaceId: string,
    runId: string,
    limit = 100,
  ): Promise<BudgetReservationSummary[]> {
    const run = await this.database.db
      .selectFrom('workflow_runs')
      .select('id')
      .where('workspace_id', '=', workspaceId)
      .where('id', '=', runId)
      .executeTakeFirst();
    if (!run) throw new ExecutionNotFoundError('Run not found.');
    const bounded = Math.min(200, Math.max(1, Math.trunc(limit)));
    const rows = await this.database.db
      .selectFrom('run_budget_reservations')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(bounded)
      .execute();
    return rows.map((row) => ({
      id: row.id,
      reservationKey: row.reservation_key,
      kind: row.kind,
      source: row.source,
      taskId: row.task_id,
      attemptId: row.attempt_id,
      status: row.status,
      pricingId: row.pricing_id,
      estimatedTokens: row.estimated_tokens,
      estimatedCostMicros: row.estimated_cost_micros,
      reservedTokens: row.reserved_tokens,
      reservedCostMicros: row.reserved_cost_micros,
      actualTokens: row.actual_tokens,
      actualCostMicros: row.actual_cost_micros,
      usageSource: row.usage_source,
      costSource: row.cost_source,
      createdAt: toIso(row.created_at) as string,
      finishedAt: toIso(row.finished_at),
    }));
  }

  private async lockBudget(
    trx: Transaction<Database>,
    claim: ClaimedTask,
  ): Promise<Selectable<RunBudgetsTable>> {
    let budget = await trx
      .selectFrom('run_budgets')
      .selectAll()
      .where('workspace_id', '=', claim.workspaceId)
      .where('run_id', '=', claim.runId)
      .forUpdate()
      .executeTakeFirst();
    if (!budget) {
      await trx
        .insertInto('run_budgets')
        .values({ workspace_id: claim.workspaceId, run_id: claim.runId })
        .onConflict((oc) => oc.column('run_id').doNothing())
        .execute();
      budget = await trx
        .selectFrom('run_budgets')
        .selectAll()
        .where('workspace_id', '=', claim.workspaceId)
        .where('run_id', '=', claim.runId)
        .forUpdate()
        .executeTakeFirst();
    }
    if (!budget) throw new ExecutionConflictError('Run budget could not be established.');
    return budget;
  }

  private async activePricing(
    trx: Transaction<Database>,
    provider: string,
    model: string,
  ): Promise<
    | {
        id: string;
        version: number;
        input_micros_per_million_tokens: string;
        output_micros_per_million_tokens: string;
      }
    | undefined
  > {
    return trx
      .selectFrom('model_pricing')
      .select([
        'id',
        'version',
        'input_micros_per_million_tokens',
        'output_micros_per_million_tokens',
      ])
      .where('provider', '=', provider)
      .where('model', '=', model)
      .where('active', '=', true)
      .executeTakeFirst();
  }

  private async reconcileModelBudget(
    trx: Transaction<Database>,
    callKey: string,
    status: 'succeeded' | 'failed' | 'unknown',
    usage?: ReturnType<typeof normalizeUsage>,
  ): Promise<void> {
    const reservation = await trx
      .selectFrom('run_budget_reservations')
      .selectAll()
      .where('reservation_key', '=', callKey)
      .where('status', '=', 'reserved')
      .forUpdate()
      .executeTakeFirst();
    if (!reservation) return;
    const budget = await trx
      .selectFrom('run_budgets')
      .selectAll()
      .where('run_id', '=', reservation.run_id)
      .forUpdate()
      .executeTakeFirst();
    if (!budget) throw new ExecutionConflictError('Run budget could not be reconciled.');

    let actualTokens = 0;
    let actualCost = 0n;
    let usageSource: 'provider' | 'estimate' | 'none' = 'none';
    let costSource: 'pricing_estimate' | 'unknown' | 'none' = 'none';
    let reservationStatus: 'reconciled' | 'released' | 'unknown' = 'released';
    if (status === 'succeeded') {
      reservationStatus = 'reconciled';
      if (usage?.reported === true) {
        actualTokens = Math.max(
          0,
          Math.trunc(usage.totalTokens || usage.inputTokens + usage.outputTokens),
        );
        usageSource = 'provider';
      } else {
        actualTokens = reservation.reserved_tokens;
        usageSource = 'estimate';
      }
      if (reservation.pricing_id !== null) {
        const pricing = await trx
          .selectFrom('model_pricing')
          .select(['input_micros_per_million_tokens', 'output_micros_per_million_tokens'])
          .where('id', '=', reservation.pricing_id)
          .executeTakeFirst();
        if (pricing) {
          actualCost =
            usage?.reported === true && usage.breakdownReported
              ? estimateCostMicros(
                  usage.inputTokens,
                  usage.outputTokens,
                  pricing.input_micros_per_million_tokens,
                  pricing.output_micros_per_million_tokens,
                )
              : BigInt(reservation.reserved_cost_micros);
          costSource = 'pricing_estimate';
        }
      }
    } else if (status === 'unknown') {
      reservationStatus = 'unknown';
      actualTokens = reservation.reserved_tokens;
      actualCost = BigInt(reservation.reserved_cost_micros);
      usageSource = 'estimate';
      costSource = actualCost > 0n ? 'pricing_estimate' : 'unknown';
    }

    const nextUsedTokens = budget.used_tokens + actualTokens;
    const nextUsedCost = BigInt(budget.used_cost_micros) + actualCost;
    const accountingSaturated =
      usage?.saturated === true ||
      nextUsedTokens > MAX_POSTGRES_INTEGER ||
      nextUsedCost > MAX_POSTGRES_BIGINT;
    if (actualCost > MAX_POSTGRES_BIGINT) actualCost = MAX_POSTGRES_BIGINT;

    await trx
      .updateTable('run_budget_reservations')
      .set({
        status: reservationStatus,
        actual_tokens: actualTokens,
        actual_cost_micros: actualCost.toString(),
        usage_source: usageSource,
        cost_source: costSource,
        updated_at: sql`clock_timestamp()`,
        finished_at: sql`clock_timestamp()`,
      })
      .where('id', '=', reservation.id)
      .execute();
    await trx
      .updateTable('run_budgets')
      .set({
        reserved_tokens: sql`reserved_tokens - ${reservation.reserved_tokens}`,
        reserved_cost_micros: sql`reserved_cost_micros - ${reservation.reserved_cost_micros}::bigint`,
        used_tokens: Math.min(nextUsedTokens, MAX_POSTGRES_INTEGER),
        used_cost_micros: (nextUsedCost > MAX_POSTGRES_BIGINT
          ? MAX_POSTGRES_BIGINT
          : nextUsedCost
        ).toString(),
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', budget.id)
      .execute();
    await this.appendEvent(trx, {
      workspaceId: reservation.workspace_id,
      runId: reservation.run_id,
      type: 'budget_reconciled',
      payload: {
        reservationKey: reservation.reservation_key,
        kind: 'model',
        status: reservationStatus,
        actualTokens,
        actualCostMicros: actualCost.toString(),
        usageSource,
        costSource,
        ...(accountingSaturated ? { accountingSaturated: true } : {}),
      },
    });
  }

  private async finalizeToolBudget(
    trx: Transaction<Database>,
    callKey: string,
    status: 'succeeded' | 'failed' | 'unknown',
  ): Promise<void> {
    const reservation = await trx
      .selectFrom('run_budget_reservations')
      .select(['id', 'workspace_id', 'run_id'])
      .where('reservation_key', '=', callKey)
      .where('status', '=', 'reserved')
      .executeTakeFirst();
    if (!reservation) return;
    const reservationStatus =
      status === 'succeeded' ? 'reconciled' : status === 'unknown' ? 'unknown' : 'released';
    await trx
      .updateTable('run_budget_reservations')
      .set({
        status: reservationStatus,
        actual_tokens: 0,
        actual_cost_micros: '0',
        usage_source: 'none',
        cost_source: 'none',
        updated_at: sql`clock_timestamp()`,
        finished_at: sql`clock_timestamp()`,
      })
      .where('id', '=', reservation.id)
      .execute();
    await this.appendEvent(trx, {
      workspaceId: reservation.workspace_id,
      runId: reservation.run_id,
      type: 'budget_reconciled',
      payload: { reservationKey: callKey, kind: 'tool', status: reservationStatus },
    });
  }

  private async recoverExpiredAttempt(attemptId: string): Promise<boolean> {
    return this.observeTransaction(async (trx) => {
      const candidate = await trx
        .selectFrom('task_attempts')
        .select(['workspace_id', 'run_id', 'task_id'])
        .where('id', '=', attemptId)
        .executeTakeFirst();
      if (!candidate) return false;

      await this.lockRunEventStream(trx, candidate.run_id);
      const run = await this.lockRun(trx, candidate.workspace_id, candidate.run_id, true);
      if (!run) return false;

      const attempt = await trx
        .selectFrom('task_attempts')
        .selectAll()
        .where('id', '=', attemptId)
        .where('workspace_id', '=', candidate.workspace_id)
        .where('run_id', '=', candidate.run_id)
        .where('task_id', '=', candidate.task_id)
        .where('state', '=', 'running')
        .where(sql<boolean>`lease_expires_at <= clock_timestamp()`)
        .forUpdate()
        .executeTakeFirst();
      if (!attempt) return false;

      const task = await this.lockTask(
        trx,
        candidate.workspace_id,
        candidate.run_id,
        candidate.task_id,
      );
      if (!task || task.current_attempt_id !== attempt.id) return false;

      const expiredError = {
        code: 'LEASE_EXPIRED',
        retryable: true,
        message: 'Task attempt lease expired before completion.',
      };
      await trx
        .updateTable('task_attempts')
        .set({ state: 'expired', finished_at: sql`clock_timestamp()`, error: expiredError })
        .where('id', '=', attemptId)
        .execute();
      await this.appendEvent(trx, {
        workspaceId: candidate.workspace_id,
        runId: candidate.run_id,
        taskId: candidate.task_id,
        attemptId,
        type: 'attempt_expired',
        payload: { nodeId: task.node_id, attemptNumber: attempt.attempt_number },
      });
      // The attempt can no longer complete; release its standalone tool-call
      // reservation before a retry reserves a new unit.
      await this.releaseNodeToolReservationsForAttempt(trx, attemptId);
      const unresolvedModelCalls = await this.markDispatchedModelCallsUnknown(
        trx,
        attemptId,
        'ATTEMPT_LEASE_EXPIRED',
      );

      if (task.status !== 'running') {
        return true;
      }

      if (
        !TERMINAL_RUN_STATUSES.has(run.status) &&
        (unresolvedModelCalls > 0 || hasAmbiguousEffect(attempt))
      ) {
        const attention = {
          code: 'LEASE_EXPIRED_UNKNOWN_OUTCOME',
          retryable: false,
          message: 'Lease expired after a potentially unsafe external effect began.',
        };
        await this.markTaskUnknown(trx, task, attemptId, attention);
        await this.markAgentExecutionForTask(trx, task, 'unknown_outcome', attention.code);
        await this.finishRunAfterError(trx, task, attention, true);
        return true;
      }

      if (run.cancel_requested_at !== null || TERMINAL_RUN_STATUSES.has(run.status)) {
        await trx
          .updateTable('tasks')
          .set({
            status: 'cancelled',
            current_attempt_id: null,
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', String(task.id))
          .execute();
        await this.appendEvent(trx, {
          workspaceId: candidate.workspace_id,
          runId: candidate.run_id,
          taskId: candidate.task_id,
          type: 'task_cancelled',
          payload: { nodeId: task.node_id, reason: 'lease_expired' },
        });
        await this.markAgentExecutionForTask(trx, task, 'cancelled', 'LEASE_EXPIRED');
        if (run.status === 'cancel_requested') {
          await this.finalizeRun(trx, candidate.workspace_id, candidate.run_id, true);
        }
        return true;
      }

      if (task.attempt_count < task.max_attempts + task.operator_attempt_allowance) {
        const delayMs = computeRetryDelayMs({
          backoffSeconds: task.backoff_seconds,
          attemptNumber: task.attempt_count,
        });
        await trx
          .updateTable('tasks')
          .set({
            status: 'retry_wait',
            current_attempt_id: null,
            error: expiredError,
            next_attempt_at: sql`clock_timestamp() + (${delayMs} * interval '1 millisecond')`,
            updated_at: sql`clock_timestamp()`,
          })
          .where('id', '=', String(task.id))
          .execute();
        await this.appendEvent(trx, {
          workspaceId: candidate.workspace_id,
          runId: candidate.run_id,
          taskId: candidate.task_id,
          type: 'task_retry_scheduled',
          payload: { attemptNumber: task.attempt_count, delayMs, reason: 'lease_expired' },
        });
        return true;
      }

      const exhausted = {
        code: 'LEASE_EXPIRED',
        retryable: true,
        exhausted: true,
        message: 'Task attempt lease expired and retry budget was exhausted.',
      };
      await trx
        .updateTable('tasks')
        .set({
          status: 'failed',
          current_attempt_id: null,
          error: exhausted,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', String(task.id))
        .execute();
      await this.appendEvent(trx, {
        workspaceId: candidate.workspace_id,
        runId: candidate.run_id,
        taskId: candidate.task_id,
        type: 'task_failed',
        payload: { nodeId: task.node_id, code: 'LEASE_EXPIRED', exhausted: true },
      });
      await this.markAgentExecutionForTask(trx, task, 'failed', exhausted.code);
      await this.finishRunAfterError(trx, task, exhausted, false);
      return true;
    });
  }

  private async reconcileRun(workspaceId: string, runId: string): Promise<boolean> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, runId);
      const locked = await trx
        .selectFrom('workflow_runs')
        .selectAll()
        .where('workspace_id', '=', workspaceId)
        .where('id', '=', runId)
        .forUpdate()
        .executeTakeFirst();
      if (!locked || TERMINAL_RUN_STATUSES.has(locked.status)) return false;

      const active = await trx
        .selectFrom('tasks')
        .select(sql<string>`count(*)`.as('count'))
        .where('workspace_id', '=', workspaceId)
        .where('run_id', '=', runId)
        .where('status', 'in', ['pending', 'ready', 'running', 'retry_wait', 'waiting_approval'])
        .executeTakeFirstOrThrow();
      if (Number(active.count) > 0) return false;

      return this.finalizeRun(trx, workspaceId, runId, locked.cancel_requested_at !== null);
    });
  }

  private async findRunByIdempotencyKey(
    trx: Transaction<Database>,
    workspaceId: string,
    idempotencyKey: string,
  ): Promise<{ run: RunSummary; request_hash: string } | undefined> {
    const row = await trx
      .selectFrom('run_idempotency_keys as keys')
      .innerJoin('workflow_runs as runs', 'runs.id', 'keys.run_id')
      .innerJoin('workflow_versions as versions', 'versions.id', 'runs.workflow_version_id')
      .select([...RUN_JOIN_SELECT, 'keys.request_hash'])
      .where('keys.workspace_id', '=', workspaceId)
      .where('keys.idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
    if (!row) return undefined;
    return {
      run: toRunSummary(row as RunJoinedRow),
      request_hash: row.request_hash,
    };
  }

  private async findWorkflowVersion(
    trx: Transaction<Database>,
    options: CreateRunOptions,
  ): Promise<{ id: string; version: number; definition: unknown } | undefined> {
    let query = trx
      .selectFrom('workflow_versions as versions')
      .innerJoin('workflows as workflows', 'workflows.id', 'versions.workflow_id')
      .select(['versions.id', 'versions.version', 'versions.definition'])
      .where('workflows.workspace_id', '=', options.workspaceId)
      .where('workflows.id', '=', options.workflowId);

    if (options.workflowVersionId !== undefined) {
      query = query.where('versions.id', '=', options.workflowVersionId);
    } else if (options.workflowVersion !== undefined) {
      query = query.where('versions.version', '=', options.workflowVersion);
    } else {
      query = query.orderBy('versions.version', 'desc').limit(1);
    }

    return query.executeTakeFirst();
  }

  private async materializeRun(
    trx: Transaction<Database>,
    runId: string,
    workspaceId: string,
    definition: NormalizedWorkflowDefinition,
    graph: { topologicalOrder: string[]; roots: string[] },
  ): Promise<void> {
    const nodesById = new Map(definition.nodes.map((node) => [node.id, node]));
    const inserted = await trx
      .insertInto('tasks')
      .values(
        graph.topologicalOrder.map((nodeId) => {
          const node = nodesById.get(nodeId);
          if (!node) throw new ExecutionConflictError('Workflow node is missing.');
          return {
            workspace_id: workspaceId,
            run_id: runId,
            node_id: node.id,
            node_type: node.type,
            status: 'pending',
            attempt_count: 0,
            max_attempts: node.retry?.maxAttempts ?? 1,
            backoff_seconds: node.retry?.backoffSeconds ?? 0,
          };
        }),
      )
      .returning(['id', 'node_id'])
      .execute();

    const taskIdByNode = new Map(inserted.map((row) => [row.node_id, row.id]));
    const dependencies = graph.topologicalOrder.flatMap((nodeId) => {
      const node = nodesById.get(nodeId);
      if (!node) return [];
      return node.dependencies.map((dependency) => ({
        task_id: taskIdByNode.get(nodeId) as string,
        depends_on_task_id: taskIdByNode.get(dependency) as string,
        run_id: runId,
        workspace_id: workspaceId,
      }));
    });
    if (dependencies.length > 0) {
      await trx.insertInto('task_dependencies').values(dependencies).execute();
    }

    await trx
      .updateTable('tasks')
      .set({
        status: 'ready',
        next_attempt_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('node_id', 'in', graph.roots)
      .execute();

    await this.appendEvent(trx, {
      workspaceId,
      runId,
      type: 'run_started',
      payload: { nodeCount: definition.nodes.length },
    });
    for (const nodeId of graph.roots) {
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        taskId: taskIdByNode.get(nodeId),
        type: 'task_ready',
        payload: { nodeId },
      });
    }
  }

  private async tryClaimTask(
    taskId: string,
    workspaceId: string,
    runId: string,
    workerId: string,
    leaseMs: number,
  ): Promise<ClaimedTask | undefined> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, runId);
      const runLock = await trx
        .selectFrom('workflow_runs')
        .select('id')
        .where('workspace_id', '=', workspaceId)
        .where('id', '=', runId)
        .where('status', '=', 'running')
        .forShare()
        .skipLocked()
        .executeTakeFirst();
      if (!runLock) return undefined;

      const task = await trx
        .selectFrom('tasks')
        .selectAll()
        .where('id', '=', taskId)
        .where('workspace_id', '=', workspaceId)
        .where('run_id', '=', runId)
        .where('status', 'in', ['ready', 'retry_wait'])
        .where(sql<boolean>`attempt_count < max_attempts + operator_attempt_allowance`)
        .where(sql<boolean>`next_attempt_at <= clock_timestamp()`)
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (!task) return undefined;

      const run = await trx
        .selectFrom('workflow_runs as runs')
        .innerJoin('workflow_versions as versions', 'versions.id', 'runs.workflow_version_id')
        .select(['runs.input', 'versions.definition'])
        .where('runs.id', '=', runId)
        .where('runs.workspace_id', '=', workspaceId)
        .executeTakeFirstOrThrow();

      const validated = validateWorkflowDefinition(run.definition);
      if (!validated.valid)
        throw new ExecutionConflictError('Stored workflow definition is invalid.');
      const node = validated.definition.nodes.find((entry) => entry.id === task.node_id);
      if (!node) throw new ExecutionConflictError('Workflow node is missing.');

      // Validation already proved each node reference names an ancestor.
      // Fetch only referenced node outputs, including indirect ancestors.
      const referencedNodeIds = new Set<string>();
      for (const reference of Object.values(node.inputs)) {
        const [kind, nodeId] = reference.split('.');
        if (kind === '$nodes' && nodeId !== undefined) referencedNodeIds.add(nodeId);
      }
      const upstreamRows =
        referencedNodeIds.size === 0
          ? []
          : await trx
              .selectFrom('tasks')
              .select(['node_id', 'outputs'])
              .where('workspace_id', '=', workspaceId)
              .where('run_id', '=', runId)
              .where('node_id', 'in', [...referencedNodeIds])
              .where('status', '=', 'succeeded')
              .execute();
      const upstreamOutputs = new Map<string, Record<string, JsonValue>>();
      for (const row of upstreamRows) {
        upstreamOutputs.set(row.node_id, (row.outputs ?? {}) as Record<string, JsonValue>);
      }

      const taskIdValue = String(task.id);
      const attemptNumber = task.attempt_count + 1;
      const attempt = await trx
        .insertInto('task_attempts')
        .values({
          workspace_id: workspaceId,
          run_id: runId,
          task_id: taskIdValue,
          attempt_number: attemptNumber,
          worker_id: workerId,
          state: 'running',
          lease_expires_at: sql`clock_timestamp() + (${leaseMs} * interval '1 millisecond')`,
        })
        .returning(['id', 'fence_token', 'lease_expires_at'])
        .executeTakeFirstOrThrow();

      await trx
        .updateTable('tasks')
        .set({
          status: 'running',
          attempt_count: attemptNumber,
          current_attempt_id: attempt.id,
          next_attempt_at: null,
          started_at: sql`coalesce(started_at, clock_timestamp())`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', taskIdValue)
        .execute();

      const attemptIdValue = String(attempt.id);
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        taskId: taskIdValue,
        attemptId: attemptIdValue,
        type: 'task_claimed',
        payload: { nodeId: task.node_id, attemptNumber, workerId },
      });

      return {
        workspaceId,
        runId,
        taskId: taskIdValue,
        attemptId: attemptIdValue,
        fenceToken: String(attempt.fence_token),
        attemptNumber,
        workerId,
        leaseExpiresAt: new Date(attempt.lease_expires_at).toISOString(),
        leaseMs,
        node,
        runInput: run.input as Record<string, JsonValue>,
        upstreamOutputs,
      };
    });
  }

  private async lockRun(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
    skipLocked = false,
  ): Promise<Selectable<WorkflowRunsTable> | undefined> {
    const query = trx
      .selectFrom('workflow_runs')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('id', '=', runId)
      .forUpdate();
    return (skipLocked ? query.skipLocked() : query).executeTakeFirst();
  }

  private async assertRunExists(workspaceId: string, runId: string): Promise<void> {
    const run = await this.database.db
      .selectFrom('workflow_runs')
      .select('id')
      .where('workspace_id', '=', workspaceId)
      .where('id', '=', runId)
      .executeTakeFirst();
    if (!run) throw new ExecutionNotFoundError('Workflow run not found.');
  }

  private async lockCurrentAttempt(
    trx: Transaction<Database>,
    claim: ClaimedTask,
  ): Promise<Selectable<TaskAttemptsTable> | undefined> {
    return trx
      .selectFrom('task_attempts')
      .selectAll()
      .where('id', '=', claim.attemptId)
      .where('fence_token', '=', claim.fenceToken)
      .where('worker_id', '=', claim.workerId)
      .where('workspace_id', '=', claim.workspaceId)
      .where('run_id', '=', claim.runId)
      .where('task_id', '=', claim.taskId)
      .where('state', '=', 'running')
      .where(sql<boolean>`lease_expires_at > clock_timestamp()`)
      .where(
        sql<boolean>`EXISTS (
        SELECT 1 FROM tasks
        WHERE tasks.id = task_attempts.task_id
          AND tasks.current_attempt_id = task_attempts.id
          AND tasks.status = 'running'
      )`,
      )
      .forUpdate()
      .executeTakeFirst();
  }

  private async lockTask(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
    taskId: string,
  ): Promise<Selectable<TasksTable> | undefined> {
    return trx
      .selectFrom('tasks')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('id', '=', taskId)
      .forUpdate()
      .executeTakeFirst();
  }

  /**
   * An operator-attested success can only revive the cancelled subgraph whose
   * remaining dependencies are satisfied by succeeded or re-armed tasks. Tasks
   * with an independent failed/cancelled dependency stay cancelled.
   */
  private async rearmCancelledDescendants(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
    rootTaskIds: string[],
  ): Promise<void> {
    const tasks = await trx
      .selectFrom('tasks')
      .select(['id', 'node_id', 'status'])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .forUpdate()
      .execute();
    const statusById = new Map(tasks.map((task) => [String(task.id), task.status]));
    const roots = new Set(rootTaskIds);
    if (roots.size === 0 || [...roots].some((taskId) => !statusById.has(taskId))) return;

    const edges = await trx
      .selectFrom('task_dependencies')
      .select(['task_id', 'depends_on_task_id'])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .execute();
    const dependents = new Map<string, string[]>();
    const dependencies = new Map<string, string[]>();
    for (const edge of edges) {
      const taskId = String(edge.task_id);
      const dependsOn = String(edge.depends_on_task_id);
      dependents.set(dependsOn, [...(dependents.get(dependsOn) ?? []), taskId]);
      dependencies.set(taskId, [...(dependencies.get(taskId) ?? []), dependsOn]);
    }

    const reachable = new Set<string>();
    const queue = [...roots];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const dependent of dependents.get(current) ?? []) {
        if (!reachable.has(dependent) && !roots.has(dependent)) {
          reachable.add(dependent);
          queue.push(dependent);
        }
      }
    }

    const revived = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const taskId of reachable) {
        if (statusById.get(taskId) !== 'cancelled' || revived.has(taskId)) continue;
        const satisfied = (dependencies.get(taskId) ?? []).every(
          (dependency) =>
            statusById.get(dependency) === 'succeeded' ||
            revived.has(dependency) ||
            roots.has(dependency),
        );
        if (satisfied) {
          revived.add(taskId);
          changed = true;
        }
      }
    }
    if (revived.size === 0) return;

    await trx
      .updateTable('tasks')
      .set({
        status: 'pending',
        outputs: null,
        error: null,
        current_attempt_id: null,
        next_attempt_at: sql`clock_timestamp()`,
        operator_attempt_allowance: sql`operator_attempt_allowance + 1`,
        finished_at: null,
        updated_at: sql`clock_timestamp()`,
      })
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('id', 'in', [...revived])
      .execute();
    for (const task of tasks) {
      const taskId = String(task.id);
      if (!revived.has(taskId)) continue;
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        taskId,
        type: 'task_rearmed',
        payload: { nodeId: task.node_id, operatorResume: true },
      });
    }
  }

  private async scheduleDependents(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
    taskId: string,
    resumeCancelledDependents = false,
  ): Promise<void> {
    if (resumeCancelledDependents) {
      await this.rearmCancelledDescendants(trx, workspaceId, runId, [taskId]);
    }
    const dependents = await trx
      .selectFrom('task_dependencies')
      .select('task_id')
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('depends_on_task_id', '=', taskId)
      .orderBy('task_id', 'asc')
      .execute();

    for (const dependent of dependents) {
      const task = await this.lockTask(trx, workspaceId, runId, dependent.task_id);
      if (
        !task ||
        (task.status !== 'pending' && !(resumeCancelledDependents && task.status === 'cancelled'))
      ) {
        continue;
      }

      const unsatisfied = await trx
        .selectFrom('task_dependencies as dependencies')
        .innerJoin('tasks as tasks', 'tasks.id', 'dependencies.depends_on_task_id')
        .select(sql<string>`count(*)`.as('count'))
        .where('dependencies.workspace_id', '=', workspaceId)
        .where('dependencies.run_id', '=', runId)
        .where('dependencies.task_id', '=', String(task.id))
        .where('tasks.status', '!=', 'succeeded')
        .executeTakeFirstOrThrow();

      if (Number(unsatisfied.count) > 0) continue;

      await trx
        .updateTable('tasks')
        .set({
          status: 'ready',
          next_attempt_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', String(task.id))
        .execute();
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        taskId: String(task.id),
        type: 'task_ready',
        payload: { nodeId: task.node_id },
      });
    }
  }

  private async finalizeRun(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
    cancelRequested: boolean,
  ): Promise<boolean> {
    const counts = await trx
      .selectFrom('tasks')
      .select(['status', sql<string>`count(*)`.as('count')])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .groupBy('status')
      .execute();

    const byStatus = new Map(counts.map((row) => [row.status, Number(row.count)]));
    const active =
      (byStatus.get('pending') ?? 0) +
      (byStatus.get('ready') ?? 0) +
      (byStatus.get('running') ?? 0) +
      (byStatus.get('retry_wait') ?? 0) +
      (byStatus.get('waiting_approval') ?? 0);

    if (active > 0) return false;

    if (cancelRequested) {
      await trx
        .updateTable('workflow_runs')
        .set({
          status: 'cancelled',
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', runId)
        .execute();
      await this.appendEvent(trx, { workspaceId, runId, type: 'run_cancelled', payload: {} });
      return true;
    }

    const succeeded = byStatus.get('succeeded') ?? 0;
    const unknown = byStatus.get('unknown_outcome') ?? 0;
    const failed = byStatus.get('failed') ?? 0;
    const total = [...byStatus.values()].reduce((sum, count) => sum + count, 0);

    if (unknown > 0) {
      await trx
        .updateTable('workflow_runs')
        .set({
          status: 'needs_attention',
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', runId)
        .execute();
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        type: 'run_needs_attention',
        payload: { unknownTasks: unknown },
      });
      return true;
    }

    if (failed > 0) {
      await trx
        .updateTable('workflow_runs')
        .set({
          status: 'failed',
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', runId)
        .execute();
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        type: 'run_failed',
        payload: { failedTasks: failed },
      });
      return true;
    }

    if (succeeded === total) {
      const output = await this.buildRunOutput(trx, workspaceId, runId);
      await trx
        .updateTable('workflow_runs')
        .set({
          status: 'succeeded',
          output,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', runId)
        .execute();
      await this.appendEvent(trx, { workspaceId, runId, type: 'run_succeeded', payload: {} });
      return true;
    }

    // No active tasks remain, but the run is not successful, failed, unknown,
    // or explicitly cancelled. This is only reachable through inconsistent
    // state; do not leave it running forever. A conservative attention state
    // preserves the tasks and requires an operator.
    if (total > 0) {
      await trx
        .updateTable('workflow_runs')
        .set({
          status: 'needs_attention',
          error: {
            code: 'RUN_STATE_INCONSISTENT',
            message:
              'Run had no active tasks but did not reach a terminal success or failure state.',
          },
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', runId)
        .execute();
      await this.appendEvent(trx, {
        workspaceId,
        runId,
        type: 'run_needs_attention',
        payload: { code: 'RUN_STATE_INCONSISTENT' },
      });
      return true;
    }
    return false;
  }

  private async buildRunOutput(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
  ): Promise<unknown> {
    const rows = await trx
      .selectFrom('tasks')
      .select(['node_id', 'outputs'])
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('status', '=', 'succeeded')
      .orderBy('node_id', 'asc')
      .execute();
    return {
      nodes: Object.fromEntries(rows.map((row) => [row.node_id, row.outputs ?? {}])),
    };
  }

  private async finishUnknownAttempt(
    trx: Transaction<Database>,
    task: Selectable<TasksTable>,
    attempt: Selectable<TaskAttemptsTable>,
    failure: TaskFailure & { unknownOutcome?: boolean },
  ): Promise<CompleteTaskResult> {
    await this.markDispatchedModelCallsUnknown(trx, String(attempt.id), failure.code);
    const error = {
      code: failure.code,
      retryable: false,
      message: failure.message,
      ...(failure.unknownOutcome ? { unknownOutcome: true } : {}),
    };
    const completed = await trx
      .updateTable('task_attempts')
      .set({ state: 'unknown_outcome', finished_at: sql`clock_timestamp()`, error })
      .where('id', '=', attempt.id)
      .where(sql<boolean>`lease_expires_at > clock_timestamp()`)
      .executeTakeFirst();
    if (completed.numUpdatedRows === 0n) return { accepted: false, reason: 'stale_attempt' };

    await this.markTaskUnknown(trx, task, attempt.id, error);
    await this.markAgentExecutionForTask(trx, task, 'unknown_outcome', error.code);
    await this.finishRunAfterError(trx, task, error, true);
    return { accepted: true };
  }

  private async markTaskUnknown(
    trx: Transaction<Database>,
    task: Pick<Selectable<TasksTable>, 'id' | 'workspace_id' | 'run_id' | 'node_id'>,
    attemptId: string,
    error: TaskFailure,
  ): Promise<void> {
    await trx
      .updateTable('tasks')
      .set({
        status: 'unknown_outcome',
        error,
        current_attempt_id: null,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', task.id)
      .execute();
    await this.appendEvent(trx, {
      workspaceId: task.workspace_id,
      runId: task.run_id,
      taskId: task.id,
      attemptId,
      type: 'task_unknown_outcome',
      payload: { nodeId: task.node_id, code: error.code },
    });
  }

  private async finishRunAfterError(
    trx: Transaction<Database>,
    task: Selectable<TasksTable>,
    failure: Pick<TaskFailure, 'code' | 'message'>,
    unknown: boolean,
  ): Promise<void> {
    const siblingError = {
      code: 'INTERRUPTED_EFFECT_UNKNOWN_OUTCOME',
      retryable: false,
      message: 'The run ended while a potentially unsafe external effect was in progress.',
    };
    const tasks = await trx
      .selectFrom('tasks')
      .selectAll()
      .where('workspace_id', '=', task.workspace_id)
      .where('run_id', '=', task.run_id)
      .where('id', '!=', task.id)
      .where('status', 'in', ['pending', 'ready', 'running', 'retry_wait', 'waiting_approval'])
      .orderBy('id', 'asc')
      .forUpdate()
      .execute();

    let runUnknown = unknown;
    let runFailure = { code: failure.code, message: failure.message, taskId: task.id };
    for (const sibling of tasks) {
      if (sibling.current_attempt_id !== null) {
        // The exclusive run lock prevents claims, effect authorization, or other
        // finalizations. Heartbeats only hold the attempt lock.
        const attempt = await trx
          .selectFrom('task_attempts')
          .selectAll()
          .where('id', '=', sibling.current_attempt_id)
          .where('state', '=', 'running')
          .forUpdate()
          .executeTakeFirst();
        const unresolvedModelCalls = attempt
          ? await this.markDispatchedModelCallsUnknown(
              trx,
              String(attempt.id),
              'INTERRUPTED_EFFECT_UNKNOWN_OUTCOME',
            )
          : 0;
        if (
          attempt &&
          (unresolvedModelCalls > 0 ||
            (hasAmbiguousEffect(attempt) &&
              !(sibling.node_type === 'llm' && (await this.hasSettledModelEffect(trx, attempt)))))
        ) {
          await trx
            .updateTable('task_attempts')
            .set({
              state: 'unknown_outcome',
              finished_at: sql`clock_timestamp()`,
              error: siblingError,
            })
            .where('id', '=', attempt.id)
            .execute();
          await this.markTaskUnknown(trx, sibling, attempt.id, siblingError);
          await this.markAgentExecutionForTask(trx, sibling, 'unknown_outcome', siblingError.code);
          if (!runUnknown) {
            runUnknown = true;
            runFailure = {
              code: siblingError.code,
              message: siblingError.message,
              taskId: sibling.id,
            };
          }
          continue;
        }
        if (attempt) {
          await trx
            .updateTable('task_attempts')
            .set({
              state: 'cancelled',
              finished_at: sql`clock_timestamp()`,
              error: { code: 'TASK_CANCELLED', message: 'Task was cancelled with its run.' },
            })
            .where('id', '=', attempt.id)
            .execute();
          await this.appendEvent(trx, {
            workspaceId: task.workspace_id,
            runId: task.run_id,
            taskId: sibling.id,
            attemptId: attempt.id,
            type: 'attempt_cancelled',
            payload: { nodeId: sibling.node_id, reason: 'run_terminal' },
          });
        }
      }

      await trx
        .updateTable('tasks')
        .set({
          status: 'cancelled',
          current_attempt_id: null,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', sibling.id)
        .execute();
      await this.cancelPendingApprovalForTask(
        trx,
        task.workspace_id,
        task.run_id,
        sibling.id,
        unknown ? 'NEEDS_ATTENTION' : 'UPSTREAM_FAILURE',
      );
      await this.appendEvent(trx, {
        workspaceId: task.workspace_id,
        runId: task.run_id,
        taskId: sibling.id,
        type: 'task_cancelled',
        payload: {
          nodeId: sibling.node_id,
          reason: unknown ? 'needs_attention' : 'upstream_failure',
        },
      });
    }

    await trx
      .updateTable('workflow_runs')
      .set({
        status: runUnknown ? 'needs_attention' : 'failed',
        error: runFailure,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', task.run_id)
      .execute();
    await this.appendEvent(trx, {
      workspaceId: task.workspace_id,
      runId: task.run_id,
      type: runUnknown ? 'run_needs_attention' : 'run_failed',
      payload: { taskId: runFailure.taskId, code: runFailure.code },
    });
  }

  private async hasSettledModelEffect(
    trx: Transaction<Database>,
    attempt: Pick<Selectable<TaskAttemptsTable>, 'id' | 'workspace_id' | 'run_id'>,
  ): Promise<boolean> {
    // The run lock prevents recording a new dispatch before cancellation.
    // Only the journal contract makes these receipts complete evidence.
    const admission = await trx
      .selectFrom('execution_events')
      .select('id')
      .where('workspace_id', '=', attempt.workspace_id)
      .where('run_id', '=', attempt.run_id)
      .where('attempt_id', '=', attempt.id)
      .where('type', '=', 'effect_admitted')
      .where(sql<boolean>`payload -> 'requiresModelJournal' = 'true'::jsonb`)
      .executeTakeFirst();
    if (admission === undefined) return false;
    const rows = await trx
      .selectFrom('execution_model_calls')
      .select('status')
      .where('workspace_id', '=', attempt.workspace_id)
      .where('run_id', '=', attempt.run_id)
      .where('attempt_id', '=', attempt.id)
      .limit(2)
      .execute();
    return (
      rows.length === 0 ||
      (rows.length === 1 && (rows[0]?.status === 'succeeded' || rows[0]?.status === 'failed'))
    );
  }

  private async cancelPendingApprovalForTask(
    trx: Transaction<Database>,
    workspaceId: string,
    runId: string,
    taskId: string,
    reason: string,
  ): Promise<void> {
    const approval = await trx
      .selectFrom('human_approvals')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .where('task_id', '=', taskId)
      .where('status', '=', 'pending')
      .forUpdate()
      .executeTakeFirst();
    if (!approval) return;
    await trx
      .updateTable('human_approvals')
      .set({
        status: 'cancelled',
        decision_reason: reason,
        decided_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', approval.id)
      .execute();
    await trx
      .insertInto('human_approval_events')
      .values({
        workspace_id: workspaceId,
        run_id: runId,
        task_id: taskId,
        approval_id: approval.id,
        type: 'cancelled',
        actor_user_id: null,
        idempotency_key: null,
        reason,
        payload: { status: 'cancelled' },
      })
      .execute();
    await this.appendEvent(trx, {
      workspaceId,
      runId,
      taskId,
      type: 'approval_cancelled',
      payload: { approvalId: approval.id, reason },
    });
  }

  private async expireApprovalById(approvalId: string): Promise<boolean> {
    const pre = await this.database.db
      .selectFrom('human_approvals')
      .select(['id', 'workspace_id', 'run_id'])
      .where('id', '=', approvalId)
      .executeTakeFirst();
    if (!pre) return false;
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockRunEventStream(trx, pre.run_id);
      const run = await this.lockRun(trx, pre.workspace_id, pre.run_id);
      if (!run) return false;
      const approval = await trx
        .selectFrom('human_approvals')
        .selectAll()
        .where('id', '=', approvalId)
        .forUpdate()
        .executeTakeFirst();
      if (
        !approval ||
        approval.status !== 'pending' ||
        approval.expires_at === null ||
        approval.expires_at.getTime() > Date.now()
      ) {
        return false;
      }
      await this.expireApprovalInTransaction(
        trx,
        run,
        approval,
        'Approval expired without a decision.',
        null,
        null,
      );
      return true;
    });
  }

  private async expireApprovalInTransaction(
    trx: Transaction<Database>,
    run: Selectable<WorkflowRunsTable>,
    approval: Selectable<HumanApprovalsTable>,
    reason: string,
    idempotencyKey: string | null,
    actorUserId: string | null,
  ): Promise<void> {
    if (approval.status !== 'pending') return;
    await trx
      .updateTable('human_approvals')
      .set({
        status: 'expired',
        decision_reason: reason,
        decided_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', approval.id)
      .execute();
    await trx
      .insertInto('human_approval_events')
      .values({
        workspace_id: approval.workspace_id,
        run_id: approval.run_id,
        task_id: approval.task_id,
        approval_id: approval.id,
        type: 'expired',
        actor_user_id: actorUserId,
        idempotency_key: idempotencyKey,
        reason,
        payload: { status: 'expired' },
      })
      .execute();
    await this.appendEvent(trx, {
      workspaceId: approval.workspace_id,
      runId: approval.run_id,
      taskId: approval.task_id,
      type: 'approval_expired',
      payload: { approvalId: approval.id, reason },
    });
    const task = await this.lockTask(trx, approval.workspace_id, approval.run_id, approval.task_id);
    if (task?.status === 'waiting_approval') {
      await this.rejectApprovalTask(
        trx,
        run,
        task,
        approval,
        'APPROVAL_EXPIRED',
        reason,
        actorUserId,
      );
    }
  }

  private async rejectApprovalTask(
    trx: Transaction<Database>,
    run: Selectable<WorkflowRunsTable>,
    task: Selectable<TasksTable>,
    approval: Selectable<HumanApprovalsTable>,
    code: string,
    message: string,
    actorUserId: string | null,
  ): Promise<void> {
    const failure: TaskFailure = {
      code,
      retryable: false,
      message,
      ambiguous: false,
    };
    if (run.cancel_requested_at !== null || TERMINAL_RUN_STATUSES.has(run.status)) {
      await trx
        .updateTable('tasks')
        .set({
          status: 'cancelled',
          current_attempt_id: null,
          finished_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where('id', '=', task.id)
        .execute();
      await this.appendEvent(trx, {
        workspaceId: approval.workspace_id,
        runId: approval.run_id,
        taskId: approval.task_id,
        type: 'task_cancelled',
        payload: { nodeId: task.node_id, reason: code },
      });
      await this.finalizeRun(trx, approval.workspace_id, approval.run_id, true);
      return;
    }
    await trx
      .updateTable('tasks')
      .set({
        status: 'failed',
        error: failure,
        current_attempt_id: null,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where('id', '=', task.id)
      .execute();
    await this.appendEvent(trx, {
      workspaceId: approval.workspace_id,
      runId: approval.run_id,
      taskId: approval.task_id,
      type: 'task_failed',
      payload: {
        nodeId: task.node_id,
        code,
        approvalId: approval.id,
        operatorAttested: actorUserId !== null,
      },
    });
    await this.finishRunAfterError(trx, task, failure, false);
  }

  private async lockRunEventStream(trx: Transaction<Database>, runId: string): Promise<void> {
    // Every transaction that appends run events must take this lock before any
    // row or authorization locks. Otherwise event ordering and foreign-key
    // checks can deadlock with a transaction already holding the advisory lock.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${runId}, 51607))`.execute(trx);
  }

  private async appendEvent(
    trx: Transaction<Database>,
    event: {
      workspaceId: string;
      runId: string;
      taskId?: string | undefined;
      attemptId?: string | undefined;
      type: string;
      payload: unknown;
    },
  ): Promise<void> {
    // A run's event IDs must become visible in increasing order for its
    // afterId cursor. Shared run locking alone allows claims to commit out of order.
    await this.lockRunEventStream(trx, event.runId);
    await trx
      .insertInto('execution_events')
      .values({
        workspace_id: event.workspaceId,
        run_id: event.runId,
        task_id: event.taskId ?? null,
        attempt_id: event.attemptId ?? null,
        type: event.type,
        payload: event.payload,
      })
      .execute();
    if (OPERATIONAL_EVENT_TYPES.has(event.type)) {
      this.#observedTransactions.get(trx)?.push({ type: event.type, payload: event.payload });
    }
  }
}
