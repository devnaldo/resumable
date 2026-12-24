import {
  validateTaskOutputs,
  type JsonValue,
  type ModelCallJournal,
  type NodeExecutionContext,
  type NodeExecutionResult,
  type NodeExecutor,
  type NormalizedWorkflowNode,
} from '@resumable/engine';
import { LlmProviderError, asLlmProviderError, safeLlmError } from './errors.js';
import { DEFAULT_MODEL_OUTPUT_TOKENS, estimateModelRequestTokens } from './estimate.js';
import { mapModelResponseOutputs } from './output.js';
import type { LlmProviderRegistry } from './registry.js';
import {
  DEFAULT_LLM_LIMITS,
  type LlmProviderLimits,
  type LlmRequest,
  type LlmResponse,
  type LlmUsage,
} from './types.js';
import { validateLlmRequest, validateLlmResponse } from './validation.js';

export interface LlmNodeExecutorOptions {
  registry: LlmProviderRegistry;
  limits?: LlmProviderLimits;
}

function isJsonObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function callKey(node: NormalizedWorkflowNode, context: NodeExecutionContext): string {
  const prefix =
    context.attemptIdempotencyKey ??
    `${context.runId ?? 'run'}:${context.taskId ?? node.id}:${context.attemptNumber}`;
  return `${prefix}:llm`;
}

function buildMessages(
  node: Extract<NormalizedWorkflowNode, { type: 'llm' }>,
  inputs: Record<string, JsonValue>,
): LlmRequest['messages'] {
  const messages: LlmRequest['messages'] = [];
  if (node.config.systemPrompt !== undefined && node.config.systemPrompt.length > 0) {
    messages.push({ role: 'system', content: node.config.systemPrompt });
  }
  const inputText = Object.keys(inputs).length > 0 ? `\n\nInputs:\n${JSON.stringify(inputs)}` : '';
  messages.push({ role: 'user', content: `${node.config.prompt}${inputText}` });
  return messages;
}

function mapResponseFormat(
  format: Extract<NormalizedWorkflowNode, { type: 'llm' }>['config']['responseFormat'],
): LlmRequest['responseFormat'] {
  if (format === undefined || format.type === 'text' || format.type === 'json_object') {
    return format;
  }
  if (!isJsonObject(format.schema)) {
    throw new LlmProviderError({
      kind: 'invalid_request',
      message: 'The structured-output schema must be a JSON object.',
      retryable: false,
      ambiguous: false,
    });
  }
  return {
    type: 'json_schema',
    name: format.name,
    schema: format.schema,
    ...(format.strict !== undefined ? { strict: format.strict } : {}),
  };
}

function buildRequest(
  node: Extract<NormalizedWorkflowNode, { type: 'llm' }>,
  inputs: Record<string, JsonValue>,
  defaultOutputTokens: number,
): LlmRequest {
  const responseFormat = mapResponseFormat(node.config.responseFormat);
  return {
    model: node.config.model,
    messages: buildMessages(node, inputs),
    ...(node.config.temperature !== undefined ? { temperature: node.config.temperature } : {}),
    maxOutputTokens: node.config.maxOutputTokens ?? defaultOutputTokens,
    ...(responseFormat !== undefined ? { responseFormat } : {}),
  };
}

async function finishJournal(
  journal: ModelCallJournal | undefined,
  entry: Parameters<ModelCallJournal['finish']>[0],
): Promise<boolean> {
  if (!journal) return true;
  try {
    await journal.finish(entry);
    return true;
  } catch {
    return false;
  }
}

function usageOf(response: LlmResponse): LlmUsage {
  return response.usage;
}

export class LlmNodeExecutor implements NodeExecutor {
  readonly type = 'llm' as const;
  readonly effectSafety = 'non_idempotent' as const;
  readonly requiresModelJournal = true;
  readonly #registry: LlmProviderRegistry;
  readonly #limits: LlmProviderLimits;

  constructor(options: LlmNodeExecutorOptions) {
    this.#registry = options.registry;
    this.#limits = options.limits ?? DEFAULT_LLM_LIMITS;
  }

