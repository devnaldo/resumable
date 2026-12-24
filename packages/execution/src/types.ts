import type { Transaction } from 'kysely';
import type {
  Database,
  ExecutionAttemptStatus,
  ExecutionRunStatus,
  ExecutionTaskStatus,
} from '@resumable/database';
import type {
  EffectSafety,
  JsonValue,
  NodeExecutionResult,
  NormalizedWorkflowNode,
} from '@resumable/engine';

export interface AuthorizeTransaction {
  (trx: Transaction<Database>): Promise<void>;
}

export interface RunBudgetInput {
  tokenLimit?: number | undefined;
  /** Integer micro-units of the run's currency; never floating point. */
  costLimitMicros?: number | string | undefined;
  modelCallLimit?: number | undefined;
  toolCallLimit?: number | undefined;
}

export interface CreateRunOptions {
  workspaceId: string;
  workflowId: string;
  workflowVersionId?: string;
  workflowVersion?: number;
  createdBy: string;
  input: unknown;
  budget?: RunBudgetInput;
  idempotencyKey?: string;
  requestHash?: string;
  authorize: AuthorizeTransaction;
}

export interface RunBudgetSummary {
  runId: string;
  tokenLimit: number | null;
  costLimitMicros: string | null;
  modelCallLimit: number | null;
  toolCallLimit: number | null;
  reservedTokens: number;
  reservedCostMicros: string;
  usedTokens: number;
  usedCostMicros: string;
  modelCalls: number;
  toolCalls: number;
  createdAt: string;
  updatedAt: string;
}

export interface BudgetReservationSummary {
  id: string;
  reservationKey: string;
  kind: 'model' | 'tool';
  source: 'model' | 'agent_tool' | 'node_tool';
  taskId: string | null;
  attemptId: string | null;
  status: 'reserved' | 'reconciled' | 'released' | 'unknown';
  pricingId: string | null;
  estimatedTokens: number;
  estimatedCostMicros: string;
  reservedTokens: number;
  reservedCostMicros: string;
  actualTokens: number | null;
  actualCostMicros: string | null;
  usageSource: 'provider' | 'estimate' | 'none' | null;
  costSource: 'pricing_estimate' | 'unknown' | 'none' | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RunSummary {
  id: string;
  workspaceId: string;
  workflowId: string;
  workflowVersionId: string;
  workflowVersion: number;
  status: ExecutionRunStatus;
  input: unknown;
  output: unknown;
  error: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequestedAt: string | null;
}

export interface CreateRunResult {
  run: RunSummary;
  created: boolean;
}

export interface TaskSummary {
  id: string;
  workspaceId: string;
  runId: string;
  nodeId: string;
  nodeType: string;
  status: ExecutionTaskStatus;
  attemptCount: number;
  maxAttempts: number;
  operatorAttemptAllowance: number;
  effectSafety: EffectSafety;
  nextAttemptAt: string | null;
  outputs: unknown;
  error: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AttemptSummary {
  id: string;
  workspaceId: string;
  runId: string;
  taskId: string;
  attemptNumber: number;
  fenceToken: string;
  workerId: string;
  state: ExecutionAttemptStatus;
  effectSafety: EffectSafety;
  leaseExpiresAt: string;
  heartbeatAt: string;
  startedAt: string;
  finishedAt: string | null;
  result: unknown;
  error: unknown;
}

export interface TaskDetail extends TaskSummary {
  attempts: AttemptSummary[];
}

export interface ExecutionEventSummary {
  id: string;
  workspaceId: string;
  runId: string;
  taskId: string | null;
  attemptId: string | null;
  type: string;
  payload: unknown;
  createdAt: string;
}

export interface ClaimedTask {
  workspaceId: string;
  runId: string;
  taskId: string;
  attemptId: string;
  fenceToken: string;
  attemptNumber: number;
  workerId: string;
  leaseExpiresAt: string;
  leaseMs: number;
  node: NormalizedWorkflowNode;
  runInput: Record<string, JsonValue>;
  upstreamOutputs: ReadonlyMap<string, Record<string, JsonValue>>;
}

export interface TaskFailure {
  retryable: boolean;
  code: string;
  message: string;
  /** False means the executor definitively established no external effect. */
  ambiguous?: boolean;
}

export type TaskExecutionOutcome =
  NodeExecutionResult | { kind: 'waiting_approval'; approvalId: string };

export type HumanApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';

export interface ApprovalSummary {
  id: string;
  workspaceId: string;
  runId: string;
  taskId: string;
  status: HumanApprovalStatus;
  instructions: string | null;
  reason: string | null;
  context: unknown;
  requestedBy: string | null;
  expiresAt: string | null;
  decidedBy: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalEventSummary {
  id: string;
  type: 'requested' | 'approved' | 'rejected' | 'expired' | 'cancelled';
  actorUserId: string | null;
  idempotencyKey: string | null;
  reason: string | null;
  payload: unknown;
  createdAt: string;
}

export interface ApprovalDetail extends ApprovalSummary {
  events: ApprovalEventSummary[];
}

export interface ApprovalRequestInput {
  instructions?: string | undefined;
  reason?: string | undefined;
  context: unknown;
  expiresInSeconds?: number | undefined;
}

export interface ApprovalDecisionInput {
  decision: 'approve' | 'reject';
  reason: string;
  idempotencyKey: string;
}

export interface OperatorResolutionInput {
  action: 'terminate' | 'confirm_failure' | 'attest_task_outcome' | 'resume_safe';
  taskId?: string | undefined;
  outcome?: 'succeeded' | 'failed' | undefined;
  outputs?: Record<string, JsonValue> | undefined;
  reason: string;
  evidence?: unknown;
  idempotencyKey: string;
}

export interface ApprovalWaitResult {
  approvalId: string;
  status: HumanApprovalStatus;
  decisionReason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  alreadyFinalized: boolean;
}

export interface OperatorResolutionSummary {
  id: string;
  runId: string;
  taskId: string | null;
  resolutionType: 'terminate' | 'confirm_failure' | 'attest_task_outcome' | 'resume_safe';
  outcome: 'succeeded' | 'failed' | null;
  reason: string;
  evidence: unknown;
  operatorUserId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface CompleteTaskResult {
  accepted: boolean;
  reason?: string;
}
