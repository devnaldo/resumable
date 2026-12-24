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

export interface GeminiProviderOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  limits?: LlmProviderLimits;
  providerName?: string;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function modelPath(model: string): string {
  const withoutPrefix = model.startsWith('models/') ? model.slice('models/'.length) : model;
  return encodeURIComponent(withoutPrefix);
}

function textPart(text: string): Record<string, unknown> {
  return { text };
}

function mapContents(messages: LlmMessage[]): {
  contents: Array<Record<string, unknown>>;
  systemInstruction?: { parts: Array<Record<string, unknown>> };
} {
  const systemTexts: string[] = [];
  const contents: Array<Record<string, unknown>> = [];
  let pendingToolParts: Array<Record<string, unknown>> = [];
  const flushToolParts = (): void => {
    if (pendingToolParts.length === 0) return;
    // Gemini expects the function responses for one model turn in a single
    // user content. Splitting them into separate turns breaks parallel calls.
    contents.push({ role: 'user', parts: pendingToolParts });
    pendingToolParts = [];
  };

  for (const message of messages) {
    if (message.role === 'system') {
      flushToolParts();
      if (message.content !== null) systemTexts.push(message.content);
      continue;
    }
    if (message.role === 'user') {
      flushToolParts();
      contents.push({ role: 'user', parts: [textPart(message.content ?? '')] });
      continue;
    }
    if (message.role === 'assistant') {
      flushToolParts();
      const parts: Array<Record<string, unknown>> = [];
      if (message.content !== null) parts.push(textPart(message.content));
      for (const toolCall of message.toolCalls ?? []) {
        parts.push({
          functionCall: {
            name: toolCall.name,
            args: toolCall.arguments,
            ...(toolCall.id.length > 0 ? { id: toolCall.id } : {}),
          },
        });
      }
      contents.push({ role: 'model', parts });
      continue;
    }
    if (message.role === 'tool') {
      let responseValue: JsonObject;
      if (message.content === null) {
        responseValue = { result: null };
      } else {
        try {
          const parsed: unknown = JSON.parse(message.content);
          responseValue =
            typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
              ? (parsed as JsonObject)
              : { result: parsed as JsonObject };
        } catch {
          responseValue = { result: message.content };
        }
      }
      pendingToolParts.push({
        functionResponse: {
          name: message.toolName ?? 'tool',
          response: responseValue,
          ...(message.toolCallId !== undefined ? { id: message.toolCallId } : {}),
        },
      });
    }
  }
  flushToolParts();
  return {
    contents,
    ...(systemTexts.length > 0
      ? { systemInstruction: { parts: [textPart(systemTexts.join('\n'))] } }
      : {}),
  };
}

function mapToolConfig(choice: LlmRequest['toolChoice']): unknown {
  if (choice === undefined) return undefined;
  if (choice === 'auto') return { functionCallingConfig: { mode: 'AUTO' } };
  if (choice === 'none') return { functionCallingConfig: { mode: 'NONE' } };
  if (choice === 'required') return { functionCallingConfig: { mode: 'ANY' } };
  return {
    functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [choice.name] },
  };
}

