import type { ColumnType, Generated } from 'kysely';

/**
 * Minimal operational metadata owned by the database foundation.
 */
export interface AppMetadataTable {
  key: string;
  value: string;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export type WorkspaceRole = 'owner' | 'member';

/** A registered Resumable user. Email is stored normalized to lowercase. */
export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  display_name: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface WorkspacesTable {
  id: Generated<string>;
  name: string;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface WorkspaceMembershipsTable {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface AuthSessionsTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  csrf_token_hash: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  last_used_at: ColumnType<Date, string | undefined, string | undefined>;
  expires_at: ColumnType<Date, string, string>;
  revoked_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
}

export interface ApiKeysTable {
  id: Generated<string>;
  workspace_id: string;
  created_by: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: ColumnType<string[], string[], string[]>;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  last_used_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  revoked_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
}

export interface WorkflowsTable {
  id: Generated<string>;
  workspace_id: string;
  name: string;
  description: ColumnType<string, string | undefined, string | undefined>;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface WorkflowVersionsTable {
  id: Generated<string>;
  workflow_id: string;
  version: number;
  definition: ColumnType<unknown, unknown, never>;
  definition_hash: string;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
}

type WorkflowLayout = Record<string, { x: number; y: number }>;
export interface WorkflowDraftsTable {
  workflow_id: string;
  source_version: number | null;
  revision: number;
  definition: ColumnType<unknown, string, string>;
  layout: ColumnType<WorkflowLayout, string, string>;
  updated_by: string;
  updated_at: ColumnType<Date, string, string>;
}

export interface WorkflowVersionLayoutsTable {
  workflow_id: string;
  version: number;
  draft_revision: number;
  expected_head: number | null;
  layout: ColumnType<WorkflowLayout, string, never>;
}

export type ExecutionRunStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancel_requested'
  | 'cancelled'
  | 'needs_attention';

export type ExecutionTaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'retry_wait'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'unknown_outcome';

export type ExecutionAttemptStatus =
  'running' | 'succeeded' | 'failed' | 'expired' | 'cancelled' | 'unknown_outcome';

export type ExecutionEffectSafety = 'pure' | 'idempotent' | 'non_idempotent' | 'unknown';

export type ExecutionModelCallStatus = 'dispatched' | 'succeeded' | 'failed' | 'unknown';

export type AgentExecutionStatus =
  'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_outcome';

export type AgentToolCallStatus = 'dispatched' | 'succeeded' | 'failed' | 'unknown';

export type BudgetReservationKind = 'model' | 'tool';
export type BudgetReservationSource = 'model' | 'agent_tool' | 'node_tool';
export type BudgetReservationStatus = 'reserved' | 'reconciled' | 'released' | 'unknown';
export type BudgetUsageSource = 'provider' | 'estimate' | 'none';
export type BudgetCostSource = 'pricing_estimate' | 'unknown' | 'none';
export type ExecutionReplayMode = 'recorded_output';
export type ExecutionReplayStatus = 'succeeded' | 'missing_recordings' | 'diverged' | 'failed';
export type HumanApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
export type HumanApprovalEventType =
  'requested' | 'approved' | 'rejected' | 'expired' | 'cancelled';
export type OperatorResolutionType =
  'terminate' | 'confirm_failure' | 'attest_task_outcome' | 'resume_safe';

export interface WorkflowRunsTable {
  id: Generated<string>;
  workspace_id: string;
  workflow_id: string;
  workflow_version_id: string;
  created_by: string;
  status: ExecutionRunStatus;
  input: ColumnType<unknown, unknown, never>;
  output: ColumnType<unknown, unknown | null, unknown | null>;
  error: ColumnType<unknown, unknown | null, unknown | null>;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  started_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  cancel_requested_at: ColumnType<
    Date | null,
    string | null | undefined,
    string | null | undefined
  >;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface RunIdempotencyKeysTable {
  workspace_id: string;
  idempotency_key: string;
  request_hash: string;
  run_id: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface TasksTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  node_id: string;
  node_type: string;
  status: ExecutionTaskStatus;
  attempt_count: ColumnType<number, number | undefined, number>;
  max_attempts: number;
  operator_attempt_allowance: ColumnType<number, number | undefined, number>;
  backoff_seconds: ColumnType<number, number | undefined, number>;
  effect_safety: ColumnType<
    ExecutionEffectSafety,
    ExecutionEffectSafety | undefined,
    ExecutionEffectSafety
  >;
  next_attempt_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  current_attempt_id: ColumnType<
    string | null,
    string | null | undefined,
    string | null | undefined
  >;
  outputs: ColumnType<unknown, unknown | null, unknown | null>;
  error: ColumnType<unknown, unknown | null, unknown | null>;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
  started_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface TaskDependenciesTable {
  task_id: string;
  depends_on_task_id: string;
  run_id: string;
  workspace_id: string;
  created_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface TaskAttemptsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  attempt_number: number;
  fence_token: Generated<string>;
  worker_id: string;
  state: ExecutionAttemptStatus;
  lease_expires_at: ColumnType<Date, string, string>;
  heartbeat_at: ColumnType<Date, string | undefined, string>;
  effect_safety: ColumnType<
    ExecutionEffectSafety,
    ExecutionEffectSafety | undefined,
    ExecutionEffectSafety
  >;
  effect_started_at: ColumnType<Date | null, string | null | undefined, string | null>;
  started_at: ColumnType<Date, string | undefined, string | undefined>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  result: ColumnType<unknown, unknown | null, unknown | null>;
  error: ColumnType<unknown, unknown | null, unknown | null>;
}

export interface ExecutionModelCallsTable {
  provider_connection_id: ColumnType<string | null, string | null | undefined, never>;
  provider_credential_generation: ColumnType<number | null, number | null | undefined, never>;
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  attempt_id: string;
  call_key: string;
  provider: string;
  model: string;
  status: ExecutionModelCallStatus;
  request: ColumnType<unknown, unknown, never>;
  response: ColumnType<unknown, unknown | null, unknown | null>;
  provider_request_id: ColumnType<string | null, string | null | undefined, string | null>;
  input_tokens: ColumnType<number, number | undefined, number>;
  output_tokens: ColumnType<number, number | undefined, number>;
  total_tokens: ColumnType<number, number | undefined, number>;
  latency_ms: ColumnType<number | null, number | null | undefined, number | null>;
  error: ColumnType<unknown, unknown | null, unknown | null>;
  agent_execution_id: ColumnType<string | null, string | null | undefined, never>;
  iteration: ColumnType<number | null, number | null | undefined, never>;
  created_at: ColumnType<Date, string | undefined, never>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface AgentExecutionsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  agent_name: string;
  provider: string;
  model: string;
  config: ColumnType<unknown, unknown, never>;
  status: ColumnType<AgentExecutionStatus, AgentExecutionStatus | undefined, AgentExecutionStatus>;
  iteration: ColumnType<number, number | undefined, number>;
  model_calls: ColumnType<number, number | undefined, number>;
  tool_calls: ColumnType<number, number | undefined, number>;
  termination_reason: ColumnType<string | null, string | null | undefined, string | null>;
  error: ColumnType<unknown, unknown | null, unknown | null>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface AgentCheckpointsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  agent_execution_id: string;
  sequence: number;
  kind: string;
  state: ColumnType<unknown, unknown, never>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface AgentToolCallsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  attempt_id: string;
  completed_by_attempt_id: ColumnType<string | null, string | null | undefined, string | null>;
  agent_execution_id: string;
  iteration: number;
  call_index: number;
  call_key: string;
  tool_name: string;
  effect_safety: ColumnType<ExecutionEffectSafety, ExecutionEffectSafety, ExecutionEffectSafety>;
  status: ColumnType<AgentToolCallStatus, AgentToolCallStatus, AgentToolCallStatus>;
  arguments: ColumnType<unknown, unknown, never>;
  result: ColumnType<unknown, unknown | null, unknown | null>;
  error: ColumnType<unknown, unknown | null, unknown | null>;
  created_at: ColumnType<Date, string | undefined, never>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface ModelPricingTable {
  id: Generated<string>;
  provider: string;
  model: string;
  version: number;
  input_micros_per_million_tokens: ColumnType<string, string | number, string | number>;
  output_micros_per_million_tokens: ColumnType<string, string | number, string | number>;
  active: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface RunBudgetsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  token_limit: number | null;
  cost_limit_micros: ColumnType<
    string | null,
    string | number | null | undefined,
    string | number | null
  >;
  model_call_limit: number | null;
  tool_call_limit: number | null;
  reserved_tokens: ColumnType<number, number | undefined, number>;
  reserved_cost_micros: ColumnType<string, string | number | undefined, string | number>;
  used_tokens: ColumnType<number, number | undefined, number>;
  used_cost_micros: ColumnType<string, string | number | undefined, string | number>;
  model_calls: ColumnType<number, number | undefined, number>;
  tool_calls: ColumnType<number, number | undefined, number>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface RunBudgetReservationsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  reservation_key: string;
  kind: BudgetReservationKind;
  source: ColumnType<BudgetReservationSource, BudgetReservationSource | undefined, never>;
  task_id: ColumnType<string | null, string | null | undefined, never>;
  attempt_id: ColumnType<string | null, string | null | undefined, never>;
  pricing_id: ColumnType<string | null, string | null | undefined, never>;
  status: ColumnType<
    BudgetReservationStatus,
    BudgetReservationStatus | undefined,
    BudgetReservationStatus
  >;
  estimated_tokens: ColumnType<number, number | undefined, never>;
  estimated_cost_micros: ColumnType<string, string | number | undefined, never>;
  reserved_tokens: ColumnType<number, number | undefined, number>;
  reserved_cost_micros: ColumnType<string, string | number | undefined, string | number>;
  actual_tokens: ColumnType<number | null, number | null | undefined, number | null>;
  actual_cost_micros: ColumnType<
    string | null,
    string | number | null | undefined,
    string | number | null
  >;
  usage_source: ColumnType<
    BudgetUsageSource | null,
    BudgetUsageSource | null | undefined,
    BudgetUsageSource | null
  >;
  cost_source: ColumnType<
    BudgetCostSource | null,
    BudgetCostSource | null | undefined,
    BudgetCostSource | null
  >;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface ExecutionReplaysTable {
  id: Generated<string>;
  workspace_id: string;
  source_run_id: string;
  workflow_version_id: string;
  mode: ExecutionReplayMode;
  status: ExecutionReplayStatus;
  transcript: ColumnType<unknown, unknown, never>;
  divergence: ColumnType<unknown, unknown | null, never>;
  digest: string;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, never>;
  finished_at: ColumnType<Date, string | undefined, never>;
}

export interface HumanApprovalsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  approval_key: string;
  status: ColumnType<HumanApprovalStatus, HumanApprovalStatus | undefined, HumanApprovalStatus>;
  instructions: string | null;
  reason: string | null;
  context: ColumnType<unknown, unknown, never>;
  requested_by: string | null;
  expires_at: ColumnType<Date | null, string | null | undefined, Date | null>;
  decided_by: string | null;
  decision_reason: string | null;
  decided_at: ColumnType<Date | null, string | null | undefined, Date | null>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}

export interface HumanApprovalEventsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string;
  approval_id: string;
  type: HumanApprovalEventType;
  actor_user_id: string | null;
  idempotency_key: string | null;
  reason: string | null;
  payload: ColumnType<unknown, unknown, never>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface OperatorResolutionsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: string | null;
  resolution_type: OperatorResolutionType;
  outcome: ColumnType<
    'succeeded' | 'failed' | null,
    'succeeded' | 'failed' | null | undefined,
    never
  >;
  reason: string;
  evidence: ColumnType<unknown, unknown | null, never>;
  operator_user_id: string;
  idempotency_key: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface ExecutionEventsTable {
  id: Generated<string>;
  workspace_id: string;
  run_id: string;
  task_id: ColumnType<string | null, string | null | undefined, never>;
  attempt_id: ColumnType<string | null, string | null | undefined, never>;
  type: string;
  payload: ColumnType<unknown, unknown, never>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface Database {
  provider_connections: ProviderConnectionsTable;
  provider_connection_credentials: ProviderConnectionCredentialsTable;
  provider_connection_checks: ProviderConnectionChecksTable;
  provider_connection_audit_events: ProviderConnectionAuditEventsTable;
  provider_keyring_verifiers: ProviderKeyringVerifiersTable;
  app_metadata: AppMetadataTable;
  users: UsersTable;
  workspaces: WorkspacesTable;
  workspace_memberships: WorkspaceMembershipsTable;
  auth_sessions: AuthSessionsTable;
  api_keys: ApiKeysTable;
  workflows: WorkflowsTable;
  workflow_versions: WorkflowVersionsTable;
  workflow_drafts: WorkflowDraftsTable;
  workflow_version_layouts: WorkflowVersionLayoutsTable;
  workflow_runs: WorkflowRunsTable;
  run_idempotency_keys: RunIdempotencyKeysTable;
  tasks: TasksTable;
  task_dependencies: TaskDependenciesTable;
  task_attempts: TaskAttemptsTable;
  execution_events: ExecutionEventsTable;
  execution_model_calls: ExecutionModelCallsTable;
  agent_executions: AgentExecutionsTable;
  agent_checkpoints: AgentCheckpointsTable;
  agent_tool_calls: AgentToolCallsTable;
  model_pricing: ModelPricingTable;
  run_budgets: RunBudgetsTable;
  run_budget_reservations: RunBudgetReservationsTable;
  execution_replays: ExecutionReplaysTable;
  human_approvals: HumanApprovalsTable;
  human_approval_events: HumanApprovalEventsTable;
  operator_resolutions: OperatorResolutionsTable;
}

export type ManagedProvider = 'openai' | 'gemini';
export type ProviderConnectionState = 'enabled' | 'disabled' | 'revoked' | 'deleted';
export type ProviderConnectionCheckState = 'queued' | 'running' | 'succeeded' | 'failed';

export interface ProviderConnectionsTable {
  id: Generated<string>;
  workspace_id: string;
  name: string;
  provider: ManagedProvider;
  state: Generated<ProviderConnectionState>;
  revision: Generated<number>;
  credential_generation: Generated<number>;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface ProviderConnectionCredentialsTable {
  workspace_id: string;
  connection_id: string;
  generation: number;
  format_version: number;
  key_id: string;
  nonce: Buffer;
  auth_tag: Buffer;
  ciphertext: Buffer;
}

export interface ProviderConnectionChecksTable {
  id: Generated<string>;
  workspace_id: string;
  connection_id: string;
  generation: number;
  connection_revision: number;
  state: Generated<ProviderConnectionCheckState>;
  lease_token: ColumnType<string | null, string | null | undefined, string | null>;
  lease_expires_at: ColumnType<Date | null, string | null | undefined, string | null>;
  result_code: ColumnType<string | null, string | null | undefined, string | null>;
  models: ColumnType<string[], string | undefined, string>;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, never>;
  finished_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface ProviderConnectionAuditEventsTable {
  id: Generated<string>;
  workspace_id: string;
  connection_id: string;
  generation: number;
  actor_id: string;
  action: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface ProviderKeyringVerifiersTable {
  key_id: string;
  verifier: Buffer;
}
