export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  role: 'owner' | 'member';
}

export interface WorkspaceMember {
  userId: string;
  email: string;
  displayName: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string | null;
  versionCount: number;
  latestVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowVersionSummary {
  id: string;
  workflowId: string;
  version: number;
  definitionHash: string;
  createdBy: string;
  createdAt: string;
}

export interface WorkflowVersionDetail extends WorkflowVersionSummary {
  definition: WorkflowDefinition;
  layout?: CanvasLayout;
}

export interface WorkflowNode {
  id: string;
  type: 'llm' | 'tool' | 'agent' | 'human_approval' | 'transform';
  dependencies?: string[];
  inputs?: Record<string, string>;
  outputs?: string[];
  retry?: { maxAttempts: number; backoffSeconds: number };
  timeoutSeconds?: number;
  config?: Record<string, unknown>;
}

export interface WorkflowDefinition {
  schemaVersion: '1';
  description?: string;
  inputs?: Array<{ name: string; type: string; required?: boolean; default?: unknown }>;
  nodes: WorkflowNode[];
}

export type RunStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancel_requested'
  | 'cancelled'
  | 'needs_attention';

export type TaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'retry_wait'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'unknown_outcome';

export interface RunSummary {
  id: string;
  workspaceId: string;
  workflowId: string;
  workflowVersionId: string;
  workflowVersion: number;
  status: RunStatus;
  input: unknown;
  output: unknown;
  error: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequestedAt: string | null;
}

export interface TaskSummary {
  id: string;
  runId: string;
  nodeId: string;
  nodeType: string;
  status: TaskStatus;
  attemptCount: number;
  maxAttempts: number;
  operatorAttemptAllowance?: number;
  effectSafety: string;
  nextAttemptAt: string | null;
  outputs: unknown;
  error: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface TaskDetail extends TaskSummary {
  attempts: Array<{
    id: string;
    attemptNumber: number;
    fenceToken: string;
    workerId: string;
    state: string;
    effectSafety: string;
    leaseExpiresAt: string;
    startedAt: string;
    finishedAt: string | null;
    result: unknown;
    error: unknown;
  }>;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';

export interface ApprovalSummary {
  id: string;
  workspaceId: string;
  runId: string;
  taskId: string;
  status: ApprovalStatus;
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
  events?: Array<{
    id: string;
    type: string;
    actorUserId: string | null;
    reason: string | null;
    payload: unknown;
    createdAt: string;
  }>;
}

export interface BudgetSummary {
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

export interface ReplaySummary {
  id: string;
  workspaceId: string;
  sourceRunId: string;
  workflowVersionId: string;
  mode: 'recorded_output';
  status: 'succeeded' | 'missing_recordings' | 'diverged' | 'failed';
  digest: string;
  divergence: unknown;
  createdAt: string;
  finishedAt: string;
  transcript?: unknown;
}

export interface RunHistory {
  run: {
    id: string;
    status: RunStatus;
    input: unknown;
    output: unknown;
    error: unknown;
    createdAt: string;
    finishedAt: string | null;
  };
  tasks: TaskSummary[];
  attempts: Array<Record<string, unknown>>;
  modelCalls: Array<Record<string, unknown>>;
  agentExecutions: Array<Record<string, unknown>>;
  checkpoints: Array<Record<string, unknown>>;
  toolCalls: Array<Record<string, unknown>>;
  events: Array<{
    id: string;
    taskId: string | null;
    attemptId: string | null;
    type: string;
    payload: unknown;
    createdAt: string;
  }>;
  budget: BudgetSummary;
  reservations: Array<Record<string, unknown>>;
  timeline: Array<{ kind: string; id: string; createdAt: string }>;
  bounded: { limit: number; truncated: boolean };
}

export interface ResolutionSummary {
  id: string;
  runId: string;
  taskId: string | null;
  resolutionType: string;
  outcome: string | null;
  reason: string;
  evidence: unknown;
  operatorUserId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface RunSnapshot {
  run: RunSummary;
  tasks: TaskSummary[];
  budget: BudgetSummary;
  approvals: ApprovalSummary[];
  lastEventId: string;
  generatedAt: string;
}

export type CanvasLayout = Record<string, { x: number; y: number }>;

export interface DraftEnvelope {
  head: number | null;
  draft: {
    definition: unknown;
    layout: CanvasLayout;
    sourceVersion: number | null;
    revision: number;
    updatedBy: string;
    updatedAt: string;
  } | null;
}

export interface ProviderCheck {
  id: string;
  state: string;
  resultCode: string | null;
  finishedAt: string | null;
}

export interface ProviderConnection {
  id: string;
  name: string;
  provider: 'gemini' | 'openai';
  state: 'enabled' | 'disabled' | 'revoked' | 'deleted';
  revision: number;
  lastCheck?: ProviderCheck | null;
}
