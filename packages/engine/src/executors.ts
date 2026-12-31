import { setTimeout as wait } from 'node:timers/promises';
import type { JsonValue } from './types.js';
import type { NormalizedWorkflowNode } from './schema.js';

export interface NodeExecutionSuccess {
  kind: 'success';
  outputs: Record<string, JsonValue>;
}

export interface NodeExecutionFailure {
  kind: 'failure';
  retryable: boolean;
  code: string;
  message: string;
  /**
   * False means the executor definitively established that no external effect
   * occurred. Undefined is treated as ambiguous for non-idempotent executors.
   */
  ambiguous?: boolean;
}

export interface ModelCallEstimate {
  inputTokens: number;
  outputTokens: number;
}

export type JournalStartReason =
  | 'duplicate'
  | 'stale_attempt'
  | 'budget_exhausted'
  | 'budget_call_limit'
  | 'pricing_unavailable'
  | 'connection_unavailable'
  | 'connection_changed';

export type JournalStartResult =
  { started: true } | { started: false; reason: JournalStartReason; detail?: string };

export interface ModelCallStartEntry {
  connection?: { id: string; generation: number };
  callKey: string;
  provider: string;
  model: string;
  request: unknown;
  /** Conservative budget estimate; not a provider tokenizer result. */
  estimate?: ModelCallEstimate;
  agentExecutionId?: string;
  iteration?: number;
}

export interface ModelCallUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reported: boolean;
  /** Partial usage can reconcile token counts while retaining the cost estimate. */
  breakdownReported?: false;
}

export interface ModelCallFinishEntry {
  callKey: string;
  status: 'succeeded' | 'failed' | 'unknown';
  response?: unknown;
  providerRequestId?: string;
  usage?: ModelCallUsage;
  latencyMs?: number;
  error?: unknown;
}

/**
 * Durable execution journal supplied to executors. The execution package
 * implements this contract with fenced PostgreSQL writes; the engine and
 * provider packages remain independent of the database.
 */
export interface ModelCallJournal {
  start(entry: ModelCallStartEntry): Promise<JournalStartResult>;
  finish(entry: ModelCallFinishEntry): Promise<void>;
}

export type AgentExecutionStatus =
  'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_outcome';

export interface AgentExecutionInit {
  agentName: string;
  provider: string;
  model: string;
  config: Record<string, JsonValue>;
}

export interface AgentCheckpointInput {
  sequence: number;
  kind: string;
  state: unknown;
  iteration: number;
  modelCalls: number;
  toolCalls: number;
}

export interface AgentExecutionSnapshot {
  id: string;
  status: AgentExecutionStatus;
  sequence: number;
  state: unknown;
  iteration: number;
  modelCalls: number;
  toolCalls: number;
  terminationReason: string | null;
  error: unknown;
  unresolvedModelCall: { callKey: string; provider: string; model: string } | null;
  unresolvedToolCalls: Array<{
    callKey: string;
    toolName: string;
    effectSafety: EffectSafety;
    arguments: unknown;
    iteration: number;
    callIndex: number;
  }>;
}

export interface AgentModelCallStart extends ModelCallStartEntry {
  agentExecutionId: string;
  iteration: number;
}

export interface AgentModelCallComplete extends ModelCallFinishEntry {
  agentExecutionId: string;
  iteration: number;
  checkpoint: AgentCheckpointInput;
}

export interface AgentToolCallStart {
  callKey: string;
  agentExecutionId: string;
  iteration: number;
  callIndex: number;
  toolName: string;
  effectSafety: EffectSafety;
  arguments: unknown;
}

export interface AgentToolCallComplete {
  callKey: string;
  status: 'succeeded' | 'failed' | 'unknown';
  result?: unknown;
  error?: unknown;
  checkpoint: AgentCheckpointInput;
}

export interface AgentExecutionFinish {
  agentExecutionId: string;
  status: Exclude<AgentExecutionStatus, 'running'>;
  reason: string;
  error?: unknown;
  checkpoint?: AgentCheckpointInput;
}

export interface AgentJournal {
  ensureExecution(init: AgentExecutionInit): Promise<AgentExecutionSnapshot>;
  startModelCall(entry: AgentModelCallStart): Promise<JournalStartResult>;
  completeModelCall(entry: AgentModelCallComplete): Promise<void>;
  startToolCall(entry: AgentToolCallStart): Promise<JournalStartResult>;
  completeToolCall(entry: AgentToolCallComplete): Promise<void>;
  finishExecution(entry: AgentExecutionFinish): Promise<void>;
}

export interface NodeExecutionUnknownOutcome {
  kind: 'unknown_outcome';
  code: string;
  message: string;
}

export type NodeExecutionResult =
  NodeExecutionSuccess | NodeExecutionFailure | NodeExecutionUnknownOutcome;

export interface NodeExecutionContext {
  attemptNumber: number;
  signal?: AbortSignal;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  /** Stable key future external executors can pass to idempotent providers. */
  idempotencyKey?: string;
  attemptIdempotencyKey?: string;
  /** Monotonic attempt fence for external reconciliation/diagnostics. */
  fenceToken?: string;
  effectSafety?: EffectSafety;
  workspaceId?: string;
  runId?: string;
  taskId?: string;
  attemptId?: string;
  journal?: ModelCallJournal;
  agentJournal?: AgentJournal;
}

export type EffectSafety = 'pure' | 'idempotent' | 'non_idempotent' | 'unknown';

