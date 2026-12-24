export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type ApiKeyScope =
  | 'workflows:read'
  | 'workflows:write'
  | 'runs:read'
  | 'runs:write'
  | 'runs:resolve'
  | 'approvals:read'
  | 'approvals:write';

export type WorkspaceRole = 'owner' | 'member';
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
export type AttemptState =
  'running' | 'succeeded' | 'failed' | 'expired' | 'cancelled' | 'unknown_outcome';
export type EffectSafety = 'pure' | 'idempotent' | 'non_idempotent' | 'unknown';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
export type ReplayStatus = 'succeeded' | 'missing_recordings' | 'diverged' | 'failed';
export type ResolutionAction =
  'terminate' | 'confirm_failure' | 'attest_task_outcome' | 'resume_safe';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface ApiKeyMe {
  id: string;
  workspaceId: string;
  scopes: ApiKeyScope[];
}

export interface SessionMe {
  authType: 'session';
  user: PublicUser;
  workspaces: WorkspaceSummary[];
}

export interface ApiKeyMeResponse {
  authType: 'apiKey';
  user: PublicUser;
  workspaces: WorkspaceSummary[];
  apiKey: ApiKeyMe;
}

export type MeResponse = SessionMe | ApiKeyMeResponse;

export interface WorkflowNodeBase {
  id: string;
  dependencies?: string[];
  inputs?: Record<string, string>;
  outputs?: string[];
  retry?: { maxAttempts?: number; backoffSeconds?: number };
  timeoutSeconds?: number;
}

export interface LlmNode extends WorkflowNodeBase {
  type: 'llm';
  config: {
    provider?: string;
    model: string;
    prompt: string;
    systemPrompt?: string;
    temperature?: number;
    maxOutputTokens?: number;
    responseFormat?:
      | { type: 'text' }
      | { type: 'json_object' }
      | {
          type: 'json_schema';
          name: string;
          strict?: boolean;
          schema: Record<string, unknown>;
        };
  };
}

export interface ToolNode extends WorkflowNodeBase {
  type: 'tool';
  config: {
    tool: string;
    parameters?: Record<string, JsonValue>;
  };
}

export interface AgentNode extends WorkflowNodeBase {
  type: 'agent';
  config: {
    agent: string;
    instructions?: string;
    provider?: string;
    model?: string;
    systemPrompt?: string;
    tools?: string[];
    maxIterations?: number;
    maxModelCalls?: number;
    maxToolCalls?: number;
    maxDurationSeconds?: number;
    maxContextBytes?: number;
    responseFormat?: LlmNode['config']['responseFormat'];
  };
}

export interface HumanApprovalNode extends WorkflowNodeBase {
  type: 'human_approval';
  config: {
    instructions?: string;
    reason?: string;
    expiresInSeconds?: number;
  };
}

export interface TransformNode extends WorkflowNodeBase {
  type: 'transform';
  config: {
    description?: string;
  };
}

export type WorkflowNode = LlmNode | ToolNode | AgentNode | HumanApprovalNode | TransformNode;

export interface WorkflowInputDefinition {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'json';
  required?: boolean;
  default?: JsonValue;
}

export interface WorkflowDefinition {
  schemaVersion: '1';
  description?: string;
  inputs?: WorkflowInputDefinition[];
  nodes: WorkflowNode[];
}

export interface WorkflowGraphSummary {
  nodeCount: number;
  edgeCount: number;
  topologicalOrder: string[];
  roots: string[];
  terminals: string[];
  adjacency: Record<string, string[]>;
  dependents: Record<string, string[]>;
}

export interface ValidationIssue {
  path: Array<string | number>;
  message: string;
}

export type ValidationResponse =
  { valid: true; graph: WorkflowGraphSummary } | { valid: false; issues: ValidationIssue[] };

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  latestVersion: number | null;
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
}

export interface CreatedWorkflowVersion {
  version: WorkflowVersionSummary;
  graph: WorkflowGraphSummary;
}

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

export type RunListItem = Omit<RunSummary, 'input' | 'output' | 'error'>;

export interface RunBudgetInput {
  tokenLimit?: number;
  costLimitMicros?: number;
  modelCallLimit?: number;
  toolCallLimit?: number;
}

