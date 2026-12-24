import type { JsonValue, WorkflowValidationIssue } from './types.js';
import type { NormalizedWorkflowDefinition, NormalizedWorkflowNode } from './schema.js';
import { MAX_JSON_DEPTH } from './constants.js';
import { parseNodeInputReference } from './references.js';

const utf8 = new TextEncoder();

export const RUN_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancel_requested',
  'cancelled',
  'needs_attention',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const TASK_STATUSES = [
  'pending',
  'ready',
  'running',
  'retry_wait',
  'succeeded',
  'failed',
  'cancelled',
  'unknown_outcome',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const ATTEMPT_STATUSES = [
  'running',
  'succeeded',
  'failed',
  'expired',
  'cancelled',
  'unknown_outcome',
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'needs_attention',
]);

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'unknown_outcome',
]);

export const TERMINAL_ATTEMPT_STATUSES: ReadonlySet<AttemptStatus> = new Set([
  'succeeded',
  'failed',
  'expired',
  'cancelled',
  'unknown_outcome',
]);

const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  pending: ['running', 'cancel_requested', 'cancelled', 'failed'],
  running: ['succeeded', 'failed', 'cancel_requested', 'needs_attention'],
  cancel_requested: ['cancelled', 'failed', 'needs_attention'],
  succeeded: [],
  failed: [],
  cancelled: [],
  needs_attention: [],
};

const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['ready', 'cancelled'],
  ready: ['running', 'cancelled'],
  running: ['succeeded', 'retry_wait', 'failed', 'cancelled', 'unknown_outcome'],
  retry_wait: ['running', 'cancelled'],
  succeeded: [],
  failed: [],
  cancelled: [],
  unknown_outcome: [],
};

const ATTEMPT_TRANSITIONS: Readonly<Record<AttemptStatus, readonly AttemptStatus[]>> = {
  running: ['succeeded', 'failed', 'expired', 'cancelled', 'unknown_outcome'],
  succeeded: [],
  failed: [],
  expired: [],
  cancelled: [],
  unknown_outcome: [],
};

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export function canTransitionAttempt(from: AttemptStatus, to: AttemptStatus): boolean {
  return ATTEMPT_TRANSITIONS[from].includes(to);
}

export const MAX_RUN_INPUT_BYTES = 65_536;
export const MAX_TASK_OUTPUT_BYTES = 65_536;
const MAX_RUNTIME_STORAGE_BYTES = 131_072;

export interface RunInputValidationSuccess {
  valid: true;
  input: Record<string, JsonValue>;
}

export interface RunInputValidationFailure {
  valid: false;
  issues: WorkflowValidationIssue[];
}

export type RunInputValidationResult = RunInputValidationSuccess | RunInputValidationFailure;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function matchesInputType(type: string, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'json':
      return value !== undefined;
    default:
      return false;
  }
}

function serializedJson(value: unknown): string | undefined {
  const stack = [{ value, depth: 0 }];
  let entries = 0;
  let textBytes = 0;
  let expandedNumbers = 0;
  while (stack.length > 0) {
    const { value: current, depth } = stack.pop()!;
    if (depth > MAX_JSON_DEPTH || ++entries > MAX_RUN_INPUT_BYTES) return undefined;
    if (typeof current === 'string') {
      if (current.length > MAX_RUN_INPUT_BYTES || !isJsonText(current)) return undefined;
      textBytes += utf8.encode(current).byteLength;
      if (textBytes > MAX_RUN_INPUT_BYTES) return undefined;
      continue;
    }
    if (current === null || typeof current === 'boolean') continue;
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) return undefined;
      const compact = String(current);
      const exponent = compact.indexOf('e');
      // JSONB expands exponent notation into decimal. The absolute exponent
      // plus decimal punctuation is a conservative bound on the added bytes.
      if (exponent !== -1) expandedNumbers += Math.abs(Number(compact.slice(exponent + 1))) + 2;
      if (expandedNumbers > MAX_RUNTIME_STORAGE_BYTES) return undefined;
      continue;
    }
    if (Array.isArray(current)) {
      if (current.length + entries + stack.length > MAX_RUN_INPUT_BYTES) return undefined;
      const descriptors = Object.getOwnPropertyDescriptors(current);
      for (let i = 0; i < current.length; i++) {
        const descriptor = descriptors[i];
        if (!descriptor || !('value' in descriptor)) return undefined;
        stack.push({ value: descriptor.value, depth: depth + 1 });
      }
      if (Object.hasOwn(current, 'toJSON') || Object.getPrototypeOf(current) !== Array.prototype) {
        return undefined;
      }
      continue;
    }
    if (isPlainObject(current)) {
      const fields = Object.entries(Object.getOwnPropertyDescriptors(current));
      if (fields.length + entries + stack.length > MAX_RUN_INPUT_BYTES) return undefined;
      for (const [key, descriptor] of fields) {
        if (
          key === '__proto__' ||
          key.length > MAX_RUN_INPUT_BYTES ||
          !isJsonText(key) ||
          !descriptor.enumerable ||
          !('value' in descriptor)
        )
          return undefined;
        textBytes += utf8.encode(key).byteLength;
        if (textBytes > MAX_RUN_INPUT_BYTES) return undefined;
        stack.push({ value: descriptor.value, depth: depth + 1 });
      }
      continue;
    }
    return undefined;
  }
  const json = JSON.stringify(value);
  // At most one extra space per structural comma/colon in JSONB text.
  return json !== undefined &&
    utf8.encode(json).byteLength + entries * 2 + expandedNumbers <= MAX_RUNTIME_STORAGE_BYTES
    ? json
    : undefined;
}

