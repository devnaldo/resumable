import { assertSafeProviderBaseUrl } from '../base-url.js';
import { LlmProviderError } from '../errors.js';
import { postJson } from '../http.js';
import { throwProviderHttpError } from '../provider-http.js';
import {
  DEFAULT_LLM_LIMITS,
  type JsonObject,
  type LlmCompleteOptions,
  type LlmFinishReason,
  type LlmMessage,
  type LlmProvider,
  type LlmProviderLimits,
  type LlmRequest,
  type LlmResponse,
  type LlmToolCall,
  type LlmUsage,
} from '../types.js';
import { isReportedTokenCount, normalizeTokenCount } from '../usage.js';
import { validateLlmRequest, validateLlmResponse } from '../validation.js';

export interface OpenAiCompatibleProviderOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  limits?: LlmProviderLimits;
  providerName?: string;
  /** Some OpenAI-compatible models require max_completion_tokens. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function mapOpenAiMessage(message: LlmMessage): Record<string, unknown> {
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: message.content,
      ...(message.toolCalls && message.toolCalls.length > 0
        ? {
            tool_calls: message.toolCalls.map((toolCall) => ({
              id: toolCall.id,
              type: 'function',
              function: {
                name: toolCall.name,
                arguments: JSON.stringify(toolCall.arguments),
              },
            })),
          }
        : {}),
    };
  }
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.toolCallId ?? message.toolName ?? 'tool',
      content: message.content ?? '',
    };
  }
  return { role: message.role, content: message.content ?? '' };
}

function mapToolChoice(choice: LlmRequest['toolChoice']): unknown {
  if (choice === undefined) return undefined;
  if (typeof choice === 'string') return choice;
  return { type: 'function', function: { name: choice.name } };
}

function mapResponseFormat(format: LlmRequest['responseFormat']): unknown {
  if (format === undefined || format.type === 'text') return undefined;
  if (format.type === 'json_object') return { type: 'json_object' };
  return {
    type: 'json_schema',
    json_schema: {
      name: format.name,
      schema: format.schema,
      ...(format.strict === true ? { strict: true } : {}),
    },
  };
}

function mapFinishReason(value: unknown): LlmFinishReason {
  switch (value) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'unknown';
  }
}

function parseUsage(value: unknown): LlmUsage {
  if (typeof value !== 'object' || value === null) {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0, reported: false };
  }
  const usage = value as Record<string, unknown>;
  const input = usage['prompt_tokens'];
  const output = usage['completion_tokens'];
  const total = usage['total_tokens'];
  const inputTokens = normalizeTokenCount(input);
  const outputTokens = normalizeTokenCount(output);
  const breakdownReported =
    isReportedTokenCount(input) &&
    isReportedTokenCount(output) &&
    normalizeTokenCount(total) <= inputTokens + outputTokens;
  const reported = breakdownReported || isReportedTokenCount(total);
  return {
    inputTokens,
    outputTokens,
    totalTokens: Math.max(inputTokens + outputTokens, normalizeTokenCount(total)),
    reported,
    ...(reported && !breakdownReported ? { breakdownReported: false as const } : {}),
  };
}

function extractText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((part) =>
        typeof part === 'object' &&
        part !== null &&
        typeof (part as Record<string, unknown>)['text'] === 'string'
          ? ((part as Record<string, unknown>)['text'] as string)
          : '',
      )
      .filter((part) => part.length > 0);
    return parts.length > 0 ? parts.join('') : null;
  }
  return null;
}

function parseToolCalls(value: unknown): LlmToolCall[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new LlmProviderError({
      kind: 'malformed_response',
      message: 'The provider returned malformed tool calls.',
      retryable: false,
      ambiguous: true,
    });
  }
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned malformed tool calls.',
        retryable: false,
        ambiguous: true,
      });
    }
    const call = item as Record<string, unknown>;
    const fn =
      typeof call['function'] === 'object' && call['function'] !== null
        ? (call['function'] as Record<string, unknown>)
        : undefined;
    const name = typeof fn?.['name'] === 'string' ? fn['name'] : undefined;
    const rawArguments = typeof fn?.['arguments'] === 'string' ? fn['arguments'] : '{}';
    if (name === undefined) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned a tool call without a name.',
        retryable: false,
        ambiguous: true,
      });
    }
    let parsedArguments: unknown;
    try {
      parsedArguments = JSON.parse(rawArguments);
    } catch {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned invalid tool-call arguments.',
        retryable: false,
        ambiguous: true,
      });
    }
    if (
      typeof parsedArguments !== 'object' ||
      parsedArguments === null ||
      Array.isArray(parsedArguments)
    ) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned non-object tool-call arguments.',
        retryable: false,
        ambiguous: true,
      });
    }
    const id = typeof call['id'] === 'string' ? call['id'] : `tool_${index}`;
    return { id, name, arguments: parsedArguments as JsonObject };
  });
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #limits: LlmProviderLimits;
  readonly #maxTokensField: 'max_tokens' | 'max_completion_tokens';

  constructor(options: OpenAiCompatibleProviderOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new LlmProviderError({
        kind: 'provider_not_configured',
        message: 'The OpenAI-compatible API key is empty.',
        retryable: false,
        ambiguous: false,
      });
    }
    const baseUrl = options.baseUrl ?? 'https://api.openai.com/v1';
    assertSafeProviderBaseUrl(baseUrl);
    this.name = options.providerName ?? 'openai';
    this.#apiKey = options.apiKey;
    this.#baseUrl = baseUrl;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#limits = options.limits ?? DEFAULT_LLM_LIMITS;
    this.#maxTokensField = options.maxTokensField ?? 'max_completion_tokens';
  }

  async complete(request: LlmRequest, options: LlmCompleteOptions): Promise<LlmResponse> {
    validateLlmRequest(request, this.#limits);
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map(mapOpenAiMessage),
      stream: false,
    };
    if (request.temperature !== undefined) body['temperature'] = request.temperature;
    if (request.maxOutputTokens !== undefined) body[this.#maxTokensField] = request.maxOutputTokens;
    if (request.tools !== undefined && request.tools.length > 0) {
      body['tools'] = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
    }
    const toolChoice = mapToolChoice(request.toolChoice);
    if (toolChoice !== undefined) body['tool_choice'] = toolChoice;
    const responseFormat = mapResponseFormat(request.responseFormat);
    if (responseFormat !== undefined) body['response_format'] = responseFormat;

    const serialized = JSON.stringify(body);
    if (Buffer.byteLength(serialized, 'utf8') > this.#limits.maxRequestBytes) {
      throw new LlmProviderError({
        kind: 'request_too_large',
        message: 'The provider request exceeds the configured byte limit.',
        retryable: false,
        ambiguous: false,
      });
    }

    const startedAt = performance.now();
    const response = await postJson(joinUrl(this.#baseUrl, 'chat/completions'), serialized, {
      headers: {
        authorization: `Bearer ${this.#apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
        ...(options.requestId !== undefined
          ? { 'x-client-request-id': options.requestId.slice(0, 512) }
          : {}),
      },
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      timeoutMs: options.timeoutMs ?? this.#timeoutMs,
      maxResponseBytes: this.#limits.maxResponseBytes,
    });
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

    if (response.status < 200 || response.status >= 300) {
      throwProviderHttpError(
        'OpenAI-compatible provider',
        response.status,
        response.headers,
        response.bodyText,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.bodyText);
    } catch {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned malformed JSON.',
        retryable: false,
        ambiguous: true,
      });
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned an unexpected response shape.',
        retryable: false,
        ambiguous: true,
      });
    }
    const root = parsed as Record<string, unknown>;
    const choices = root['choices'];
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned no choices.',
        retryable: false,
        ambiguous: true,
      });
    }
    const first = choices[0];
    if (typeof first !== 'object' || first === null) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned an unexpected choice shape.',
        retryable: false,
        ambiguous: true,
      });
    }
    const choice = first as Record<string, unknown>;
    const message =
      typeof choice['message'] === 'object' && choice['message'] !== null
        ? (choice['message'] as Record<string, unknown>)
        : undefined;
    if (message === undefined) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned no assistant message.',
        retryable: false,
        ambiguous: true,
      });
    }
    const toolCalls = parseToolCalls(message['tool_calls']);
    const text = extractText(message['content']);
    const refusal = typeof message['refusal'] === 'string' ? message['refusal'] : undefined;
    if (text === null && toolCalls.length === 0 && refusal === undefined) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The provider returned neither text, a refusal, nor tool calls.',
        retryable: false,
        ambiguous: true,
      });
    }
    const result: LlmResponse = {
      provider: this.name,
      model: typeof root['model'] === 'string' ? root['model'] : request.model,
      ...(typeof root['id'] === 'string' ? { providerRequestId: root['id'] } : {}),
      text,
      toolCalls,
      finishReason:
        refusal !== undefined ? 'content_filter' : mapFinishReason(choice['finish_reason']),
      usage: parseUsage(root['usage']),
      latencyMs,
      ...(typeof root['system_fingerprint'] === 'string' || refusal !== undefined
        ? {
            rawMetadata: {
              ...(typeof root['system_fingerprint'] === 'string'
                ? { systemFingerprint: root['system_fingerprint'] }
                : {}),
              ...(refusal !== undefined ? { refusal } : {}),
            },
          }
        : {}),
    };
    validateLlmResponse(result, this.#limits);
    return result;
  }
}
