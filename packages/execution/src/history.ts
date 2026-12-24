import type { DatabaseClient } from '@resumable/database';
import { ExecutionNotFoundError } from './errors.js';
import { ExecutionStore } from './store.js';

const SENSITIVE_KEY =
  /^(authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|api[_-]?key|x-api-key|access[_-]?token|refresh[_-]?token|bearer|credential|credentials|token)$/i;

const MAX_STRING_LENGTH = 8_192;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 100;
const MAX_DEPTH = 8;

export interface RedactionResult {
  value: unknown;
  redacted: boolean;
  truncated: boolean;
}

/** Redact common credential-bearing keys and bound untrusted stored JSON. */
export function redactAndBound(
  value: unknown,
  maxStringLength = MAX_STRING_LENGTH,
): RedactionResult {
  let redacted = false;
  let truncated = false;
  const seen = new WeakSet<object>();
  const visit = (input: unknown, depth: number): unknown => {
    if (depth > MAX_DEPTH) {
      truncated = true;
      return '[TRUNCATED]';
    }
    if (typeof input === 'string') {
      if (input.length > maxStringLength) {
        truncated = true;
        return input.slice(0, maxStringLength);
      }
      return input;
    }
    if (
      input === null ||
      typeof input === 'number' ||
      typeof input === 'boolean' ||
      typeof input === 'undefined'
    ) {
      return input;
    }
    if (typeof input !== 'object') {
      truncated = true;
      return '[UNSUPPORTED]';
    }
    if (seen.has(input)) {
      truncated = true;
      return '[CYCLE]';
    }
    seen.add(input);
    if (Array.isArray(input)) {
      if (input.length > MAX_ARRAY_ITEMS) truncated = true;
      return input.slice(0, MAX_ARRAY_ITEMS).map((entry) => visit(entry, depth + 1));
    }
    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length > MAX_OBJECT_KEYS) truncated = true;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, MAX_OBJECT_KEYS)) {
      if (SENSITIVE_KEY.test(key)) {
        result[key] = '[REDACTED]';
        redacted = true;
      } else {
        result[key] = visit(entry, depth + 1);
      }
    }
    return result;
  };
  return { value: visit(value, 0), redacted, truncated };
}

export interface RunHistory {
  run: {
    id: string;
    workspaceId: string;
    workflowId: string;
    workflowVersionId: string;
    status: string;
    input: unknown;
    output: unknown;
    error: unknown;
    createdAt: string;
    finishedAt: string | null;
  };
  tasks: Array<Record<string, unknown>>;
  attempts: Array<Record<string, unknown>>;
  modelCalls: Array<Record<string, unknown>>;
  agentExecutions: Array<Record<string, unknown>>;
  checkpoints: Array<Record<string, unknown>>;
  toolCalls: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  budget: unknown;
  reservations: unknown[];
  timeline: Array<{ kind: string; id: string; createdAt: string }>;
  bounded: { limit: number; truncated: boolean };
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null): string | null {
  return value === null ? null : iso(value);
}

