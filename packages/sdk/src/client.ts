import {
  ResumableAbortError,
  ResumableApiError,
  ResumableConfigurationError,
  ResumableNetworkError,
  ResumableProtocolError,
  ResumableTimeoutError,
} from './errors.js';
import {
  type AfterPagination,
  type ApprovalDetail,
  type ApprovalDecision,
  type ApprovalListOptions,
  type ApprovalSummary,
  type BudgetReservationSummary,
  type CreateRunInput,
  type CreateRunResult,
  type CreatedWorkflowVersion,
  type ExecutionEventSummary,
  type HistoryOptions,
  type MeResponse,
  type OperatorResolutionInput,
  type OperatorResolutionSummary,
  type RecordedReplay,
  type ReplayListOptions,
  type ReplaySummary,
  type RunBudgetSummary,
  type RunHistory,
  type RunListItem,
  type RunListOptions,
  type RunStreamOptions,
  type RunStreamResult,
  type RunSummary,
  type TaskDetail,
  type TaskSummary,
  type ValidationResponse,
  type WorkflowDefinition,
  type WorkflowSummary,
  type WorkflowVersionDetail,
  type WorkflowVersionSummary,
} from './types.js';
import { streamRun as openRunStream } from './sse.js';
import { parseErrorBody, readBoundedBody } from './response.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const DEFAULT_BASE_URL = 'http://127.0.0.1:4000/api/v1';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export interface ResumableClientOptions {
  /** API root, for example https://resumable.example/api/v1. Defaults to local loopback. */
  baseUrl?: string;
  /** Bearer API key. Prefer an environment variable or secret file in tools. */
  apiKey?: string;
  /** Default workspace for workspace-scoped methods. */
  workspaceId?: string;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Maximum JSON response size. Default 8 MiB. */
  maxResponseBytes?: number;
  /** Override fetch for tests or a custom runtime. */
  fetch?: typeof fetch;
  /** User-Agent sent with SDK requests. */
  userAgent?: string;
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ResumableConfigurationError('Resumable base URL must be an absolute URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ResumableConfigurationError('Resumable base URL must use http or https.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new ResumableConfigurationError('Resumable base URL must not embed credentials.');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new ResumableConfigurationError(
      'Resumable base URL must not include a query string or fragment.',
    );
  }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new ResumableConfigurationError(
      'Remote Resumable connections must use HTTPS; HTTP is allowed only for loopback development.',
    );
  }
  if (url.pathname === '/' || url.pathname === '') {
    url.pathname = '/api/v1';
  }
  return url.toString().replace(/\/+$/, '');
}

function configurationError(message: string): ResumableConfigurationError {
  return new ResumableConfigurationError(message);
}

function queryString(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded === '' ? '' : `?${encoded}`;
}

export class ResumableClient {
  readonly baseUrl: string;
  readonly workspaceId: string | undefined;
  readonly #apiKey: string | undefined;
  readonly #timeoutMs: number;
  readonly #maxResponseBytes: number;
  readonly #fetch: typeof fetch;
  readonly #userAgent: string;
  #lastRequestId: string | undefined;

