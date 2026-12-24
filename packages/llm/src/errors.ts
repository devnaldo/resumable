import type { JsonObject } from './types.js';

export type LlmProviderErrorKind =
  | 'authentication'
  | 'invalid_request'
  | 'not_found'
  | 'rate_limit'
  | 'server'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'malformed_response'
  | 'response_too_large'
  | 'request_too_large'
  | 'provider_not_configured'
  | 'unknown';

export interface LlmProviderErrorOptions {
  kind: LlmProviderErrorKind;
  message: string;
  retryable: boolean;
  ambiguous: boolean;
  statusCode?: number;
  providerCode?: string;
  retryAfterMs?: number;
  requestId?: string;
}

export class LlmProviderError extends Error {
  readonly kind: LlmProviderErrorKind;
  readonly retryable: boolean;
  readonly ambiguous: boolean;
  readonly statusCode: number | undefined;
  readonly providerCode: string | undefined;
  readonly retryAfterMs: number | undefined;
  readonly requestId: string | undefined;

  constructor(options: LlmProviderErrorOptions) {
    super(options.message);
    this.name = 'LlmProviderError';
    this.kind = options.kind;
    this.retryable = options.retryable;
    this.ambiguous = options.ambiguous;
    this.statusCode = options.statusCode;
    this.providerCode = options.providerCode;
    this.retryAfterMs = options.retryAfterMs;
    this.requestId = options.requestId;
  }
}

export function asLlmProviderError(error: unknown): LlmProviderError {
  if (error instanceof LlmProviderError) return error;
  return new LlmProviderError({
    kind: 'unknown',
    message: 'The LLM provider call ended ambiguously.',
    retryable: false,
    ambiguous: true,
  });
}

function safeText(value: string, maximum = 200): string {
  return value.replace(/[\0\p{Surrogate}]/gu, '').slice(0, maximum);
}

/** A JSON-safe error snapshot; never includes headers, keys, or raw bodies. */
export function safeLlmError(error: LlmProviderError): JsonObject {
  return {
    kind: error.kind,
    message: safeText(error.message, 512),
    retryable: error.retryable,
    ambiguous: error.ambiguous,
    ...(error.statusCode !== undefined ? { statusCode: error.statusCode } : {}),
    ...(error.providerCode !== undefined ? { providerCode: safeText(error.providerCode) } : {}),
    ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    ...(error.requestId !== undefined ? { requestId: safeText(error.requestId) } : {}),
  };
}
