import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseClient } from '@resumable/database';
import {
  validateWorkflowDefinition,
  type JsonValue,
  type NormalizedWorkflowDefinition,
  type NormalizedWorkflowNode,
} from '@resumable/engine';
import { mapModelResponseOutputs, type LlmResponse, type LlmResponseFormat } from '@resumable/llm';
import { ExecutionConflictError, ExecutionNotFoundError } from './errors.js';
import { redactAndBound } from './history.js';
import type { AuthorizeTransaction } from './types.js';

export type RecordedReplayStatus = 'succeeded' | 'missing_recordings' | 'diverged' | 'failed';

const MAX_REPLAY_MODEL_CALLS = 100;
const MAX_REPLAY_TOOL_CALLS = 100;
const MAX_REPLAY_CHECKPOINTS = 100;
const MAX_REPLAY_RESERVATIONS = 200;

export interface ReplaySummary {
  id: string;
  workspaceId: string;
  sourceRunId: string;
  workflowVersionId: string;
  mode: 'recorded_output';
  status: RecordedReplayStatus;
  digest: string;
  divergence: unknown;
  createdAt: string;
  finishedAt: string;
}

export interface RecordedReplay extends ReplaySummary {
  transcript: unknown;
}

export interface CreateReplayInput {
  workspaceId: string;
  runId: string;
  createdBy: string;
  authorize: AuthorizeTransaction;
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function responseFormatOf(node: NormalizedWorkflowNode): LlmResponseFormat | undefined {
  if (node.type !== 'llm' && node.type !== 'agent') return undefined;
  const format = node.config.responseFormat;
  if (format === undefined || format.type === 'text' || format.type === 'json_object') {
    return format;
  }
  const schema = asRecord(format.schema);
  if (!schema) return undefined;
  return {
    type: 'json_schema',
    name: format.name,
    schema: schema as Record<string, JsonValue>,
    ...(format.strict !== undefined ? { strict: format.strict } : {}),
  };
}

function nodeById(
  definition: NormalizedWorkflowDefinition,
  nodeId: string,
): NormalizedWorkflowNode | undefined {
  return definition.nodes.find((node) => node.id === nodeId);
}

function summary(row: {
  id: string;
  workspace_id: string;
  source_run_id: string;
  workflow_version_id: string;
  mode: 'recorded_output';
  status: RecordedReplayStatus;
  digest: string;
  divergence: unknown;
  created_at: Date;
  finished_at: Date;
}): ReplaySummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sourceRunId: row.source_run_id,
    workflowVersionId: row.workflow_version_id,
    mode: row.mode,
    status: row.status,
    digest: row.digest,
    divergence: redactAndBound(row.divergence, 2_048).value,
    createdAt: iso(row.created_at),
    finishedAt: iso(row.finished_at),
  };
}

/**
 * Reconstructs a run from recorded model/tool outputs. It never invokes a
 * provider or tool, never mutates the source history, and records divergence
 * instead of substituting a fresh result.
 */