  constructor(options: ResumableClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    if (options.apiKey !== undefined) {
      const key = options.apiKey.trim();
      if (key === '') throw configurationError('Resumable API key must not be empty.');
      this.#apiKey = key;
    }
    this.workspaceId = options.workspaceId;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0) {
      throw configurationError('Resumable timeout must be a positive number of milliseconds.');
    }
    this.#maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isFinite(this.#maxResponseBytes) || this.#maxResponseBytes <= 0) {
      throw configurationError('Resumable response limit must be a positive number of bytes.');
    }
    this.#fetch = options.fetch ?? fetch;
    this.#userAgent = options.userAgent ?? 'resumable-sdk/0.0.0';
  }

  get lastRequestId(): string | undefined {
    return this.#lastRequestId;
  }

  withWorkspace(workspaceId: string): ResumableClient {
    return new ResumableClient({
      baseUrl: this.baseUrl,
      ...(this.#apiKey !== undefined ? { apiKey: this.#apiKey } : {}),
      workspaceId,
      timeoutMs: this.#timeoutMs,
      maxResponseBytes: this.#maxResponseBytes,
      fetch: this.#fetch,
      userAgent: this.#userAgent,
    });
  }

  requireWorkspace(): string {
    if (this.workspaceId === undefined || this.workspaceId === '') {
      throw configurationError('A workspace ID is required for this operation.');
    }
    return this.workspaceId;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.#request<T>(path, options);
  }

  async #request<T>(path: string, options: RequestOptions): Promise<T> {
    const method = options.method ?? 'GET';
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const controller = new AbortController();
    let timeoutTriggered = false;
    let externalAborted = false;
    const timeoutMs = options.timeoutMs ?? this.#timeoutMs;
    const onAbort = (): void => {
      externalAborted = true;
      controller.abort(options.signal?.reason);
    };
    if (options.signal?.aborted) throw new ResumableAbortError();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timeoutTriggered = true;
      controller.abort();
    }, timeoutMs);

    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': this.#userAgent,
      ...options.headers,
    };
    if (this.#apiKey !== undefined) headers['authorization'] = `Bearer ${this.#apiKey}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    try {
      let response: Response;
      try {
        response = await this.#fetch(url, {
          method,
          headers,
          signal: controller.signal,
          redirect: 'error',
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        });
      } catch (error) {
        if (externalAborted || options.signal?.aborted) throw new ResumableAbortError();
        if (timeoutTriggered) throw new ResumableTimeoutError(timeoutMs);
        throw new ResumableNetworkError(
          'Resumable request failed before a response was received.',
          {
            cause: error,
          },
        );
      }

      const requestId = response.headers.get('x-request-id') ?? undefined;
      this.#lastRequestId = requestId;

      let text: string;
      try {
        text = await readBoundedBody(response, this.#maxResponseBytes);
      } catch (error) {
        if (externalAborted || options.signal?.aborted) throw new ResumableAbortError();
        if (timeoutTriggered) throw new ResumableTimeoutError(timeoutMs);
        throw error;
      }
      if (timeoutTriggered) throw new ResumableTimeoutError(timeoutMs);

      if (!response.ok) {
        throw new ResumableApiError({
          status: response.status,
          method,
          path,
          requestId,
          body: parseErrorBody(text),
        });
      }
      if (response.status === 204 || text.trim() === '') return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new ResumableProtocolError('Resumable returned malformed JSON.');
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  async healthLive(): Promise<{ status: string }> {
    return this.#request('/health/live', {});
  }

  async healthReady(): Promise<{ status: string; database: string }> {
    return this.#request('/health/ready', {});
  }

  async me(): Promise<MeResponse> {
    return this.#request('/auth/me', {});
  }

  async listWorkflows(): Promise<WorkflowSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows`, {});
  }

  async getWorkflow(workflowId: string): Promise<WorkflowSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows/${workflowId}`, {});
  }

  async createWorkflow(input: { name: string; description?: string }): Promise<WorkflowSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows`, {
      method: 'POST',
      body: input,
    });
  }

  async validateWorkflow(definition: WorkflowDefinition): Promise<ValidationResponse> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows/definitions/validate`, {
      method: 'POST',
      body: { definition },
    });
  }

  async publishWorkflowVersion(
    workflowId: string,
    definition: WorkflowDefinition,
  ): Promise<CreatedWorkflowVersion> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows/${workflowId}/versions`, {
      method: 'POST',
      body: { definition },
    });
  }

  async listWorkflowVersions(workflowId: string): Promise<WorkflowVersionSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows/${workflowId}/versions`, {});
  }

  async getWorkflowVersion(workflowId: string, version: number): Promise<WorkflowVersionDetail> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/workflows/${workflowId}/versions/${version}`,
      {},
    );
  }

  async startRun(workflowId: string, input: CreateRunInput = {}): Promise<CreateRunResult> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/workflows/${workflowId}/runs`, {
      method: 'POST',
      body: input,
    });
  }

  async listRuns(options: RunListOptions = {}): Promise<RunListItem[]> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/runs${queryString({
        limit: options.limit,
        offset: options.offset,
      })}`,
      {},
    );
  }

  async getRun(runId: string): Promise<RunSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}`, {});
  }

  async listTasks(runId: string): Promise<TaskSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/tasks`, {});
  }

  async getTask(runId: string, taskId: string): Promise<TaskDetail> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/tasks/${taskId}`, {});
  }

  async listEvents(runId: string, options: AfterPagination = {}): Promise<ExecutionEventSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/runs/${runId}/events${queryString({
        after: options.after ?? '0',
        limit: options.limit,
      })}`,
      {},
    );
  }

  async cancelRun(runId: string): Promise<RunSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/cancel`, { method: 'POST' });
  }

  async getHistory(runId: string, options: HistoryOptions = {}): Promise<RunHistory> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/runs/${runId}/history${queryString({ limit: options.limit })}`,
      {},
    );
  }

  async getBudget(runId: string): Promise<RunBudgetSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/budget`, {});
  }

  async listBudgetReservations(runId: string, limit?: number): Promise<BudgetReservationSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/runs/${runId}/budget/reservations${queryString({ limit })}`,
      {},
    );
  }

  async listReplays(runId: string, options: ReplayListOptions = {}): Promise<ReplaySummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/runs/${runId}/replays${queryString({ limit: options.limit })}`,
      {},
    );
  }

  async createReplay(runId: string): Promise<ReplaySummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/replays`, { method: 'POST' });
  }

  async getReplay(replayId: string): Promise<RecordedReplay> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/replays/${replayId}`, {});
  }

  async listApprovals(options: ApprovalListOptions = {}): Promise<ApprovalSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(
      `/workspaces/${workspace}/approvals${queryString({
        status: options.status,
        limit: options.limit,
        offset: options.offset,
      })}`,
      {},
    );
  }

  async getApproval(approvalId: string): Promise<ApprovalDetail> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/approvals/${approvalId}`, {});
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision): Promise<ApprovalSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/approvals/${approvalId}/decision`, {
      method: 'POST',
      body: decision,
    });
  }

  async listResolutions(runId: string): Promise<OperatorResolutionSummary[]> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/resolutions`, {});
  }

  async submitResolution(
    runId: string,
    resolution: OperatorResolutionInput,
  ): Promise<OperatorResolutionSummary> {
    const workspace = this.requireWorkspace();
    return this.#request(`/workspaces/${workspace}/runs/${runId}/resolutions`, {
      method: 'POST',
      body: resolution,
    });
  }

  async streamRun(runId: string, options: RunStreamOptions = {}): Promise<RunStreamResult> {
    const workspace = this.requireWorkspace();
    return openRunStream({
      baseUrl: this.baseUrl,
      workspaceId: workspace,
      runId,
      ...(this.#apiKey !== undefined ? { apiKey: this.#apiKey } : {}),
      fetch: this.#fetch,
      userAgent: this.#userAgent,
      maxResponseBytes: this.#maxResponseBytes,
      options,
      onRequestId: (requestId) => {
        this.#lastRequestId = requestId;
      },
    });
  }
}

export function createClient(options: ResumableClientOptions = {}): ResumableClient {
  return new ResumableClient(options);
}