function isJsonText(value: string): boolean {
  return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
}

/** Size of a bounded JSON object suitable for PostgreSQL, or undefined if invalid. */
export function runtimeJsonObjectSize(value: unknown): number | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const serialized = serializedJson(value);
    return serialized === undefined ? undefined : utf8.encode(serialized).byteLength;
  } catch {
    return undefined;
  }
}

export function validateRunInput(
  definition: NormalizedWorkflowDefinition,
  input: unknown,
): RunInputValidationResult {
  if (input !== undefined && !isPlainObject(input)) {
    return { valid: false, issues: [{ path: ['input'], message: 'Run input must be an object.' }] };
  }

  const candidate = input ?? {};
  if (!isPlainObject(candidate)) {
    return { valid: false, issues: [{ path: ['input'], message: 'Run input must be an object.' }] };
  }

  const inputSize = runtimeJsonObjectSize(candidate);
  if (inputSize === undefined) {
    return {
      valid: false,
      issues: [{ path: ['input'], message: 'Run input must contain JSON values only.' }],
    };
  }
  if (inputSize > MAX_RUN_INPUT_BYTES) {
    return {
      valid: false,
      issues: [{ path: ['input'], message: 'Run input exceeds the size limit.' }],
    };
  }

  const definedNames = new Set(definition.inputs.map((entry) => entry.name));
  const issues: WorkflowValidationIssue[] = [];
  const normalized: Record<string, JsonValue> = {};

  for (const key of Object.keys(candidate)) {
    if (!definedNames.has(key)) {
      issues.push({ path: ['input'], message: 'Run input contains an unknown field.' });
      break;
    }
  }

  definition.inputs.forEach((entry, index) => {
    const present = Object.prototype.hasOwnProperty.call(candidate, entry.name);
    let value: unknown;

    if (present) {
      value = candidate[entry.name];
    } else if (entry.default !== undefined) {
      value = entry.default;
    } else if (entry.required) {
      issues.push({ path: ['input', entry.name], message: 'Required run input is missing.' });
      return;
    } else {
      return;
    }

    if (!matchesInputType(entry.type, value)) {
      issues.push({ path: ['input', index], message: 'Run input has the wrong type.' });
      return;
    }

    normalized[entry.name] = value as JsonValue;
  });

  if (issues.length > 0) return { valid: false, issues };
  const normalizedSize = runtimeJsonObjectSize(normalized);
  if (normalizedSize === undefined || normalizedSize > MAX_RUN_INPUT_BYTES) {
    return {
      valid: false,
      issues: [{ path: ['input'], message: 'Normalized run input exceeds the size limit.' }],
    };
  }
  return { valid: true, input: normalized };
}

export interface ResolvedNodeInputsSuccess {
  valid: true;
  inputs: Record<string, JsonValue>;
}

export interface ResolvedNodeInputsFailure {
  valid: false;
  issues: WorkflowValidationIssue[];
}

