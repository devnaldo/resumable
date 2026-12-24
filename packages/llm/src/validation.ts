import { runtimeJsonObjectSize } from '@resumable/engine';
import { LlmProviderError } from './errors.js';
import {
  DEFAULT_LLM_LIMITS,
  type LlmProviderLimits,
  type LlmRequest,
  type LlmResponse,
} from './types.js';

function assertJsonStorage(value: unknown, maximumBytes: number, label: string): void {
  const size = runtimeJsonObjectSize(value);
  if (size === undefined || size > maximumBytes) {
    throw new LlmProviderError({
      kind: label === 'request' ? 'request_too_large' : 'response_too_large',
      message: `The LLM ${label} is not a bounded PostgreSQL-compatible JSON value.`,
      retryable: false,
      ambiguous: label === 'response',
    });
  }
}

export function validateLlmRequest(
  request: LlmRequest,
  limits: LlmProviderLimits = DEFAULT_LLM_LIMITS,
): void {
  if (request.model.length === 0 || request.model.length > 200) {
    throw new LlmProviderError({
      kind: 'invalid_request',
      message: 'The model name is invalid.',
      retryable: false,
      ambiguous: false,
    });
  }
  if (request.messages.length === 0 || request.messages.length > limits.maxMessages) {
    throw new LlmProviderError({
      kind: 'invalid_request',
      message: 'The message count is outside the supported limit.',
      retryable: false,
      ambiguous: false,
    });
  }
  if ((request.tools?.length ?? 0) > limits.maxTools) {
    throw new LlmProviderError({
      kind: 'invalid_request',
      message: 'The tool count exceeds the supported limit.',
      retryable: false,
      ambiguous: false,
    });
  }
  if (
    request.maxOutputTokens !== undefined &&
    (request.maxOutputTokens < 1 || request.maxOutputTokens > limits.maxOutputTokens)
  ) {
    throw new LlmProviderError({
      kind: 'invalid_request',
      message: 'The output token limit is outside the supported range.',
      retryable: false,
      ambiguous: false,
    });
  }
  for (const message of request.messages) {
    if (message.content === null && (message.toolCalls?.length ?? 0) === 0) {
      throw new LlmProviderError({
        kind: 'invalid_request',
        message: 'A message has no content or tool calls.',
        retryable: false,
        ambiguous: false,
      });
    }
    for (const toolCall of message.toolCalls ?? []) {
      if (runtimeJsonObjectSize(toolCall.arguments) === undefined) {
        throw new LlmProviderError({
          kind: 'invalid_request',
          message: 'A tool call argument payload is not valid JSON.',
          retryable: false,
          ambiguous: false,
        });
      }
      const size = runtimeJsonObjectSize(toolCall.arguments) ?? 0;
      if (size > limits.maxToolArgumentBytes) {
        throw new LlmProviderError({
          kind: 'request_too_large',
          message: 'A tool call argument payload exceeds the supported limit.',
          retryable: false,
          ambiguous: false,
        });
      }
    }
  }
  assertJsonStorage(request, limits.maxRequestBytes, 'request');
}

export function validateLlmResponse(
  response: LlmResponse,
  limits: LlmProviderLimits = DEFAULT_LLM_LIMITS,
): void {
  if (response.text !== null && response.text.length > limits.maxResponseBytes) {
    throw new LlmProviderError({
      kind: 'response_too_large',
      message: 'The LLM response text exceeds the supported limit.',
      retryable: false,
      ambiguous: true,
    });
  }
  for (const toolCall of response.toolCalls) {
    const size = runtimeJsonObjectSize(toolCall.arguments) ?? 0;
    if (size > limits.maxToolArgumentBytes) {
      throw new LlmProviderError({
        kind: 'response_too_large',
        message: 'A tool call argument payload exceeds the supported limit.',
        retryable: false,
        ambiguous: true,
      });
    }
  }
  assertJsonStorage(response, limits.maxResponseBytes, 'response');
}
