import {
  runtimeJsonObjectSize,
  validateTaskOutputs,
  type JsonValue,
  type NodeExecutionContext,
  type NodeExecutionResult,
  type NodeExecutor,
  type NormalizedWorkflowNode,
} from '@resumable/engine';
import {
  asLlmProviderError,
  DEFAULT_MODEL_OUTPUT_TOKENS,
  estimateModelRequestTokens,
  LlmProviderRegistry,
  mapModelResponseOutputs,
  safeLlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type LlmResponseFormat,
  type LlmToolCall,
} from '@resumable/llm';
import { validateToolArguments, validateToolOutput, isJsonObject } from './schema.js';
import type { AgentToolRegistry } from './tools.js';
import type {
  AgentResponseSummary,
  AgentState,
  AgentTool,
  AgentToolResult,
  JsonObject,
} from './types.js';
import type { AgentExecutionSnapshot } from '@resumable/engine';

export interface AgentFaultInjection {
  /** Test-only deterministic crash point after model-call admission, before the provider call. */
  afterModelCallAdmission?: (callKey: string) => void | Promise<void>;
  /** Test-only deterministic crash point after the model checkpoint commits. */
  afterModelCheckpoint?: (state: AgentState) => void | Promise<void>;
  /** Test-only deterministic crash point after tool execution but before checkpoint commit. */
  afterToolExecution?: (toolName: string, result: AgentToolResult) => void | Promise<void>;
}

export interface AgentNodeExecutorOptions {
  providers: LlmProviderRegistry;
  tools: AgentToolRegistry;
  maxOutputTokens?: number;
  maxToolArgumentBytes?: number;
  maxToolResultBytes?: number;
  faults?: AgentFaultInjection;
}

type AgentNode = Extract<NormalizedWorkflowNode, { type: 'agent' }>;

const DEFAULT_MAX_TOOL_BYTES = 65_536;

function summaryOf(response: LlmResponse): AgentResponseSummary {
  return {
    provider: response.provider,
    model: response.model,
    finishReason: response.finishReason,
    usage: response.usage,
    latencyMs: response.latencyMs,
    ...(response.providerRequestId !== undefined
      ? { providerRequestId: response.providerRequestId }
      : {}),
    ...(response.rawMetadata !== undefined ? { rawMetadata: response.rawMetadata } : {}),
  };
}

function responseFromState(state: AgentState): LlmResponse | undefined {
  const assistant = [...state.messages].reverse().find((message) => message.role === 'assistant');
  const summary = state.lastResponse;
  if (!assistant || !summary) return undefined;
  return {
    provider: summary.provider,
    model: summary.model,
    text: assistant.content,
    toolCalls: assistant.toolCalls ?? [],
    finishReason: summary.finishReason,
    usage: summary.usage,
    latencyMs: summary.latencyMs,
    ...(summary.providerRequestId !== undefined
      ? { providerRequestId: summary.providerRequestId }
      : {}),
    ...(summary.rawMetadata !== undefined ? { rawMetadata: summary.rawMetadata } : {}),
  };
}

function initialState(node: AgentNode, inputs: Record<string, JsonValue>): AgentState {
  const instructions = [node.config.instructions, node.config.systemPrompt]
    .filter((value): value is string => value !== undefined && value.length > 0)
    .join('\n\n');
  const system = instructions.length
    ? `You are ${node.config.agent}.\n\n${instructions}`
    : `You are ${node.config.agent}, a durable AI agent.`;
  const inputText = Object.keys(inputs).length > 0 ? JSON.stringify(inputs) : 'Begin the task.';
  return {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `Inputs:\n${inputText}` },
    ],
    iteration: 0,
    modelCalls: 0,
    toolCalls: 0,
    pendingToolCalls: [],
    toolCallOffset: 0,
  };
}

function parseState(value: unknown): AgentState | undefined {
  if (!isJsonObject(value)) return undefined;
  const messages = value['messages'];
  const iteration = value['iteration'];
  const modelCalls = value['modelCalls'];
  const toolCalls = value['toolCalls'];
  const pendingToolCalls = value['pendingToolCalls'];
  const toolCallOffset = value['toolCallOffset'];
  if (
    !Array.isArray(messages) ||
    typeof iteration !== 'number' ||
    typeof modelCalls !== 'number' ||
    typeof toolCalls !== 'number' ||
    !Array.isArray(pendingToolCalls) ||
    (toolCallOffset !== undefined && typeof toolCallOffset !== 'number')
  ) {
    return undefined;
  }
  return {
    ...(value as unknown as AgentState),
    toolCallOffset: typeof toolCallOffset === 'number' ? toolCallOffset : 0,
  };
}

