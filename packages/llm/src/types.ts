import type { JsonValue } from '@resumable/engine';

export type JsonObject = { [key: string]: JsonValue };

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool';

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: JsonObject;
}

export interface LlmMessage {
  role: LlmRole;
  content: string | null;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: LlmToolCall[];
}

export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: JsonObject;
}

export type LlmToolChoice = 'auto' | 'none' | 'required' | { name: string };

export type LlmResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | { type: 'json_schema'; name: string; schema: JsonObject; strict?: boolean };

export interface LlmRequest {
  model: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  toolChoice?: LlmToolChoice;
  responseFormat?: LlmResponseFormat;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reported: boolean;
  breakdownReported?: false;
}

export type LlmFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'unknown';

export interface LlmResponse {
  provider: string;
  model: string;
  providerRequestId?: string;
  text: string | null;
  toolCalls: LlmToolCall[];
  finishReason: LlmFinishReason;
  usage: LlmUsage;
  latencyMs: number;
  rawMetadata?: JsonObject;
}

export interface LlmCompleteOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** OpenAI-compatible client request correlation; not an idempotency key. */
  requestId?: string;
}

export interface LlmProvider {
  readonly name: string;
  complete(request: LlmRequest, options: LlmCompleteOptions): Promise<LlmResponse>;
}

export interface LlmProviderLimits {
  maxRequestBytes: number;
  maxResponseBytes: number;
  maxMessages: number;
  maxTools: number;
  maxToolArgumentBytes: number;
  maxOutputTokens: number;
}

export const DEFAULT_LLM_LIMITS: LlmProviderLimits = {
  // The execution model-call record stores the normalized request/response in
  // JSONB with a 131,072-byte ceiling; keep provider payloads below it.
  maxRequestBytes: 120_000,
  maxResponseBytes: 120_000,
  maxMessages: 100,
  maxTools: 32,
  maxToolArgumentBytes: 65_536,
  maxOutputTokens: 200_000,
};