function mapFinishReason(value: unknown): LlmFinishReason {
  switch (value) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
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
  const input = usage['promptTokenCount'];
  const output = usage['candidatesTokenCount'];
  const total = usage['totalTokenCount'];
  const inputTokens =
    normalizeTokenCount(input) + normalizeTokenCount(usage['toolUsePromptTokenCount']);
  const outputTokens =
    normalizeTokenCount(output) + normalizeTokenCount(usage['thoughtsTokenCount']);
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

function parseParts(value: unknown): { text: string | null; toolCalls: LlmToolCall[] } {
  if (!Array.isArray(value)) {
    throw new LlmProviderError({
      kind: 'malformed_response',
      message: 'The Gemini provider returned no content parts.',
      retryable: false,
      ambiguous: true,
    });
  }
  const texts: string[] = [];
  const toolCalls: LlmToolCall[] = [];
  value.forEach((part, index) => {
    if (typeof part !== 'object' || part === null) return;
    const record = part as Record<string, unknown>;
    if (typeof record['text'] === 'string') texts.push(record['text']);
    if (typeof record['functionCall'] === 'object' && record['functionCall'] !== null) {
      const call = record['functionCall'] as Record<string, unknown>;
      const name = typeof call['name'] === 'string' ? call['name'] : undefined;
      const args = call['args'];
      if (name === undefined || typeof args !== 'object' || args === null || Array.isArray(args)) {
        throw new LlmProviderError({
          kind: 'malformed_response',
          message: 'The Gemini provider returned a malformed function call.',
          retryable: false,
          ambiguous: true,
        });
      }
      toolCalls.push({
        id: typeof call['id'] === 'string' ? call['id'] : `gemini_tool_${index}`,
        name,
        arguments: args as JsonObject,
      });
    }
  });
  return { text: texts.length > 0 ? texts.join('') : null, toolCalls };
}

export class GeminiProvider implements LlmProvider {
  readonly name: string;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #limits: LlmProviderLimits;

  constructor(options: GeminiProviderOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new LlmProviderError({
        kind: 'provider_not_configured',
        message: 'The Gemini API key is empty.',
        retryable: false,
        ambiguous: false,
      });
    }
    const baseUrl = options.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta';
    assertSafeProviderBaseUrl(baseUrl);
    this.name = options.providerName ?? 'gemini';
    this.#apiKey = options.apiKey;
    this.#baseUrl = baseUrl;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#limits = options.limits ?? DEFAULT_LLM_LIMITS;
  }

  async complete(request: LlmRequest, options: LlmCompleteOptions): Promise<LlmResponse> {
    validateLlmRequest(request, this.#limits);
    const mapped = mapContents(request.messages);
    if (mapped.contents.length === 0) {
      throw new LlmProviderError({
        kind: 'invalid_request',
        message: 'The Gemini request has no conversational contents.',
        retryable: false,
        ambiguous: false,
      });
    }
    const generationConfig: Record<string, unknown> = {};
    if (request.temperature !== undefined) generationConfig['temperature'] = request.temperature;
    if (request.maxOutputTokens !== undefined) {
      generationConfig['maxOutputTokens'] = request.maxOutputTokens;
    }
    if (request.responseFormat?.type === 'json_object') {
      generationConfig['responseMimeType'] = 'application/json';
    } else if (request.responseFormat?.type === 'json_schema') {
      generationConfig['responseMimeType'] = 'application/json';
      generationConfig['responseJsonSchema'] = request.responseFormat.schema;
    }
    const body: Record<string, unknown> = {
      ...mapped,
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };
    if (request.tools !== undefined && request.tools.length > 0) {
      body['tools'] = [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ];
    }
    const toolConfig = mapToolConfig(request.toolChoice);
    if (toolConfig !== undefined) body['toolConfig'] = toolConfig;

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
    const response = await postJson(
      joinUrl(this.#baseUrl, `models/${modelPath(request.model)}:generateContent`),
      serialized,
      {
        headers: {
          'x-goog-api-key': this.#apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
        timeoutMs: options.timeoutMs ?? this.#timeoutMs,
        maxResponseBytes: this.#limits.maxResponseBytes,
      },
    );
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

    if (response.status < 200 || response.status >= 300) {
      throwProviderHttpError(
        'Gemini provider',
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
        message: 'The Gemini provider returned malformed JSON.',
        retryable: false,
        ambiguous: true,
      });
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The Gemini provider returned an unexpected response shape.',
        retryable: false,
        ambiguous: true,
      });
    }
    const root = parsed as Record<string, unknown>;
    const candidates = root['candidates'];
    if (!Array.isArray(candidates) || candidates.length === 0) {
      const feedback =
        typeof root['promptFeedback'] === 'object' && root['promptFeedback'] !== null
          ? (root['promptFeedback'] as Record<string, unknown>)
          : undefined;
      if (typeof feedback?.['blockReason'] === 'string') {
        const blocked: LlmResponse = {
          provider: this.name,
          model: request.model,
          text: null,
          toolCalls: [],
          finishReason: 'content_filter',
          usage: parseUsage(root['usageMetadata']),
          latencyMs,
        };
        validateLlmResponse(blocked, this.#limits);
        return blocked;
      }
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The Gemini provider returned no candidates.',
        retryable: false,
        ambiguous: true,
      });
    }
    const first = candidates[0];
    if (typeof first !== 'object' || first === null) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The Gemini provider returned an unexpected candidate shape.',
        retryable: false,
        ambiguous: true,
      });
    }
    const candidate = first as Record<string, unknown>;
    const content =
      typeof candidate['content'] === 'object' && candidate['content'] !== null
        ? (candidate['content'] as Record<string, unknown>)
        : undefined;
    const parts = parseParts(content?.['parts']);
    if (parts.text === null && parts.toolCalls.length === 0) {
      throw new LlmProviderError({
        kind: 'malformed_response',
        message: 'The Gemini provider returned neither text nor function calls.',
        retryable: false,
        ambiguous: true,
      });
    }
    const result: LlmResponse = {
      provider: this.name,
      model: typeof root['modelVersion'] === 'string' ? root['modelVersion'] : request.model,
      ...(typeof root['responseId'] === 'string' ? { providerRequestId: root['responseId'] } : {}),
      text: parts.text,
      toolCalls: parts.toolCalls,
      finishReason: mapFinishReason(candidate['finishReason']),
      usage: parseUsage(root['usageMetadata']),
      latencyMs,
    };
    validateLlmResponse(result, this.#limits);
    return result;
  }
}
