import type {
  ApprovalSummary,
  ProviderConnection,
  ProviderCheck,
  CanvasLayout,
  DraftEnvelope,
  BudgetSummary,
  ReplaySummary,
  ResolutionSummary,
  RunHistory,
  RunSnapshot,
  RunSummary,
  TaskDetail,
  TaskSummary,
  User,
  WorkflowDefinition,
  WorkflowSummary,
  WorkflowVersionDetail,
  WorkflowVersionSummary,
  Workspace,
  WorkspaceMember,
} from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function csrfTokenFromCookie(cookie = document.cookie): string | undefined {
  for (const name of ['resumable_csrf', '__Host-resumable_csrf']) {
    const prefix = `${name}=`;
    const value = cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
      ?.slice(prefix.length);
    if (value !== undefined) return value;
  }
  return undefined;
}

function csrfToken(): string | undefined {
  return csrfTokenFromCookie();
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal | undefined } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (!['GET', 'HEAD'].includes(method)) {
    const token = csrfToken();
    if (token) headers['x-csrf-token'] = decodeURIComponent(token);
  }
  const response = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'include',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent('resumable:unauthorized'));
  }
  const text = await response.text();
  let body: unknown = undefined;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const record =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const message =
      typeof record['message'] === 'string'
        ? record['message']
        : `Request failed with HTTP ${response.status}.`;
    const code = typeof record['code'] === 'string' ? record['code'] : undefined;
    throw new ApiError(response.status, message, code);
  }
  return body as T;
}

