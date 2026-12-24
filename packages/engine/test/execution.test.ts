import { describe, expect, it } from 'vitest';
import {
  ExecutorRegistry,
  canTransitionAttempt,
  canTransitionRun,
  canTransitionTask,
  computeRetryDelayMs,
  resolveNodeInputs,
  validateRunInput,
  validateTaskOutputs,
  validateWorkflowDefinition,
} from '../src/index.js';

function validate(definition: Record<string, unknown>) {
  const result = validateWorkflowDefinition(definition);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return result.definition;
}

const baseDefinition = validate({
  schemaVersion: '1',
  inputs: [
    { name: 'topic', type: 'string', required: true },
    { name: 'limit', type: 'number', required: false, default: 5 },
  ],
  nodes: [
    {
      id: 'root',
      type: 'transform',
      outputs: ['value'],
      config: {},
    },
    {
      id: 'child',
      type: 'transform',
      dependencies: ['root'],
      inputs: { value: '$nodes.root.outputs.value' },
      outputs: ['value'],
      config: {},
    },
  ],
});

describe('execution state machines', () => {
  it('allows only declared run, task, and attempt transitions', () => {
    expect(canTransitionRun('pending', 'cancel_requested')).toBe(true);
    expect(canTransitionRun('running', 'succeeded')).toBe(true);
    expect(canTransitionRun('running', 'cancel_requested')).toBe(true);
    expect(canTransitionRun('succeeded', 'running')).toBe(false);
    expect(canTransitionRun('needs_attention', 'running')).toBe(false);

    expect(canTransitionTask('pending', 'ready')).toBe(true);
    expect(canTransitionTask('running', 'retry_wait')).toBe(true);
    expect(canTransitionTask('retry_wait', 'running')).toBe(true);
    expect(canTransitionTask('running', 'ready')).toBe(false);
    expect(canTransitionTask('succeeded', 'running')).toBe(false);
    expect(canTransitionTask('unknown_outcome', 'running')).toBe(false);

    expect(canTransitionAttempt('running', 'succeeded')).toBe(true);
    expect(canTransitionAttempt('expired', 'succeeded')).toBe(false);
  });

  it('validates required, typed, defaulted, and unknown run inputs', () => {
    expect(validateRunInput(baseDefinition, { topic: 'durable' })).toEqual({
      valid: true,
      input: { topic: 'durable', limit: 5 },
    });
    expect(validateRunInput(baseDefinition, {})).toMatchObject({ valid: false });
    expect(validateRunInput(baseDefinition, { topic: 'x', limit: 'five' })).toMatchObject({
      valid: false,
    });
    expect(validateRunInput(baseDefinition, { topic: 'x', extra: true })).toMatchObject({
      valid: false,
    });
    expect(validateRunInput(baseDefinition, null)).toMatchObject({ valid: false });
  });

  it('resolves workflow-input and upstream-output references safely', () => {
    const node = baseDefinition.nodes[1]!;
    const resolved = resolveNodeInputs(
      node,
      { topic: 'durable', limit: 5 },
      new Map([['root', { value: { answer: 42 } }]]),
    );
    expect(resolved).toEqual({ valid: true, inputs: { value: { answer: 42 } } });

    const missing = resolveNodeInputs(node, {}, new Map());
    expect(missing.valid).toBe(false);
  });

  it('validates declared task outputs and rejects extra/missing outputs', () => {
    const node = baseDefinition.nodes[0]!;
    const original = { value: { ok: true } };
    const accepted = validateTaskOutputs(node, original);
    expect(accepted).toMatchObject({ valid: true });
    if (accepted.valid) {
      expect(accepted.outputs).not.toBe(original);
      expect(accepted.outputs['value']).not.toBe(original.value);
    }
    expect(validateTaskOutputs(node, {})).toMatchObject({ valid: false });
    expect(validateTaskOutputs(node, { value: 1, extra: 2 })).toMatchObject({ valid: false });
    expect(validateTaskOutputs(node, null)).toMatchObject({ valid: false });
  });

  it('rejects non-JSON runtime values and circular output objects', () => {
    const node = baseDefinition.nodes[0]!;
    expect(validateTaskOutputs(node, { value: Number.NaN })).toMatchObject({ valid: false });
    expect(validateTaskOutputs(node, { value: 1n })).toMatchObject({ valid: false });
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(validateTaskOutputs(node, { value: circular })).toMatchObject({ valid: false });

    const jsonInput = validate({
      schemaVersion: '1',
      inputs: [{ name: 'payload', type: 'json', required: true }],
      nodes: [{ id: 'a', type: 'transform', config: {} }],
    });
    expect(validateRunInput(jsonInput, { payload: 1n })).toMatchObject({ valid: false });
  });

  it('supports reused JSON values and rejects nonportable or excessively deep outputs', () => {
    const node = baseDefinition.nodes[0]!;
    const shared = { ok: true };
    expect(validateTaskOutputs(node, { value: [shared, shared] }).valid).toBe(true);
    expect(validateTaskOutputs(node, { value: 'Text\0value' }).valid).toBe(false);
    expect(validateTaskOutputs(node, { value: '\ud800' }).valid).toBe(false);
    expect(validateTaskOutputs(node, { value: new Date(0) }).valid).toBe(false);
    expect(
      validateTaskOutputs(node, { value: Array<number>(500).fill(Number.MIN_VALUE) }).valid,
    ).toBe(false);
    let nested: unknown = 1;
    for (let i = 0; i < 40; i++) nested = [nested];
    expect(validateTaskOutputs(node, { value: nested }).valid).toBe(false);
    const withAccessor = {
      get value(): number {
        throw new Error('Validation must not evaluate getters');
      },
    };
    expect(validateTaskOutputs(node, withAccessor).valid).toBe(false);
    expect(validateTaskOutputs(node, new Proxy({ value: 1 }, {})).valid).toBe(false);
  });

  it('rechecks the input budget after workflow defaults are applied', () => {
    const definition = validate({
      schemaVersion: '1',
      inputs: [
        { name: 'a', type: 'json', required: false, default: 'a'.repeat(34_000) },
        { name: 'b', type: 'json', required: true },
      ],
      nodes: [{ id: 'task', type: 'transform', config: {} }],
    });
    const normalized = { a: 'a'.repeat(34_000), b: 'b'.repeat(34_000) };
    expect(Buffer.byteLength(JSON.stringify(normalized))).toBe(68_015);
    expect(validateRunInput(definition, { b: 'b'.repeat(34_000) }).valid).toBe(false);
    expect(validateRunInput(definition, { b: 'short' }).valid).toBe(true);
  });

  it('computes bounded exponential backoff with jitter', () => {
    expect(computeRetryDelayMs({ backoffSeconds: 1, attemptNumber: 1, random: () => 0 })).toBe(
      1000,
    );
    expect(computeRetryDelayMs({ backoffSeconds: 1, attemptNumber: 3, random: () => 0 })).toBe(
      4000,
    );
    expect(
      computeRetryDelayMs({
        backoffSeconds: 1000,
        attemptNumber: 10,
        maxDelayMs: 5000,
        random: () => 1,
      }),
    ).toBe(5000);
  });
});