export async function getRunHistory(
  client: DatabaseClient,
  workspaceId: string,
  runId: string,
  limit = 100,
): Promise<RunHistory> {
  const boundedLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
  const run = await client.db
    .selectFrom('workflow_runs')
    .select([
      'id',
      'workspace_id',
      'workflow_id',
      'workflow_version_id',
      'status',
      'input',
      'output',
      'error',
      'created_at',
      'finished_at',
    ])
    .where('workspace_id', '=', workspaceId)
    .where('id', '=', runId)
    .executeTakeFirst();
  if (!run) throw new ExecutionNotFoundError('Run not found.');

  const store = new ExecutionStore(client);
  const [
    tasks,
    attempts,
    modelCalls,
    agentExecutions,
    checkpoints,
    toolCalls,
    events,
    budget,
    reservations,
  ] = await Promise.all([
    client.db
      .selectFrom('tasks')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .limit(boundedLimit + 1)
      .execute(),
    client.db
      .selectFrom('task_attempts')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('started_at', 'asc')
      .limit(boundedLimit + 1)
      .execute(),
    client.db
      .selectFrom('execution_model_calls')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .limit(boundedLimit + 1)
      .execute(),
    client.db
      .selectFrom('agent_executions')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .limit(boundedLimit + 1)
      .execute(),
    client.db
      .selectFrom('agent_checkpoints')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('sequence', 'asc')
      .limit(boundedLimit + 1)
      .execute(),
    client.db
      .selectFrom('agent_tool_calls')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('created_at', 'asc')
      .limit(boundedLimit + 1)
      .execute(),
    client.db
      .selectFrom('execution_events')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('run_id', '=', runId)
      .orderBy('id', 'asc')
      .limit(Math.min(500, boundedLimit * 5) + 1)
      .execute(),
    store.getRunBudget(workspaceId, runId),
    store.listBudgetReservations(workspaceId, runId, boundedLimit),
  ]);

  let truncated =
    tasks.length > boundedLimit ||
    attempts.length > boundedLimit ||
    modelCalls.length > boundedLimit ||
    agentExecutions.length > boundedLimit ||
    checkpoints.length > boundedLimit ||
    toolCalls.length > boundedLimit;
  const eventLimit = Math.min(500, boundedLimit * 5);
  if (events.length > eventLimit) truncated = true;

  const modelCallViews = modelCalls.slice(0, boundedLimit).map((call) => {
    const request = redactAndBound(call.request);
    const response = redactAndBound(call.response);
    const error = redactAndBound(call.error);
    if (request.redacted || response.redacted || error.redacted) truncated = true;
    return {
      id: call.id,
      taskId: call.task_id,
      attemptId: call.attempt_id,
      agentExecutionId: call.agent_execution_id,
      iteration: call.iteration,
      callKey: call.call_key,
      provider: call.provider,
      ...(call.provider_connection_id === null
        ? {}
        : {
            connectionId: call.provider_connection_id,
            credentialGeneration: call.provider_credential_generation,
          }),
      model: call.model,
      status: call.status,
      request: request.value,
      response: response.value,
      error: error.value,
      inputTokens: call.input_tokens,
      outputTokens: call.output_tokens,
      totalTokens: call.total_tokens,
      latencyMs: call.latency_ms,
      providerRequestId: call.provider_request_id,
      createdAt: iso(call.created_at),
      finishedAt: isoOrNull(call.finished_at),
      sensitive: true,
    };
  });
  const toolCallViews = toolCalls.slice(0, boundedLimit).map((call) => {
    const args = redactAndBound(call.arguments);
    const result = redactAndBound(call.result);
    const error = redactAndBound(call.error);
    if (args.redacted || result.redacted || error.redacted) truncated = true;
    return {
      id: call.id,
      agentExecutionId: call.agent_execution_id,
      iteration: call.iteration,
      callIndex: call.call_index,
      callKey: call.call_key,
      toolName: call.tool_name,
      effectSafety: call.effect_safety,
      status: call.status,
      arguments: args.value,
      result: result.value,
      error: error.value,
      createdAt: iso(call.created_at),
      finishedAt: isoOrNull(call.finished_at),
      sensitive: true,
    };
  });
  const checkpointViews = checkpoints.slice(0, boundedLimit).map((checkpoint) => {
    const state = redactAndBound(checkpoint.state);
    if (state.redacted) truncated = true;
    return {
      id: checkpoint.id,
      agentExecutionId: checkpoint.agent_execution_id,
      sequence: checkpoint.sequence,
      kind: checkpoint.kind,
      state: state.value,
      createdAt: iso(checkpoint.created_at),
      sensitive: true,
    };
  });
  const eventViews = events.slice(0, eventLimit).map((event) => {
    const payload = redactAndBound(event.payload);
    if (payload.redacted) truncated = true;
    return {
      id: event.id,
      taskId: event.task_id,
      attemptId: event.attempt_id,
      type: event.type,
      payload: payload.value,
      createdAt: iso(event.created_at),
    };
  });

  const timeline = [
    ...modelCallViews.map((call) => ({
      kind: 'model_call',
      id: call.id,
      createdAt: call.createdAt,
    })),
    ...toolCallViews.map((call) => ({
      kind: 'tool_call',
      id: call.id,
      createdAt: call.createdAt,
    })),
    ...checkpointViews.map((checkpoint) => ({
      kind: 'checkpoint',
      id: checkpoint.id,
      createdAt: checkpoint.createdAt,
    })),
    ...eventViews.map((event) => ({
      kind: 'event',
      id: event.id,
      createdAt: event.createdAt,
    })),
  ].sort((left, right) =>
    left.createdAt === right.createdAt
      ? `${left.kind}:${left.id}`.localeCompare(`${right.kind}:${right.id}`)
      : left.createdAt.localeCompare(right.createdAt),
  );

  return {
    run: {
      id: run.id,
      workspaceId: run.workspace_id,
      workflowId: run.workflow_id,
      workflowVersionId: run.workflow_version_id,
      status: run.status,
      input: redactAndBound(run.input).value,
      output: redactAndBound(run.output).value,
      error: redactAndBound(run.error).value,
      createdAt: iso(run.created_at),
      finishedAt: isoOrNull(run.finished_at),
    },
    tasks: tasks.slice(0, boundedLimit).map((task) => ({
      id: task.id,
      nodeId: task.node_id,
      nodeType: task.node_type,
      status: task.status,
      attemptCount: task.attempt_count,
      maxAttempts: task.max_attempts,
      effectSafety: task.effect_safety,
      outputs: redactAndBound(task.outputs).value,
      error: redactAndBound(task.error).value,
      createdAt: iso(task.created_at),
      finishedAt: isoOrNull(task.finished_at),
    })),
    attempts: attempts.slice(0, boundedLimit).map((attempt) => ({
      id: attempt.id,
      taskId: attempt.task_id,
      attemptNumber: attempt.attempt_number,
      workerId: attempt.worker_id,
      state: attempt.state,
      effectSafety: attempt.effect_safety,
      fenceToken: attempt.fence_token,
      startedAt: iso(attempt.started_at),
      finishedAt: isoOrNull(attempt.finished_at),
      result: redactAndBound(attempt.result).value,
      error: redactAndBound(attempt.error).value,
    })),
    modelCalls: modelCallViews,
    agentExecutions: agentExecutions.slice(0, boundedLimit).map((execution) => ({
      id: execution.id,
      taskId: execution.task_id,
      agentName: execution.agent_name,
      provider: execution.provider,
      model: execution.model,
      status: execution.status,
      iteration: execution.iteration,
      modelCalls: execution.model_calls,
      toolCalls: execution.tool_calls,
      terminationReason: execution.termination_reason,
      error: redactAndBound(execution.error).value,
      createdAt: iso(execution.created_at),
      finishedAt: isoOrNull(execution.finished_at),
    })),
    checkpoints: checkpointViews,
    toolCalls: toolCallViews,
    events: eventViews,
    budget,
    reservations,
    timeline,
    bounded: { limit: boundedLimit, truncated },
  };
}