export type ResolvedNodeInputsResult = ResolvedNodeInputsSuccess | ResolvedNodeInputsFailure;

export function resolveNodeInputs(
  node: NormalizedWorkflowNode,
  runInput: Record<string, JsonValue>,
  upstreamOutputs: ReadonlyMap<string, Record<string, JsonValue>>,
): ResolvedNodeInputsResult {
  const issues: WorkflowValidationIssue[] = [];
  const inputs: Record<string, JsonValue> = {};

  for (const [localName, reference] of Object.entries(node.inputs)) {
    const source = parseNodeInputReference(reference);
    if (source?.kind === 'workflow_input') {
      const { name } = source;
      if (!Object.prototype.hasOwnProperty.call(runInput, name)) {
        issues.push({
          path: ['nodes', node.id, 'inputs', localName],
          message: 'Node input references a missing run input.',
        });
        continue;
      }
      inputs[localName] = runInput[name] as JsonValue;
      continue;
    }

    if (source?.kind === 'node_output') {
      const upstream = upstreamOutputs.get(source.nodeId);
      if (upstream === undefined || !Object.hasOwn(upstream, source.outputName)) {
        issues.push({
          path: ['nodes', node.id, 'inputs', localName],
          message: 'Node input references an unavailable upstream output.',
        });
        continue;
      }
      inputs[localName] = upstream[source.outputName] as JsonValue;
      continue;
    }

    issues.push({
      path: ['nodes', node.id, 'inputs', localName],
      message: 'Node input reference is invalid.',
    });
  }

  return issues.length > 0 ? { valid: false, issues } : { valid: true, inputs };
}

export interface TaskOutputValidationSuccess {
  valid: true;
  outputs: Record<string, JsonValue>;
}

export interface TaskOutputValidationFailure {
  valid: false;
  issues: WorkflowValidationIssue[];
}

export type TaskOutputValidationResult = TaskOutputValidationSuccess | TaskOutputValidationFailure;

export function validateTaskOutputs(
  node: NormalizedWorkflowNode,
  outputs: unknown,
): TaskOutputValidationResult {
  if (!isPlainObject(outputs)) {
    return {
      valid: false,
      issues: [{ path: ['outputs'], message: 'Task outputs must be an object.' }],
    };
  }

  const outputSize = runtimeJsonObjectSize(outputs);
  if (outputSize === undefined) {
    return {
      valid: false,
      issues: [{ path: ['outputs'], message: 'Task outputs must contain JSON values only.' }],
    };
  }
  if (outputSize > MAX_TASK_OUTPUT_BYTES) {
    return {
      valid: false,
      issues: [{ path: ['outputs'], message: 'Task outputs exceed the size limit.' }],
    };
  }

  const expected = new Set(node.outputs);
  const issues: WorkflowValidationIssue[] = [];

  for (const key of Object.keys(outputs)) {
    if (!expected.has(key)) {
      issues.push({ path: ['outputs'], message: 'Task output is not declared by the node.' });
    }
  }

  for (const key of expected) {
    if (!Object.prototype.hasOwnProperty.call(outputs, key)) {
      issues.push({ path: ['outputs'], message: 'Declared task output is missing.' });
    }
  }

  if (issues.length > 0) return { valid: false, issues };
  try {
    return {
      valid: true,
      // Persist a value detached from the executor's mutable reference so a
      // retained object cannot change after validation.
      outputs: structuredClone(outputs) as Record<string, JsonValue>,
    };
  } catch {
    return {
      valid: false,
      issues: [{ path: ['outputs'], message: 'Task outputs must contain JSON values only.' }],
    };
  }
}

export interface RetryDelayOptions {
  backoffSeconds: number;
  attemptNumber: number;
  maxDelayMs?: number;
  random?: () => number;
}

/** Exponential backoff with up to 20% bounded jitter, capped at maxDelayMs. */
export function computeRetryDelayMs(options: RetryDelayOptions): number {
  const maxDelayMs = options.maxDelayMs ?? 300_000;
  const exponential = options.backoffSeconds * 1000 * 2 ** Math.max(0, options.attemptNumber - 1);
  const base = Math.min(exponential, maxDelayMs);
  const random = options.random ?? Math.random;
  const jitter = Math.min(base * 0.2 * random(), maxDelayMs - base);
  return Math.max(0, Math.round(base + jitter));
}