export async function createRecordedReplay(
  client: DatabaseClient,
  input: CreateReplayInput,
): Promise<ReplaySummary> {
  return client.db.transaction().execute(async (trx) => {
    await input.authorize(trx);
    const run = await trx
      .selectFrom('workflow_runs')
      .selectAll()
      .where('workspace_id', '=', input.workspaceId)
      .where('id', '=', input.runId)
      .executeTakeFirst();
    if (!run) throw new ExecutionNotFoundError('Run not found.');
    if (run.status === 'pending' || run.status === 'running' || run.status === 'cancel_requested') {
      throw new ExecutionConflictError('Run must be terminal before recorded-output replay.');
    }
    const version = await trx
      .selectFrom('workflow_versions')
      .selectAll()
      .where('id', '=', run.workflow_version_id)
      .executeTakeFirst();
    if (!version) throw new ExecutionNotFoundError('Workflow version not found.');
    const validated = validateWorkflowDefinition(version.definition);
    if (!validated.valid)
      throw new ExecutionConflictError('Stored workflow definition is invalid.');

    const [tasks, modelCalls, toolCalls, agentExecutions, checkpoints, reservations] =
      await Promise.all([
        trx
          .selectFrom('tasks')
          .selectAll()
          .where('workspace_id', '=', input.workspaceId)
          .where('run_id', '=', input.runId)
          .orderBy('created_at', 'asc')
          .execute(),
        trx
          .selectFrom('execution_model_calls')
          .selectAll()
          .where('workspace_id', '=', input.workspaceId)
          .where('run_id', '=', input.runId)
          .orderBy('created_at', 'asc')
          .execute(),
        trx
          .selectFrom('agent_tool_calls')
          .selectAll()
          .where('workspace_id', '=', input.workspaceId)
          .where('run_id', '=', input.runId)
          .orderBy('created_at', 'asc')
          .execute(),
        trx
          .selectFrom('agent_executions')
          .selectAll()
          .where('workspace_id', '=', input.workspaceId)
          .where('run_id', '=', input.runId)
          .orderBy('created_at', 'asc')
          .execute(),
        trx
          .selectFrom('agent_checkpoints')
          .selectAll()
          .where('workspace_id', '=', input.workspaceId)
          .where('run_id', '=', input.runId)
          .orderBy('sequence', 'asc')
          .execute(),
        trx
          .selectFrom('run_budget_reservations')
          .selectAll()
          .where('workspace_id', '=', input.workspaceId)
          .where('run_id', '=', input.runId)
          .orderBy('created_at', 'asc')
          .execute(),
      ]);

    const missing: Array<Record<string, unknown>> = [];
    if (
      modelCalls.length > MAX_REPLAY_MODEL_CALLS ||
      toolCalls.length > MAX_REPLAY_TOOL_CALLS ||
      checkpoints.length > MAX_REPLAY_CHECKPOINTS ||
      reservations.length > MAX_REPLAY_RESERVATIONS
    ) {
      missing.push({
        kind: 'recording',
        reason: 'transcript_truncated',
        modelCalls: modelCalls.length,
        toolCalls: toolCalls.length,
        checkpoints: checkpoints.length,
        reservations: reservations.length,
      });
    }
    for (const call of modelCalls) {
      if (call.status === 'dispatched') {
        missing.push({ kind: 'model_call', callKey: call.call_key, reason: 'not_terminal' });
      } else if (call.status === 'unknown') {
        missing.push({ kind: 'model_call', callKey: call.call_key, reason: 'unknown_outcome' });
      } else if (call.status === 'succeeded' && call.response === null) {
        missing.push({ kind: 'model_call', callKey: call.call_key, reason: 'missing_response' });
      }
    }
    for (const call of toolCalls) {
      if (call.status === 'dispatched') {
        missing.push({ kind: 'tool_call', callKey: call.call_key, reason: 'not_terminal' });
      } else if (call.status === 'unknown') {
        missing.push({ kind: 'tool_call', callKey: call.call_key, reason: 'unknown_outcome' });
      }
    }

    const divergence: Array<Record<string, unknown>> = [];
    if (missing.length === 0) {
      for (const task of tasks) {
        if (task.status !== 'succeeded') continue;
        const node = nodeById(validated.definition, task.node_id);
        if (!node) {
          divergence.push({ taskId: task.id, nodeId: task.node_id, reason: 'node_missing' });
          continue;
        }
        if (node.type === 'llm') {
          const call = [...modelCalls]
            .reverse()
            .find((entry) => entry.task_id === task.id && entry.status === 'succeeded');
          if (!call || call.response === null) {
            divergence.push({
              taskId: task.id,
              nodeId: node.id,
              reason: 'model_recording_missing',
            });
            continue;
          }
          const mapped = mapModelResponseOutputs(
            node.outputs,
            responseFormatOf(node),
            call.response as unknown as LlmResponse,
          );
          if (!mapped.valid || !isDeepStrictEqual(mapped.outputs, task.outputs)) {
            divergence.push({
              taskId: task.id,
              nodeId: node.id,
              reason: mapped.valid ? 'recorded_output_mismatch' : mapped.reason,
              recorded: redactAndBound(task.outputs, 2_048).value,
              reconstructed: mapped.valid ? redactAndBound(mapped.outputs, 2_048).value : null,
            });
          }
        } else if (node.type === 'agent') {
          const execution = agentExecutions.find((entry) => entry.task_id === task.id);
          const final = execution
            ? [...checkpoints]
                .reverse()
                .find(
                  (entry) => entry.agent_execution_id === execution.id && entry.kind === 'final',
                )
            : undefined;
          const finalState = final ? asRecord(final.state) : undefined;
          const finalOutput = finalState ? asRecord(finalState['finalOutput']) : undefined;
          if (!finalOutput || !isDeepStrictEqual(finalOutput, task.outputs)) {
            divergence.push({
              taskId: task.id,
              nodeId: node.id,
              reason: finalOutput ? 'recorded_output_mismatch' : 'agent_final_checkpoint_missing',
              recorded: redactAndBound(task.outputs, 2_048).value,
              reconstructed: finalOutput ? redactAndBound(finalOutput, 2_048).value : null,
            });
          }
        }
      }
    }

    const transcript = {
      schemaVersion: '1',
      mode: 'recorded_output',
      sourceRunId: input.runId,
      workflowVersionId: version.id,
      workflowVersion: version.version,
      workflowDefinitionHash: version.definition_hash,
      sourceRunStatus: run.status,
      modelCalls: modelCalls.slice(0, MAX_REPLAY_MODEL_CALLS).map((call) => ({
        callKey: call.call_key,
        taskId: call.task_id,
        agentExecutionId: call.agent_execution_id,
        iteration: call.iteration,
        provider: call.provider,
        model: call.model,
        status: call.status,
        request: redactAndBound(call.request, 2_048).value,
        response: redactAndBound(call.response, 2_048).value,
        error: redactAndBound(call.error, 2_048).value,
        inputTokens: call.input_tokens,
        outputTokens: call.output_tokens,
        totalTokens: call.total_tokens,
        latencyMs: call.latency_ms,
        providerRequestId: call.provider_request_id,
        createdAt: iso(call.created_at),
        finishedAt: call.finished_at === null ? null : iso(call.finished_at),
      })),
      toolCalls: toolCalls.slice(0, MAX_REPLAY_TOOL_CALLS).map((call) => ({
        callKey: call.call_key,
        taskId: call.task_id,
        agentExecutionId: call.agent_execution_id,
        iteration: call.iteration,
        callIndex: call.call_index,
        toolName: call.tool_name,
        effectSafety: call.effect_safety,
        status: call.status,
        arguments: redactAndBound(call.arguments, 2_048).value,
        result: redactAndBound(call.result, 2_048).value,
        error: redactAndBound(call.error, 2_048).value,
        createdAt: iso(call.created_at),
        finishedAt: call.finished_at === null ? null : iso(call.finished_at),
      })),
      checkpoints: checkpoints.slice(0, MAX_REPLAY_CHECKPOINTS).map((checkpoint) => ({
        agentExecutionId: checkpoint.agent_execution_id,
        sequence: checkpoint.sequence,
        kind: checkpoint.kind,
        state: redactAndBound(checkpoint.state, 2_048).value,
        createdAt: iso(checkpoint.created_at),
      })),
      budgetReservations: reservations.slice(0, MAX_REPLAY_RESERVATIONS).map((reservation) => ({
        reservationKey: reservation.reservation_key,
        kind: reservation.kind,
        status: reservation.status,
        estimatedTokens: reservation.estimated_tokens,
        estimatedCostMicros: reservation.estimated_cost_micros,
        actualTokens: reservation.actual_tokens,
        actualCostMicros: reservation.actual_cost_micros,
        usageSource: reservation.usage_source,
        costSource: reservation.cost_source,
      })),
    };
    const serialized = JSON.stringify(transcript);
    if (Buffer.byteLength(serialized, 'utf8') > 1_048_576) {
      throw new ExecutionConflictError('Recorded replay transcript exceeds the storage limit.');
    }
    const digest = createHash('sha256').update(serialized).digest('hex');
    const status: RecordedReplayStatus =
      missing.length > 0 ? 'missing_recordings' : divergence.length > 0 ? 'diverged' : 'succeeded';
    const divergencePayload =
      missing.length > 0 ? { missing } : divergence.length > 0 ? { divergence } : null;
    const inserted = await trx
      .insertInto('execution_replays')
      .values({
        workspace_id: input.workspaceId,
        source_run_id: input.runId,
        workflow_version_id: version.id,
        mode: 'recorded_output',
        status,
        transcript,
        divergence: divergencePayload,
        digest,
        created_by: input.createdBy,
      })
      .returning([
        'id',
        'workspace_id',
        'source_run_id',
        'workflow_version_id',
        'mode',
        'status',
        'digest',
        'divergence',
        'created_at',
        'finished_at',
      ])
      .executeTakeFirstOrThrow();
    return summary(inserted);
  });
}

export async function listRecordedReplays(
  client: DatabaseClient,
  workspaceId: string,
  runId: string,
  limit = 20,
): Promise<ReplaySummary[]> {
  const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const rows = await client.db
    .selectFrom('execution_replays')
    .select([
      'id',
      'workspace_id',
      'source_run_id',
      'workflow_version_id',
      'mode',
      'status',
      'digest',
      'divergence',
      'created_at',
      'finished_at',
    ])
    .where('workspace_id', '=', workspaceId)
    .where('source_run_id', '=', runId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(boundedLimit)
    .execute();
  return rows.map(summary);
}

export async function getRecordedReplay(
  client: DatabaseClient,
  workspaceId: string,
  replayId: string,
): Promise<RecordedReplay> {
  const row = await client.db
    .selectFrom('execution_replays')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('id', '=', replayId)
    .executeTakeFirst();
  if (!row) throw new ExecutionNotFoundError('Replay not found.');
  return {
    ...summary(row),
    transcript: redactAndBound(row.transcript, 2_048).value,
  };
}