export interface NodeExecutor {
  effectSafetyFor?(node: NormalizedWorkflowNode): EffectSafety;
  readonly type: NormalizedWorkflowNode['type'];
  readonly effectSafety: EffectSafety;
  /** A standalone model effect must be journaled before provider dispatch. */
  readonly requiresModelJournal?: true;
  execute(
    node: NormalizedWorkflowNode,
    inputs: Record<string, JsonValue>,
    context: NodeExecutionContext,
  ): Promise<NodeExecutionResult>;
}

function baseValue(
  node: NormalizedWorkflowNode,
  inputs: Record<string, JsonValue>,
  attemptNumber: number,
): JsonValue {
  switch (node.type) {
    case 'llm':
      return {
        kind: 'simulated_llm',
        nodeId: node.id,
        model: node.config.model,
        prompt: node.config.prompt,
        attemptNumber,
        inputs,
      };
    case 'tool':
      return {
        kind: 'simulated_tool',
        nodeId: node.id,
        tool: node.config.tool,
        attemptNumber,
        inputs,
      };
    case 'agent':
      return {
        kind: 'simulated_agent',
        nodeId: node.id,
        agent: node.config.agent,
        instructions: node.config.instructions ?? null,
        attemptNumber,
        inputs,
      };
    case 'human_approval':
      return {
        kind: 'simulated_approval',
        nodeId: node.id,
        approved: true,
        instructions: node.config.instructions ?? null,
        attemptNumber,
      };
    case 'transform':
      return {
        kind: 'simulated_transform',
        nodeId: node.id,
        description: node.config.description ?? null,
        attemptNumber,
        inputs,
      };
  }
}

function successOutputs(
  node: NormalizedWorkflowNode,
  inputs: Record<string, JsonValue>,
  attemptNumber: number,
): Record<string, JsonValue> {
  const base = baseValue(node, inputs, attemptNumber);
  const outputs: Record<string, JsonValue> = {};
  for (const output of node.outputs) {
    outputs[output] =
      node.type === 'transform' && Object.prototype.hasOwnProperty.call(inputs, output)
        ? (inputs[output] as JsonValue)
        : base;
  }
  return outputs;
}

function simulationParameters(node: NormalizedWorkflowNode): Record<string, unknown> | undefined {
  if (node.type !== 'tool' || node.config.tool !== '__simulate__') {
    return undefined;
  }
  return node.config.parameters as Record<string, unknown>;
}

async function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  await wait(milliseconds, undefined, { signal });
}

export const builtinExecutors: readonly NodeExecutor[] = [
  {
    type: 'llm',
    effectSafety: 'pure',
    async execute(node, inputs, context) {
      return { kind: 'success', outputs: successOutputs(node, inputs, context.attemptNumber) };
    },
  },
  {
    type: 'tool',
    effectSafety: 'pure',
    async execute(node, inputs, context) {
      const parameters = simulationParameters(node);
      const mode = typeof parameters?.['mode'] === 'string' ? parameters['mode'] : undefined;
      const sleep = context.sleep ?? defaultSleep;
      if (mode === 'delay') {
        const delayMs = Number(parameters?.['delayMs'] ?? 0);
        await sleep(Math.max(0, Math.min(delayMs, 5_000)), context.signal);
      }
      if (mode === 'retryable_failure') {
        return {
          kind: 'failure',
          retryable: true,
          code: 'SIMULATED_RETRYABLE',
          message: 'Simulated retryable failure.',
        };
      }
      if (mode === 'permanent_failure') {
        return {
          kind: 'failure',
          retryable: false,
          code: 'SIMULATED_PERMANENT',
          message: 'Simulated permanent failure.',
        };
      }
      if (mode === 'unknown_outcome') {
        return {
          kind: 'unknown_outcome',
          code: 'SIMULATED_UNKNOWN_OUTCOME',
          message: 'Simulated external effect with unknown outcome.',
        };
      }
      return { kind: 'success', outputs: successOutputs(node, inputs, context.attemptNumber) };
    },
  },
  {
    type: 'agent',
    effectSafety: 'pure',
    async execute(node, inputs, context) {
      return { kind: 'success', outputs: successOutputs(node, inputs, context.attemptNumber) };
    },
  },
  {
    type: 'human_approval',
    effectSafety: 'pure',
    async execute(node, inputs, context) {
      return { kind: 'success', outputs: successOutputs(node, inputs, context.attemptNumber) };
    },
  },
  {
    type: 'transform',
    effectSafety: 'pure',
    async execute(node, inputs, context) {
      return { kind: 'success', outputs: successOutputs(node, inputs, context.attemptNumber) };
    },
  },
];

export class ExecutorRegistry {
  readonly #executors = new Map<NormalizedWorkflowNode['type'], NodeExecutor>();

  constructor(executors: readonly NodeExecutor[] = builtinExecutors) {
    for (const executor of executors) {
      const { type, effectSafety } = executor;
      if (!['pure', 'idempotent', 'non_idempotent', 'unknown'].includes(effectSafety)) {
        throw new TypeError('Executor effect safety classification is required.');
      }
      this.#executors.set(
        type,
        Object.freeze({
          type,
          effectSafety,
          ...(type === 'llm' && executor.requiresModelJournal === true
            ? { requiresModelJournal: true as const }
            : {}),
          execute: executor.execute.bind(executor),
        }),
      );
    }
  }

  get(type: NormalizedWorkflowNode['type']): NodeExecutor | undefined {
    return this.#executors.get(type);
  }

  require(type: NormalizedWorkflowNode['type']): NodeExecutor {
    const executor = this.get(type);
    if (!executor) {
      throw new Error(`No executor registered for node type ${type}`);
    }
    return executor;
  }
}