function responseFormatOf(node: AgentNode): LlmResponseFormat | undefined {
  const format = node.config.responseFormat;
  if (format === undefined || format.type === 'text' || format.type === 'json_object') {
    return format;
  }
  if (!isJsonObject(format.schema)) return undefined;
  return {
    type: 'json_schema',
    name: format.name,
    schema: format.schema,
    ...(format.strict !== undefined ? { strict: format.strict } : {}),
  };
}

function requestOf(
  node: AgentNode,
  state: AgentState,
  allowedTools: readonly AgentTool[],
  maxOutputTokens: number,
): LlmRequest {
  const tools = allowedTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
  const responseFormat = allowedTools.length === 0 ? responseFormatOf(node) : undefined;
  return {
    model: node.config.model,
    messages: state.messages,
    maxOutputTokens,
    ...(tools.length > 0 ? { tools, toolChoice: 'auto' as const } : {}),
    ...(responseFormat !== undefined ? { responseFormat } : {}),
  };
}

function toolCallKey(
  agentExecutionId: string,
  iteration: number,
  callIndex: number,
  toolCall: LlmToolCall,
): string {
  return `${agentExecutionId}:${iteration}:${callIndex}:${toolCall.id}`;
}

function toolMessage(toolCall: LlmToolCall, content: JsonObject): LlmMessage {
  return {
    role: 'tool',
    content: JSON.stringify(content),
    toolCallId: toolCall.id,
    toolName: toolCall.name,
  };
}

function toolErrorContent(result: {
  code: string;
  message: string;
  retryable?: boolean;
  ambiguous?: boolean;
}): JsonObject {
  return {
    ok: false,
    code: result.code,
    message: result.message,
    ...(result.retryable !== undefined ? { retryable: result.retryable } : {}),
    ...(result.ambiguous !== undefined ? { ambiguous: result.ambiguous } : {}),
  };
}

function toolSuccessContent(result: JsonValue): JsonObject {
  return { ok: true, result };
}

function failure(
  code: string,
  message: string,
  retryable = false,
  ambiguous = false,
): NodeExecutionResult {
  return { kind: 'failure', code, message, retryable, ambiguous };
}

async function finishWithoutCheckpoint(
  journal: import('@resumable/engine').AgentJournal,
  agentExecutionId: string,
  status: 'failed' | 'unknown_outcome',
  reason: string,
): Promise<void> {
  try {
    await journal.finishExecution({ agentExecutionId, status, reason });
  } catch {
    // The task completion path still records the attempt outcome.
  }
}

export class AgentNodeExecutor implements NodeExecutor {
  readonly type = 'agent' as const;
  readonly effectSafety = 'idempotent' as const;
  readonly #providers: LlmProviderRegistry;
  readonly #tools: AgentToolRegistry;
  readonly #maxOutputTokens: number;
  readonly #maxToolArgumentBytes: number;
  readonly #maxToolResultBytes: number;
  readonly #faults: AgentFaultInjection | undefined;