it('accepts provider-agnostic LLM configuration with structured output', () => {
  const parsed = validateWorkflowDefinition({
    schemaVersion: '1',
    nodes: [
      {
        id: 'llm',
        type: 'llm',
        outputs: ['result'],
        config: {
          provider: 'openai',
          model: 'operator-selected-model',
          prompt: 'Return a result.',
          systemPrompt: 'Be concise.',
          temperature: 0.1,
          maxOutputTokens: 512,
          responseFormat: {
            type: 'json_schema',
            name: 'result',
            schema: {
              type: 'object',
              properties: { result: { type: 'string' } },
              required: ['result'],
              additionalProperties: false,
            },
            strict: true,
          },
        },
      },
    ],
  });
  expect(parsed.valid).toBe(true);
  expect(
    validateWorkflowDefinition({
      schemaVersion: '1',
      nodes: [
        {
          id: 'llm',
          type: 'llm',
          config: { provider: 'not a provider!', model: 'm', prompt: 'p' },
        },
      ],
    }).valid,
  ).toBe(false);
});

it('applies bounded durable agent defaults and rejects unsafe limits', () => {
  const result = validateWorkflowDefinition({
    schemaVersion: '1',
    nodes: [{ id: 'agent', type: 'agent', config: { agent: 'analyst' } }],
  });
  expect(result.valid).toBe(true);
  if (!result.valid) return;
  expect(result.definition.nodes[0]?.type).toBe('agent');
  if (result.definition.nodes[0]?.type !== 'agent') return;
  expect(result.definition.nodes[0].config).toMatchObject({
    agent: 'analyst',
    provider: 'simulated',
    model: 'mock-model',
    tools: [],
    maxIterations: 8,
    maxModelCalls: 8,
    maxToolCalls: 16,
    maxDurationSeconds: 300,
    maxContextBytes: 120_000,
  });
  expect(
    validateWorkflowDefinition({
      schemaVersion: '1',
      nodes: [
        {
          id: 'agent',
          type: 'agent',
          config: { agent: 'analyst', maxIterations: 0 },
        },
      ],
    }).valid,
  ).toBe(false);
  expect(
    validateWorkflowDefinition({
      schemaVersion: '1',
      nodes: [
        {
          id: 'agent',
          type: 'agent',
          config: {
            agent: 'analyst',
            tools: Array.from({ length: 33 }, (_, index) => `tool${index}`),
          },
        },
      ],
    }).valid,
  ).toBe(false);
});

