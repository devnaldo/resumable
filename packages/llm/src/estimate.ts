import type { LlmRequest } from './types.js';

export const DEFAULT_MODEL_OUTPUT_TOKENS = 1_024;

/**
 * Conservative byte-based estimate for budget admission. It is deliberately
 * not presented as a provider tokenizer result; actual usage replaces it when
 * the provider reports usage.
 */
export function estimateModelRequestTokens(request: LlmRequest): {
  inputTokens: number;
  outputTokens: number;
} {
  const serialized = JSON.stringify({
    messages: request.messages,
    tools: request.tools ?? [],
    responseFormat: request.responseFormat ?? null,
  });
  const inputTokens = Math.max(1, Math.ceil(Buffer.byteLength(serialized, 'utf8') / 4) + 16);
  const outputTokens = Math.max(1, request.maxOutputTokens ?? DEFAULT_MODEL_OUTPUT_TOKENS);
  return { inputTokens, outputTokens };
}