  constructor(options: AgentNodeExecutorOptions) {
    this.#providers = options.providers;
    this.#tools = options.tools;
    this.#maxOutputTokens = Math.min(
      DEFAULT_MODEL_OUTPUT_TOKENS,
      options.maxOutputTokens ?? DEFAULT_MODEL_OUTPUT_TOKENS,
    );
    this.#maxToolArgumentBytes = options.maxToolArgumentBytes ?? DEFAULT_MAX_TOOL_BYTES;
    this.#maxToolResultBytes = options.maxToolResultBytes ?? DEFAULT_MAX_TOOL_BYTES;
    this.#faults = options.faults;
  }

  async execute(
    node: NormalizedWorkflowNode,
    inputs: Record<string, JsonValue>,
    context: NodeExecutionContext,
  ): Promise<NodeExecutionResult> {
    if (node.type !== 'agent') {
      return failure('AGENT_NODE_TYPE_MISMATCH', 'The agent executor received a non-agent node.');
    }
    const journal = context.agentJournal;
    if (!journal) {
      return failure(
        'AGENT_JOURNAL_UNAVAILABLE',
        'Agent execution requires a durable journal.',
        false,
        false,
      );
    }
    const { provider: providerName, connectionId } = node.config;
    if (connectionId === undefined) {
      try {
        this.#providers.require(providerName, context.workspaceId);
      } catch (error) {
        const providerError = asLlmProviderError(error);
        return failure(`AGENT_${providerError.kind.toUpperCase()}`, providerError.message);
      }
    }
    const allowed = this.#tools.allowlist(node.config.tools);
    if ('missing' in allowed) {
      return failure(
        'AGENT_TOOL_NOT_CONFIGURED',
        `Agent tool "${allowed.missing}" is not configured.`,
      );
    }

    let execution: AgentExecutionSnapshot;
    try {
      execution = await journal.ensureExecution({
        agentName: node.config.agent,
        provider: providerName,
        model: node.config.model,
        config: node.config as unknown as Record<string, JsonValue>,
      });
    } catch {
      return failure(
        'AGENT_JOURNAL_UNAVAILABLE',
        'Agent state could not be established.',
        true,
        false,
      );
    }

    if (execution.status !== 'running') {
      if (execution.status === 'unknown_outcome') {
        return {
          kind: 'unknown_outcome',
          code: 'AGENT_PREVIOUSLY_UNKNOWN',
          message: 'The agent execution previously ended with an unknown outcome.',
        };
      }
      if (execution.status === 'failed' || execution.status === 'cancelled') {
        return failure(
          execution.status === 'cancelled' ? 'AGENT_CANCELLED' : 'AGENT_PREVIOUSLY_FAILED',
          execution.terminationReason ?? 'The agent execution previously ended.',
        );
      }
      const state = parseState(execution.state);
      if (!state) {
        return failure('AGENT_FINAL_STATE_MISSING', 'The completed agent state is unavailable.');
      }
      // A completed checkpoint already contains the outputs mapped by its original execution.
      if (state.finalOutput !== undefined) {
        const validation = validateTaskOutputs(node, state.finalOutput);
        return validation.valid
          ? { kind: 'success', outputs: validation.outputs }
          : failure('AGENT_OUTPUT_MAPPING', 'The completed agent output is invalid.');
      }
      const response = responseFromState(state);
      if (!response) {
        return failure('AGENT_FINAL_STATE_MISSING', 'The completed agent response is unavailable.');
      }
      const mapped = mapModelResponseOutputs(
        node.outputs,
        node.config.tools.length === 0 ? responseFormatOf(node) : undefined,
        response,
      );
      if (!mapped.valid) {
        return failure('AGENT_OUTPUT_MAPPING', mapped.reason);
      }
      const validation = validateTaskOutputs(node, mapped.outputs);
      return validation.valid
        ? { kind: 'success', outputs: validation.outputs }
        : failure('AGENT_OUTPUT_MAPPING', 'The completed agent output is invalid.');
    }

    if (execution.unresolvedModelCall) {
      await finishWithoutCheckpoint(
        journal,
        execution.id,
        'unknown_outcome',
        'UNRESOLVED_MODEL_CALL',
      );
      return {
        kind: 'unknown_outcome',
        code: 'AGENT_UNRESOLVED_MODEL_CALL',
        message: 'A previous model call has no recorded response and was not repeated.',
      };
    }
    const unsafeTool = execution.unresolvedToolCalls.find(
      (call) => call.effectSafety === 'non_idempotent' || call.effectSafety === 'unknown',
    );
    if (unsafeTool) {
      await finishWithoutCheckpoint(
        journal,
        execution.id,
        'unknown_outcome',
        'UNRESOLVED_TOOL_EFFECT',
      );
      return {
        kind: 'unknown_outcome',
        code: 'AGENT_UNRESOLVED_TOOL_EFFECT',
        message: 'A previous unsafe tool call has no recorded outcome and was not repeated.',
      };
    }

    let state = parseState(execution.state) ?? initialState(node, inputs);
    let sequence = execution.sequence;
    const deadlineAt = performance.now() + node.config.maxDurationSeconds * 1000;
    const controller = new AbortController();
    let deadlineExceeded = false;
    let externallyAborted = false;
    const externalSignal = context.signal;
    const onExternalAbort = (): void => {
      externallyAborted = true;
      controller.abort(externalSignal?.reason ?? new Error('Agent interrupted'));
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    if (externalSignal?.aborted) onExternalAbort();
    const timer = setTimeout(
      () => {
        deadlineExceeded = true;
        controller.abort(new Error('Agent duration exceeded'));
      },
      Math.max(1, node.config.maxDurationSeconds * 1000),
    );

    const finish = async (
      status: 'succeeded' | 'failed' | 'unknown_outcome',
      reason: string,
      nextState: AgentState | undefined,
      error?: unknown,
    ): Promise<boolean> => {
      try {
        await journal.finishExecution({
          agentExecutionId: execution.id,
          status,
          reason,
          ...(error !== undefined ? { error } : {}),
          ...(nextState !== undefined
            ? {
                checkpoint: {
                  sequence: ++sequence,
                  kind: status === 'succeeded' ? 'final' : 'agent_terminated',
                  state: nextState,
                  iteration: nextState.iteration,
                  modelCalls: nextState.modelCalls,
                  toolCalls: nextState.toolCalls,
                },
              }
            : {}),
        });
        return true;
      } catch {
        return false;
      }
    };

    const fail = async (
      code: string,
      message: string,
      nextState: AgentState | undefined,
      ambiguous = false,
    ): Promise<NodeExecutionResult> => {
      await finish('failed', code, nextState);
      return failure(code, message, false, ambiguous);
    };

    const unknown = async (
      code: string,
      message: string,
      nextState: AgentState | undefined,
    ): Promise<NodeExecutionResult> => {
      await finish('unknown_outcome', code, nextState);
      return { kind: 'unknown_outcome', code, message };
    };

    try {
      for (;;) {
        if (externallyAborted) {
          return failure(
            'AGENT_INTERRUPTED',
            'The agent was interrupted by worker shutdown or lease loss.',
            true,
          );
        }
        if (deadlineExceeded || performance.now() >= deadlineAt) {
          return fail(
            'AGENT_DURATION_EXCEEDED',
            'The agent exceeded its configured duration.',
            state,
          );
        }

        if (state.pendingToolCalls.length > 0) {
          if (externallyAborted) {
            return failure(
              'AGENT_INTERRUPTED',
              'The agent was interrupted by worker shutdown or lease loss.',
              true,
            );
          }
          if (deadlineExceeded || performance.now() >= deadlineAt) {
            return fail(
              'AGENT_DURATION_EXCEEDED',
              'The agent exceeded its configured duration.',
              state,
            );
          }
          if (state.toolCalls >= node.config.maxToolCalls) {
            return fail('AGENT_MAX_TOOL_CALLS', 'The agent exhausted its tool-call limit.', state);
          }
          const callIndex = state.toolCallOffset;
          const toolCall = state.pendingToolCalls[0];
          if (!toolCall) continue;
          const callKey = toolCallKey(execution.id, state.iteration, callIndex, toolCall);
          const configuredTool = allowed.tools.find((tool) => tool.name === toolCall.name);
          const existing = execution.unresolvedToolCalls.find((call) => call.callKey === callKey);
          let toolArguments: JsonObject | undefined;
          let validationError: string | undefined;
          if (!configuredTool) {
            validationError = 'The model requested a tool that is not authorized for this agent.';
          } else {
            const validation = validateToolArguments(
              configuredTool.parameters,
              toolCall.arguments,
              this.#maxToolArgumentBytes,
            );
            if (validation.valid) toolArguments = validation.value;
            else validationError = validation.message;
          }
          const effectSafety = configuredTool?.effectSafety ?? 'pure';
          const storedArguments = isJsonObject(toolCall.arguments)
            ? toolCall.arguments
            : { value: toolCall.arguments };
          if (!existing) {
            const started = await journal.startToolCall({
              callKey,
              agentExecutionId: execution.id,
              iteration: state.iteration,
              callIndex,
              toolName: toolCall.name,
              effectSafety,
              arguments: storedArguments,
            });
            if (!started.started) {
              if (started.reason === 'budget_call_limit') {
                return fail(
                  'AGENT_BUDGET_TOOL_CALL_LIMIT',
                  started.detail ?? 'The run tool-call budget is exhausted.',
                  state,
                );
              }
              return unknown(
                started.reason === 'duplicate'
                  ? 'AGENT_TOOL_CALL_DUPLICATE'
                  : 'AGENT_TOOL_CALL_START_REJECTED',
                'The tool call could not be admitted under this attempt.',
                state,
              );
            }
          }

          let result: AgentToolResult;
          if (validationError !== undefined || !configuredTool || !toolArguments) {
            result = {
              kind: 'failure',
              retryable: false,
              code: configuredTool ? 'AGENT_TOOL_INVALID_ARGUMENTS' : 'AGENT_TOOL_NOT_ALLOWED',
              message: validationError ?? 'The tool request is invalid.',
            };
          } else {
            try {
              result = await configuredTool.execute(toolArguments, {
                signal: controller.signal,
                idempotencyKey: callKey,
                callKey,
                iteration: state.iteration,
                callIndex,
              });
            } catch {
              if (externallyAborted) {
                return failure(
                  'AGENT_INTERRUPTED',
                  'The agent was interrupted during a tool call.',
                  true,
                );
              }
              result = {
                kind: 'unknown_outcome',
                code: 'AGENT_TOOL_THREW',
                message: 'The tool threw without a definitive outcome.',
              };
            }
          }

          if (externallyAborted) {
            return failure(
              'AGENT_INTERRUPTED',
              'The agent was interrupted during a tool call.',
              true,
            );
          }
          await this.#faults?.afterToolExecution?.(toolCall.name, result);
          if (result.kind === 'success') {
            const resultSize = runtimeJsonObjectSize(result.result);
            const outputError =
              resultSize === undefined || resultSize > this.#maxToolResultBytes
                ? 'The tool result is not a bounded JSON value.'
                : configuredTool?.outputSchema !== undefined
                  ? validateToolOutput(
                      configuredTool.outputSchema,
                      result.result,
                      this.#maxToolResultBytes,
                    )
                  : undefined;
            if (outputError !== undefined) {
              result = {
                kind: 'failure',
                retryable: false,
                code: 'AGENT_TOOL_RESULT_INVALID',
                message: outputError,
                ambiguous: effectSafety === 'non_idempotent' || effectSafety === 'unknown',
              };
            }
          }
          if (deadlineExceeded) {
            await journal
              .completeToolCall({
                callKey,
                status: 'unknown',
                error: { code: 'AGENT_DURATION_EXCEEDED' },
                checkpoint: {
                  sequence: ++sequence,
                  kind: 'agent_terminated',
                  state,
                  iteration: state.iteration,
                  modelCalls: state.modelCalls,
                  toolCalls: state.toolCalls,
                },
              })
              .catch(() => undefined);
            return unknown(
              'AGENT_DURATION_EXCEEDED',
              'The agent exceeded its configured duration.',
              state,
            );
          }

          if (result.kind === 'unknown_outcome') {
            await journal
              .completeToolCall({
                callKey,
                status: 'unknown',
                error: { code: result.code, message: result.message },
                checkpoint: {
                  sequence: ++sequence,
                  kind: 'tool_unknown',
                  state,
                  iteration: state.iteration,
                  modelCalls: state.modelCalls,
                  toolCalls: state.toolCalls,
                },
              })
              .catch(() => undefined);
            return unknown(result.code, result.message, state);
          }
          if (result.kind === 'failure' && result.ambiguous) {
            await journal
              .completeToolCall({
                callKey,
                status: 'unknown',
                error: { code: result.code, message: result.message },
                checkpoint: {
                  sequence: ++sequence,
                  kind: 'tool_unknown',
                  state,
                  iteration: state.iteration,
                  modelCalls: state.modelCalls,
                  toolCalls: state.toolCalls,
                },
              })
              .catch(() => undefined);
            return unknown(result.code, result.message, state);
          }

          const nextState: AgentState = {
            ...state,
            messages: [
              ...state.messages,
              toolMessage(
                toolCall,
                result.kind === 'success'
                  ? toolSuccessContent(result.result)
                  : toolErrorContent(result),
              ),
            ],
            toolCalls: state.toolCalls + 1,
            pendingToolCalls: state.pendingToolCalls.slice(1),
            toolCallOffset: callIndex + 1,
          };
          const completed = await journal
            .completeToolCall({
              callKey,
              status: result.kind === 'success' ? 'succeeded' : 'failed',
              ...(result.kind === 'success'
                ? { result: result.result }
                : {
                    error: {
                      code: result.code,
                      message: result.message,
                      retryable: result.retryable,
                    },
                  }),
              checkpoint: {
                sequence: ++sequence,
                kind: 'tool_result',
                state: nextState,
                iteration: nextState.iteration,
                modelCalls: nextState.modelCalls,
                toolCalls: nextState.toolCalls,
              },
            })
            .then(() => true)
            .catch(() => false);
          if (!completed) {
            return unknown(
              'AGENT_TOOL_RESULT_NOT_PERSISTED',
              'The tool result could not be persisted.',
              nextState,
            );
          }
          state = nextState;
          if (externallyAborted) {
            return failure(
              'AGENT_INTERRUPTED',
              'The agent was interrupted after a tool result.',
              true,
            );
          }
          continue;
        }

        if (state.messages.at(-1)?.role === 'assistant') {
          const response = responseFromState(state);
          if (!response) {
            return fail(
              'AGENT_FINAL_STATE_MISSING',
              'The final agent response is unavailable.',
              state,
            );
          }
          if (response.finishReason === 'content_filter') {
            return fail('AGENT_CONTENT_FILTERED', 'The provider filtered the model output.', state);
          }
          if (response.finishReason === 'length') {
            return fail('AGENT_OUTPUT_TRUNCATED', 'The model output was truncated.', state);
          }
          const mapped = mapModelResponseOutputs(node.outputs, responseFormatOf(node), response);
          if (!mapped.valid) {
            return fail('AGENT_OUTPUT_MAPPING', mapped.reason, state);
          }
          const validation = validateTaskOutputs(node, mapped.outputs);
          if (!validation.valid) {
            return fail('AGENT_OUTPUT_MAPPING', 'The final agent output is invalid.', state);
          }
          const finalState: AgentState = { ...state, finalOutput: validation.outputs };
          const finished = await finish('succeeded', 'final_answer', finalState);
          if (!finished) {
            return failure(
              'AGENT_FINISH_NOT_PERSISTED',
              'The final agent result could not be persisted and will be retried.',
              true,
              false,
            );
          }
          return { kind: 'success', outputs: validation.outputs };
        }

        const nextIteration = state.iteration + 1;
        if (nextIteration > node.config.maxIterations) {
          return fail('AGENT_MAX_ITERATIONS', 'The agent exhausted its iteration limit.', state);
        }
        if (state.modelCalls >= node.config.maxModelCalls) {
          return fail('AGENT_MAX_MODEL_CALLS', 'The agent exhausted its model-call limit.', state);
        }
        const request = requestOf(node, state, allowed.tools, this.#maxOutputTokens);
        const requestSize = runtimeJsonObjectSize(request);
        if (requestSize === undefined || requestSize > node.config.maxContextBytes) {
          return fail(
            'AGENT_CONTEXT_LIMIT',
            'The agent context exceeds its configured limit.',
            state,
          );
        }
        const callKey = `${execution.id}:model:${nextIteration}:${context.attemptId ?? 'attempt'}`;
        let provider: LlmProvider;
        let started: import('@resumable/engine').JournalStartResult;
        try {
          ({ provider, started } = await this.#providers.admit<
            import('@resumable/engine').AgentModelCallStart
          >(
            providerName,
            context.workspaceId,
            connectionId,
            {
              callKey,
              model: request.model,
              request,
              estimate: estimateModelRequestTokens(request),
              agentExecutionId: execution.id,
              iteration: nextIteration,
            },
            (entry) => journal.startModelCall(entry),
          ));
        } catch (error) {
          const cause = asLlmProviderError(error);
          if (cause.kind === 'provider_not_configured') {
            return fail('AGENT_PROVIDER_NOT_CONFIGURED', cause.message, state);
          }
          return failure(
            'AGENT_MODEL_CALL_START_FAILED',
            'The model call could not be admitted.',
            true,
            false,
          );
        }
        if (!started.started) {
          if (
            started.reason === 'connection_unavailable' ||
            started.reason === 'connection_changed'
          ) {
            return fail(
              'AGENT_CONNECTION_UNAVAILABLE',
              'The selected connection changed or became unavailable. Check Connections before running again.',
              state,
            );
          }
          if (started.reason === 'budget_exhausted') {
            return fail(
              'AGENT_BUDGET_EXHAUSTED',
              started.detail ?? 'The run budget cannot admit this model call.',
              state,
            );
          }
          if (started.reason === 'budget_call_limit') {
            return fail(
              'AGENT_BUDGET_MODEL_CALL_LIMIT',
              started.detail ?? 'The run model-call budget is exhausted.',
              state,
            );
          }
          if (started.reason === 'pricing_unavailable') {
            return fail(
              'AGENT_BUDGET_PRICING_UNAVAILABLE',
              started.detail ?? 'No active model pricing is configured.',
              state,
            );
          }
          return unknown(
            started.reason === 'duplicate'
              ? 'AGENT_MODEL_CALL_DUPLICATE'
              : 'AGENT_MODEL_CALL_START_REJECTED',
            'The model call could not be admitted under this attempt.',
            state,
          );
        }
        await this.#faults?.afterModelCallAdmission?.(callKey);

        const startedAt = performance.now();
        let response: LlmResponse;
        try {
          response = await provider.complete(request, {
            signal: controller.signal,
            requestId: callKey,
          });
        } catch (error) {
          if (externallyAborted) {
            return failure(
              'AGENT_INTERRUPTED',
              'The agent was interrupted by worker shutdown or lease loss.',
              true,
            );
          }
          const providerError = asLlmProviderError(error);
          const errorSnapshot = safeLlmError(providerError);
          const persisted = await journal
            .completeModelCall({
              callKey,
              status: providerError.ambiguous ? 'unknown' : 'failed',
              error: errorSnapshot,
              latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
              agentExecutionId: execution.id,
              iteration: nextIteration,
              checkpoint: {
                sequence: ++sequence,
                kind: 'model_error',
                state,
                iteration: state.iteration,
                modelCalls: state.modelCalls,
                toolCalls: state.toolCalls,
              },
            })
            .then(() => true)
            .catch(() => false);
          if (!persisted) {
            return unknown(
              'AGENT_MODEL_ERROR_NOT_PERSISTED',
              'The model-call error could not be persisted.',
              state,
            );
          }
          if (providerError.ambiguous || deadlineExceeded) {
            return unknown(
              deadlineExceeded
                ? 'AGENT_DURATION_EXCEEDED'
                : `AGENT_${providerError.kind.toUpperCase()}`,
              deadlineExceeded
                ? 'The agent exceeded its configured duration.'
                : providerError.message,
              state,
            );
          }
          return fail(`AGENT_${providerError.kind.toUpperCase()}`, providerError.message, state);
        }

        const nextState: AgentState = {
          ...state,
          messages: [
            ...state.messages,
            {
              role: 'assistant',
              content: response.text,
              ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
            },
          ],
          iteration: nextIteration,
          modelCalls: state.modelCalls + 1,
          pendingToolCalls: response.toolCalls,
          toolCallOffset: 0,
          lastResponse: summaryOf(response),
        };
        const persisted = await journal
          .completeModelCall({
            callKey,
            status: 'succeeded',
            response,
            usage: response.usage,
            latencyMs: response.latencyMs,
            ...(response.providerRequestId !== undefined
              ? { providerRequestId: response.providerRequestId }
              : {}),
            agentExecutionId: execution.id,
            iteration: nextIteration,
            checkpoint: {
              sequence: ++sequence,
              kind: 'model_response',
              state: nextState,
              iteration: nextState.iteration,
              modelCalls: nextState.modelCalls,
              toolCalls: nextState.toolCalls,
            },
          })
          .then(() => true)
          .catch(() => false);
        if (!persisted) {
          return unknown(
            'AGENT_MODEL_RESPONSE_NOT_PERSISTED',
            'The model response could not be persisted.',
            state,
          );
        }
        await this.#faults?.afterModelCheckpoint?.(nextState);
        if (externallyAborted) {
          return failure(
            'AGENT_INTERRUPTED',
            'The agent was interrupted after a model response.',
            true,
          );
        }
        if (deadlineExceeded) {
          return fail(
            'AGENT_DURATION_EXCEEDED',
            'The agent exceeded its configured duration.',
            nextState,
          );
        }
        state = nextState;
      }
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