describe('built-in deterministic executors', () => {
  const registry = new ExecutorRegistry();

  it('executes every declared node type deterministically', async () => {
    const nodes = validate({
      schemaVersion: '1',
      nodes: [
        { id: 'llm', type: 'llm', outputs: ['value'], config: { model: 'sim', prompt: 'hello' } },
        { id: 'tool', type: 'tool', outputs: ['value'], config: { tool: 'echo' } },
        { id: 'agent', type: 'agent', outputs: ['value'], config: { agent: 'a' } },
        { id: 'approval', type: 'human_approval', outputs: ['value'], config: {} },
        { id: 'transform', type: 'transform', outputs: ['value'], config: {} },
      ],
    }).nodes;

    for (const node of nodes) {
      const result = await registry.require(node.type).execute(node, {}, { attemptNumber: 1 });
      expect(result.kind).toBe('success');
      if (result.kind === 'success') {
        expect(result.outputs['value']).toMatchObject({ nodeId: node.id });
      }
    }
  });

  it('supports deterministic retryable, permanent, unknown, and delayed simulations', async () => {
    const toolNode = validate({
      schemaVersion: '1',
      nodes: [
        {
          id: 'tool',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'retryable_failure' } },
        },
      ],
    }).nodes[0]!;

    expect(
      await registry.require('tool').execute(toolNode, {}, { attemptNumber: 1 }),
    ).toMatchObject({
      kind: 'failure',
      retryable: true,
    });

    for (const mode of ['permanent_failure', 'unknown_outcome']) {
      const node = {
        ...toolNode,
        config: { ...toolNode.config, parameters: { mode } },
      } as typeof toolNode;
      const result = await registry.require('tool').execute(node, {}, { attemptNumber: 1 });
      expect(result.kind).toBe(mode === 'unknown_outcome' ? 'unknown_outcome' : 'failure');
    }

    const delayed = {
      ...toolNode,
      config: { ...toolNode.config, parameters: { mode: 'delay', delayMs: 1 } },
    } as typeof toolNode;
    let slept = 0;
    const result = await registry.require('tool').execute(
      delayed,
      {},
      {
        attemptNumber: 1,
        sleep: async (milliseconds) => {
          slept = milliseconds;
        },
      },
    );
    expect(slept).toBe(1);
    expect(result.kind).toBe('success');
  });

  it('passes through a transform output named after an input', async () => {
    const node = validate({
      schemaVersion: '1',
      nodes: [
        {
          id: 'transform',
          type: 'transform',
          inputs: { value: '$inputs.x' },
          outputs: ['value'],
          config: {},
        },
      ],
      inputs: [{ name: 'x', type: 'json', required: true }],
    }).nodes[0]!;

    const result = await registry.require('transform').execute(
      node,
      { value: { nested: true } },
      {
        attemptNumber: 1,
      },
    );
    expect(result).toEqual({ kind: 'success', outputs: { value: { nested: true } } });
  });
});