export interface CreateRunInput {
  version?: number;
  input?: Record<string, unknown>;
  budget?: RunBudgetInput;
  idempotencyKey?: string;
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
  nodeType: WorkflowNode['type'];
  status: TaskStatus;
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
  state: AttemptState;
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

export interface RunHistory {
  run: {
    id: string;
    workspaceId: string;
    workflowId: string;
    workflowVersionId: string;
    status: RunStatus;
    input: unknown;
    output: unknown;
    error: unknown;
    createdAt: string;
    finishedAt: string | null;
  };
  tasks: Array<{
    id: string;
    nodeId: string;
    nodeType: WorkflowNode['type'];
    status: TaskStatus;
    attemptCount: number;
    maxAttempts: number;
    effectSafety: EffectSafety;
    outputs: unknown;
    error: unknown;
    createdAt: string;
    finishedAt: string | null;
  }>;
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
  budget: RunBudgetSummary;
  reservations: BudgetReservationSummary[];
  timeline: Array<{
    kind: 'model_call' | 'tool_call' | 'checkpoint' | 'event';
    id: string;
    createdAt: string;
  }>;
  bounded: { limit: number; truncated: boolean };
}

export interface ReplaySummary {
  id: string;
  workspaceId: string;
  sourceRunId: string;
  workflowVersionId: string;
  mode: 'recorded_output';
  status: ReplayStatus;
  digest: string;
  divergence: unknown;
  createdAt: string;
  finishedAt: string;
}

export interface RecordedReplay extends ReplaySummary {
  transcript: unknown;
}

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

export interface ApprovalDecision {
  decision: 'approve' | 'reject';
  reason: string;
  idempotencyKey: string;
}

export interface OperatorResolutionSummary {
  id: string;
  runId: string;
  taskId: string | null;
  resolutionType: ResolutionAction;
  outcome: 'succeeded' | 'failed' | null;
  reason: string;
  evidence: unknown;
  operatorUserId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface OperatorResolutionInput {
  action: ResolutionAction;
  taskId?: string;
  outcome?: 'succeeded' | 'failed';
  outputs?: Record<string, unknown>;
  reason: string;
  evidence?: unknown;
  idempotencyKey: string;
}

export interface StreamApprovalSummary {
  id: string;
  status: ApprovalStatus;
  instructions: string | null;
  reason: string | null;
  expiresAt: string | null;
  decidedBy: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface RunSnapshot {
  run: RunSummary;
  tasks: TaskSummary[];
  budget: RunBudgetSummary;
  approvals: StreamApprovalSummary[];
  lastEventId: string;
  generatedAt: string;
}

export interface Pagination {
  limit?: number;
  offset?: number;
}

export interface AfterPagination {
  after?: string;
  limit?: number;
}

export type RunListOptions = Pagination;

export interface ApprovalListOptions extends Pagination {
  status?: ApprovalStatus;
}

export interface HistoryOptions {
  limit?: number;
}

export interface ReplayListOptions {
  limit?: number;
}

export interface StreamReconnectOptions {
  /** Maximum reconnects after an unexpected transport/server failure. Default 5. */
  maxAttempts?: number;
  /** Base delay in milliseconds. Default 500. */
  baseDelayMs?: number;
  /** Maximum delay in milliseconds. Default 8000. */
  maxDelayMs?: number;
}

export interface RunStreamOptions {
  /** Durable event cursor. Defaults to "0". */
  after?: string;
  /** Abort the stream. */
  signal?: AbortSignal;
  /** Stop after a terminal run snapshot. Default true. */
  stopOnTerminal?: boolean;
  /** Bounded reconnect policy for transport/5xx failures. */
  reconnect?: StreamReconnectOptions;
  /** Deadline for response headers and HTTP error bodies. Default 15000. */
  connectTimeoutMs?: number;
  /** Maximum time between successful stream reads. Default 45000. */
  idleTimeoutMs?: number;
  /** Maximum encoded bytes for an individual SSE frame. Default 16 MiB. */
  maxFrameBytes?: number;
  onSnapshot?: (snapshot: RunSnapshot, requestId: string | undefined) => void;
  onEvent?: (event: ExecutionEventSummary, requestId: string | undefined) => void;
  onReconnect?: (attempt: number, cursor: string) => void;
}

export interface RunStreamResult {
  lastEventId: string;
  run: RunSummary | undefined;
  reason: 'terminal' | 'aborted' | 'closed';
}

export interface ApiErrorEnvelope {
  statusCode?: number;
  code?: string;
  error?: string;
  message?: string;
  path?: string;
  method?: string;
  requestId?: string;
  timestamp?: string;
}