export const api = {
  register: (input: { email: string; password: string; displayName: string }) =>
    request<{ user: User; csrfToken: string; expiresAt: string }>('/auth/register', {
      method: 'POST',
      body: input,
    }),
  login: (input: { email: string; password: string }) =>
    request<{ user: User; csrfToken: string; expiresAt: string }>('/auth/login', {
      method: 'POST',
      body: input,
    }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  me: () => request<{ user: User; workspaces: Workspace[] }>('/auth/me'),

  connections: (workspace: string, signal?: AbortSignal) =>
    request<ProviderConnection[]>(`/workspaces/${workspace}/connections`, { signal }),
  createConnection: (
    workspace: string,
    body: { name: string; provider: ProviderConnection['provider']; apiKey: string },
  ) =>
    request<ProviderConnection>(`/workspaces/${workspace}/connections`, { method: 'POST', body }),
  renameConnection: (workspace: string, id: string, expectedRevision: number, name: string) =>
    request<ProviderConnection>(`/workspaces/${workspace}/connections/${id}`, {
      method: 'PATCH',
      body: { expectedRevision, name },
    }),
  connectionAction: (
    workspace: string,
    id: string,
    action: 'rotate' | 'enable' | 'disable' | 'revoke' | 'delete',
    expectedRevision: number,
    apiKey?: string,
  ) =>
    request<unknown>(
      `/workspaces/${workspace}/connections/${id}${action === 'delete' ? '' : `/${action}`}`,
      {
        method: action === 'delete' ? 'DELETE' : 'POST',
        body: { expectedRevision, ...(apiKey === undefined ? {} : { apiKey }) },
      },
    ),
  checkConnection: (workspace: string, id: string) =>
    request<ProviderCheck>(`/workspaces/${workspace}/connections/${id}/checks`, {
      method: 'POST',
      body: {},
    }),
  connectionCheck: (workspace: string, id: string, check: string, signal?: AbortSignal) =>
    request<ProviderCheck>(`/workspaces/${workspace}/connections/${id}/checks/${check}`, {
      signal,
    }),
  connectionModels: async (workspace: string, id: string, signal?: AbortSignal) => {
    const models = await request<(string | { id: string; label: string })[]>(
      `/workspaces/${workspace}/connections/${id}/models`,
      { signal },
    );
    return models.map((model) => (typeof model === 'string' ? { id: model, label: model } : model));
  },

  workspaces: () => request<Workspace[]>('/workspaces'),
  createWorkspace: (name: string) =>
    request<{ id: string }>('/workspaces', { method: 'POST', body: { name } }),
  workspace: (workspaceId: string) =>
    request<{ id: string; name: string; role: 'owner' | 'member' }>(`/workspaces/${workspaceId}`),
  members: (workspaceId: string) =>
    request<WorkspaceMember[]>(`/workspaces/${workspaceId}/members`),
  addMember: (workspaceId: string, email: string, role: 'owner' | 'member' = 'member') =>
    request<WorkspaceMember>(`/workspaces/${workspaceId}/members`, {
      method: 'POST',
      body: { email, role },
    }),
  removeMember: (workspaceId: string, userId: string) =>
    request<void>(`/workspaces/${workspaceId}/members/${userId}`, { method: 'DELETE' }),

  apiKeys: (workspaceId: string, signal?: AbortSignal) =>
    request<
      Array<{
        id: string;
        name: string;
        prefix: string;
        scopes: string[];
        createdAt: string;
        revokedAt: string | null;
      }>
    >(`/workspaces/${workspaceId}/api-keys`, { signal }),
  createApiKey: (workspaceId: string, name: string, scopes: string[]) =>
    request<{
      apiKey: { id: string; name: string; scopes: string[]; prefix: string };
      secret: string;
    }>(`/workspaces/${workspaceId}/api-keys`, { method: 'POST', body: { name, scopes } }),
  revokeApiKey: (workspaceId: string, keyId: string) =>
    request<void>(`/workspaces/${workspaceId}/api-keys/${keyId}`, { method: 'DELETE' }),

  workflows: (workspaceId: string) =>
    request<WorkflowSummary[]>(`/workspaces/${workspaceId}/workflows`),
  workflow: (workspaceId: string, workflowId: string) =>
    request<WorkflowSummary>(`/workspaces/${workspaceId}/workflows/${workflowId}`),
  createWorkflow: (workspaceId: string, name: string, description?: string) =>
    request<{ id: string }>(`/workspaces/${workspaceId}/workflows`, {
      method: 'POST',
      body: { name, ...(description ? { description } : {}) },
    }),
  versions: (workspaceId: string, workflowId: string) =>
    request<WorkflowVersionSummary[]>(
      `/workspaces/${workspaceId}/workflows/${workflowId}/versions`,
    ),
  version: (workspaceId: string, workflowId: string, version: number) =>
    request<WorkflowVersionDetail>(
      `/workspaces/${workspaceId}/workflows/${workflowId}/versions/${version}`,
    ),
  createVersion: (workspaceId: string, workflowId: string, definition: WorkflowDefinition) =>
    request<{ version: { id: string; version: number } }>(
      `/workspaces/${workspaceId}/workflows/${workflowId}/versions`,
      { method: 'POST', body: { definition } },
    ),
  draft: (workspaceId: string, workflowId: string) =>
    request<DraftEnvelope>(`/workspaces/${workspaceId}/workflows/${workflowId}/draft`),
  saveDraft: (
    workspaceId: string,
    workflowId: string,
    body: {
      definition: unknown;
      layout: CanvasLayout;
      sourceVersion: number | null;
      expectedRevision: number;
    },
  ) =>
    request<DraftEnvelope>(`/workspaces/${workspaceId}/workflows/${workflowId}/draft`, {
      method: 'PUT',
      body,
    }),
  publishDraft: (
    workspaceId: string,
    workflowId: string,
    expectedRevision: number,
    expectedHead: number | null,
  ) =>
    request<{ version: WorkflowVersionSummary }>(
      `/workspaces/${workspaceId}/workflows/${workflowId}/draft/publish`,
      { method: 'POST', body: { expectedRevision, expectedHead } },
    ),
  validateDefinition: (workspaceId: string, definition: unknown) =>
    request<{ valid: boolean; issues?: Array<{ path: Array<string | number>; message: string }> }>(
      `/workspaces/${workspaceId}/workflows/definitions/validate`,
      { method: 'POST', body: { definition } },
    ),

  runs: (workspaceId: string, limit = 50, offset = 0) =>
    request<Array<Omit<RunSummary, 'input' | 'output' | 'error'>>>(
      `/workspaces/${workspaceId}/runs?limit=${limit}&offset=${offset}`,
    ),
  run: (workspaceId: string, runId: string) =>
    request<RunSummary>(`/workspaces/${workspaceId}/runs/${runId}`),
  startRun: (
    workspaceId: string,
    workflowId: string,
    input: unknown,
    budget?: {
      tokenLimit?: number;
      costLimitMicros?: number;
      modelCallLimit?: number;
      toolCallLimit?: number;
    },
    options?: { version: number; idempotencyKey: string },
  ) =>
    request<{ run: RunSummary; created: boolean }>(
      `/workspaces/${workspaceId}/workflows/${workflowId}/runs`,
      { method: 'POST', body: { input, ...options, ...(budget ? { budget } : {}) } },
    ),
  tasks: (workspaceId: string, runId: string) =>
    request<TaskSummary[]>(`/workspaces/${workspaceId}/runs/${runId}/tasks`),
  task: (workspaceId: string, runId: string, taskId: string) =>
    request<TaskDetail>(`/workspaces/${workspaceId}/runs/${runId}/tasks/${taskId}`),
  budget: (workspaceId: string, runId: string) =>
    request<BudgetSummary>(`/workspaces/${workspaceId}/runs/${runId}/budget`),
  history: (workspaceId: string, runId: string, limit = 100) =>
    request<RunHistory>(`/workspaces/${workspaceId}/runs/${runId}/history?limit=${limit}`),
  cancelRun: (workspaceId: string, runId: string) =>
    request<RunSummary>(`/workspaces/${workspaceId}/runs/${runId}/cancel`, { method: 'POST' }),
  resolutions: (workspaceId: string, runId: string) =>
    request<ResolutionSummary[]>(`/workspaces/${workspaceId}/runs/${runId}/resolutions`),
  resolveRun: (
    workspaceId: string,
    runId: string,
    body: {
      action: 'terminate' | 'confirm_failure' | 'attest_task_outcome' | 'resume_safe';
      taskId?: string;
      outcome?: 'succeeded' | 'failed';
      outputs?: unknown;
      reason: string;
      evidence?: unknown;
      idempotencyKey: string;
    },
  ) =>
    request<ResolutionSummary>(`/workspaces/${workspaceId}/runs/${runId}/resolutions`, {
      method: 'POST',
      body,
    }),

  replays: (workspaceId: string, runId: string) =>
    request<ReplaySummary[]>(`/workspaces/${workspaceId}/runs/${runId}/replays`),
  createReplay: (workspaceId: string, runId: string) =>
    request<ReplaySummary>(`/workspaces/${workspaceId}/runs/${runId}/replays`, { method: 'POST' }),
  replay: (workspaceId: string, replayId: string) =>
    request<ReplaySummary>(`/workspaces/${workspaceId}/replays/${replayId}`),

  approvals: (workspaceId: string, status?: string, limit = 50, offset = 0) =>
    request<ApprovalSummary[]>(
      `/workspaces/${workspaceId}/approvals?limit=${limit}&offset=${offset}${
        status ? `&status=${status}` : ''
      }`,
    ),
  approval: (workspaceId: string, approvalId: string) =>
    request<ApprovalSummary>(`/workspaces/${workspaceId}/approvals/${approvalId}`),
  decideApproval: (
    workspaceId: string,
    approvalId: string,
    decision: 'approve' | 'reject',
    reason: string,
    idempotencyKey: string,
  ) =>
    request<ApprovalSummary>(`/workspaces/${workspaceId}/approvals/${approvalId}/decision`, {
      method: 'POST',
      body: { decision, reason, idempotencyKey },
    }),
};

export type {
  ApprovalSummary,
  ProviderConnection,
  ProviderCheck,
  BudgetSummary,
  ReplaySummary,
  ResolutionSummary,
  RunHistory,
  RunSnapshot,
  RunSummary,
  TaskDetail,
  TaskSummary,
  User,
  WorkflowDefinition,
  WorkflowSummary,
  WorkflowVersionDetail,
  WorkflowVersionSummary,
  Workspace,
  WorkspaceMember,
};

export async function checkRunConnections(
  workspaceId: string,
  definition: WorkflowDefinition,
): Promise<void> {
  const nodes = definition.nodes.flatMap(({ config }) =>
    typeof config?.['connectionId'] === 'string'
      ? [{ id: config['connectionId'], provider: config['provider'] }]
      : [],
  );
  if (!nodes.length) return;
  const available = await api.connections(workspaceId);
  const usable = new Map(
    available.filter(({ state }) => state === 'enabled').map(({ id, provider }) => [id, provider]),
  );
  if (nodes.some(({ id, provider }) => !usable.has(id) || usable.get(id) !== provider)) {
    throw new Error(
      'A provider connection in this version is unavailable. Open Connections to restore it, or publish a version that uses an enabled connection.',
    );
  }
}