  async execute(
    node: NormalizedWorkflowNode,
    inputs: Record<string, JsonValue>,
    context: NodeExecutionContext,
  ): Promise<NodeExecutionResult> {
    if (node.type !== 'llm') {
      return {
        kind: 'failure',
        retryable: false,
        code: 'LLM_NODE_TYPE_MISMATCH',
        message: 'The LLM executor received a non-LLM node.',
        ambiguous: false,
      };
    }
    const { connectionId, provider: providerName } = node.config;
    if (connectionId !== undefined && !context.journal) {
      return {
        kind: 'failure',
        retryable: false,
        code: 'LLM_JOURNAL_UNAVAILABLE',
        ambiguous: false,
        message: 'Managed connections require a durable model-call journal.',
      };
    }
    let provider;
    if (connectionId === undefined) {
      try {
        provider = this.#registry.require(providerName, context.workspaceId);
      } catch (error) {
        const providerError = asLlmProviderError(error);
        return {
          kind: 'failure',
          retryable: false,
          code: 'LLM_PROVIDER_NOT_CONFIGURED',
          ambiguous: false,
          message: providerError.message,
        };
      }
    }
    let request: LlmRequest;
    try {
      request = buildRequest(
        node,
        inputs,
        Math.min(DEFAULT_MODEL_OUTPUT_TOKENS, this.#limits.maxOutputTokens),
      );
      validateLlmRequest(request, this.#limits);
    } catch (error) {
      const providerError = asLlmProviderError(error);
      return {
        kind: 'failure',
        retryable: false,
        code: `LLM_${providerError.kind.toUpperCase()}`,
        message: providerError.message,
        ambiguous: false,
      };
    }

    const key = callKey(node, context);
    if (context.journal) {
      let started: import('@resumable/engine').JournalStartResult;
      try {
        const journal = context.journal;
        ({ provider, started } = await this.#registry.admit(
          providerName,
          context.workspaceId,
          connectionId,
          {
            callKey: key,
            model: request.model,
            request,
            estimate: estimateModelRequestTokens(request),
          },
          (entry) => journal.start(entry),
        ));
      } catch (error) {
        const cause = asLlmProviderError(error);
        if (cause.kind === 'provider_not_configured') {
          return {
            kind: 'failure',
            retryable: false,
            code: 'LLM_PROVIDER_NOT_CONFIGURED',
            ambiguous: false,
            message: cause.message,
          };
        }
        return {
          kind: 'failure',
          retryable: false,
          code: 'LLM_CALL_START_FAILED',
          message: 'The model-call record could not be persisted, so no provider request was sent.',
          ambiguous: false,
        };
      }
      if (!started.started) {
        if (
          started.reason === 'connection_unavailable' ||
          started.reason === 'connection_changed'
        ) {
          return {
            kind: 'failure',
            retryable: false,
            code: 'LLM_CONNECTION_UNAVAILABLE',
            ambiguous: false,
            message:
              'The selected connection changed or became unavailable. Check Connections before running again.',
          };
        }
        if (started.reason === 'budget_exhausted') {
          return {
            kind: 'failure',
            retryable: false,
            code: 'BUDGET_EXHAUSTED',
            message: started.detail ?? 'The run budget cannot admit this model call.',
            ambiguous: false,
          };
        }
        if (started.reason === 'budget_call_limit') {
          return {
            kind: 'failure',
            retryable: false,
            code: 'BUDGET_MODEL_CALL_LIMIT',
            message: started.detail ?? 'The run model-call budget is exhausted.',
            ambiguous: false,
          };
        }
        if (started.reason === 'pricing_unavailable') {
          return {
            kind: 'failure',
            retryable: false,
            code: 'BUDGET_PRICING_UNAVAILABLE',
            message: started.detail ?? 'No active model pricing is configured.',
            ambiguous: false,
          };
        }
        return {
          kind: 'unknown_outcome',
          code: 'LLM_CALL_ALREADY_RECORDED',
          message: 'A model call with this attempt identity already exists; it was not repeated.',
        };
      }
    }

    const startedAt = performance.now();
    let response: LlmResponse;
    try {
      response = await provider!.complete(request, {
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
        ...(context.attemptIdempotencyKey !== undefined
          ? { requestId: context.attemptIdempotencyKey }
          : {}),
      });
      validateLlmResponse(response, this.#limits);
    } catch (error) {
      const providerError = asLlmProviderError(error);
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      const persisted = await finishJournal(context.journal, {
        callKey: key,
        status: providerError.ambiguous ? 'unknown' : 'failed',
        error: safeLlmError(providerError),
        latencyMs,
      });
      if (!persisted) {
        return {
          kind: 'unknown_outcome',
          code: 'LLM_ERROR_NOT_PERSISTED',
          message: 'The provider call failed and its evidence could not be persisted.',
        };
      }
      if (providerError.ambiguous) {
        return {
          kind: 'unknown_outcome',
          code: `LLM_${providerError.kind.toUpperCase()}`,
          message: providerError.message,
        };
      }
      return {
        kind: 'failure',
        retryable: providerError.retryable,
        code: `LLM_${providerError.kind.toUpperCase()}`,
        message: providerError.message,
        ambiguous: false,
      };
    }

    const persisted = await finishJournal(context.journal, {
      callKey: key,
      status: 'succeeded',
      response,
      usage: usageOf(response),
      latencyMs: response.latencyMs,
      ...(response.providerRequestId !== undefined
        ? { providerRequestId: response.providerRequestId }
        : {}),
    });
    if (!persisted) {
      return {
        kind: 'unknown_outcome',
        code: 'LLM_RESPONSE_NOT_PERSISTED',
        message: 'The provider response was received but could not be persisted.',
      };
    }

    if (response.finishReason === 'content_filter') {
      return {
        kind: 'failure',
        retryable: false,
        code: 'LLM_CONTENT_FILTERED',
        message: 'The provider filtered or refused the model output.',
        ambiguous: true,
      };
    }
    if (response.finishReason === 'length') {
      return {
        kind: 'failure',
        retryable: false,
        code: 'LLM_OUTPUT_TRUNCATED',
        message: 'The provider stopped before completing the model output.',
        ambiguous: true,
      };
    }

    const mapped = mapModelResponseOutputs(node.outputs, request.responseFormat, response);
    if (!mapped.valid) {
      return {
        kind: 'failure',
        retryable: false,
        code: 'INVALID_MODEL_OUTPUT',
        message: 'The provider response could not be mapped to the declared node outputs.',
        ambiguous: true,
      };
    }
    const validation = validateTaskOutputs(node, mapped.outputs);
    if (!validation.valid) {
      return {
        kind: 'failure',
        retryable: false,
        code: 'INVALID_MODEL_OUTPUT',
        message: 'The provider response did not satisfy the declared task outputs.',
        ambiguous: true,
      };
    }
    return { kind: 'success', outputs: validation.outputs };
  }
}
