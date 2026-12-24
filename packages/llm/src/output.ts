import type { JsonValue } from '@resumable/engine';
import type { LlmResponse, LlmResponseFormat } from './types.js';

export type MappedModelOutputs =
  { valid: true; outputs: Record<string, JsonValue> } | { valid: false; reason: string };

function isJsonObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStructured(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Maps a normalized model response to declared node output names. It does not
 * validate the outputs against a workflow node; the caller must do that.
 */
export function mapModelResponseOutputs(
  outputNames: readonly string[],
  responseFormat: LlmResponseFormat | undefined,
  response: LlmResponse,
): MappedModelOutputs {
  const wantsJson =
    responseFormat?.type === 'json_object' || responseFormat?.type === 'json_schema';
  const structured = wantsJson ? parseStructured(response.text) : undefined;
  if (wantsJson && structured === undefined) {
    return { valid: false, reason: 'The structured model response is not valid JSON.' };
  }
  const metadata: Record<string, JsonValue> = {
    provider: response.provider,
    model: response.model,
    text: response.text,
    toolCalls: response.toolCalls as unknown as JsonValue,
    finishReason: response.finishReason,
    usage: response.usage as unknown as JsonValue,
    latencyMs: response.latencyMs,
    ...(response.providerRequestId !== undefined
      ? { providerRequestId: response.providerRequestId }
      : {}),
    ...(response.rawMetadata !== undefined ? { rawMetadata: response.rawMetadata } : {}),
  };
  const outputs: Record<string, JsonValue> = {};
  for (const output of outputNames) {
    if (Object.prototype.hasOwnProperty.call(metadata, output)) {
      outputs[output] = metadata[output] as JsonValue;
      continue;
    }
    if (isJsonObject(structured) && Object.prototype.hasOwnProperty.call(structured, output)) {
      outputs[output] = structured[output] as JsonValue;
      continue;
    }
    if (outputNames.length === 1) {
      outputs[output] = structured !== undefined ? (structured as JsonValue) : response.text;
      continue;
    }
    return { valid: false, reason: 'The model response does not contain every declared output.' };
  }
  if (
    response.toolCalls.length > 0 &&
    !Object.prototype.hasOwnProperty.call(outputs, 'toolCalls')
  ) {
    return { valid: false, reason: 'The model returned tool calls without a toolCalls output.' };
  }
  return { valid: true, outputs };
}
