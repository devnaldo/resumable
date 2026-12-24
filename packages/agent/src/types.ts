import type { AgentJournal, EffectSafety, JsonValue } from '@resumable/engine';
import type {
  LlmFinishReason,
  LlmMessage,
  LlmToolCall,
  LlmToolDefinition,
  LlmUsage,
} from '@resumable/llm';

export type JsonObject = { [key: string]: JsonValue };

export interface AgentResponseSummary {
  provider: string;
  model: string;
  providerRequestId?: string;
  finishReason: LlmFinishReason;
  usage: LlmUsage;
  latencyMs: number;
  rawMetadata?: Record<string, JsonValue>;
}

export interface AgentState {
  messages: LlmMessage[];
  iteration: number;
  modelCalls: number;
  toolCalls: number;
  pendingToolCalls: LlmToolCall[];
  /** Original index of the first pending tool call in this model turn. */
  toolCallOffset: number;
  lastResponse?: AgentResponseSummary;
  finalOutput?: Record<string, JsonValue>;
}

export interface AgentToolContext {
  signal?: AbortSignal;
  idempotencyKey: string;
  callKey: string;
  iteration: number;
  callIndex: number;
}

export interface AgentToolSuccess {
  kind: 'success';
  result: JsonValue;
}

export interface AgentToolFailure {
  kind: 'failure';
  retryable: boolean;
  code: string;
  message: string;
  ambiguous?: boolean;
}

export interface AgentToolUnknownOutcome {
  kind: 'unknown_outcome';
  code: string;
  message: string;
}

export type AgentToolResult = AgentToolSuccess | AgentToolFailure | AgentToolUnknownOutcome;

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonObject;
  /** Optional schema for the successful `result` JSON value. */
  readonly outputSchema?: JsonObject;
  readonly effectSafety: EffectSafety;
  execute(arguments_: JsonObject, context: AgentToolContext): Promise<AgentToolResult>;
}

export interface AgentExecutionContext {
  journal: AgentJournal;
  signal?: AbortSignal;
}

export type AgentToolDefinition = LlmToolDefinition;
