import { describe, expect, it, vi } from 'vitest';
import {
  AgentToolRegistry,
  defaultAgentTools,
  validateToolArguments,
  validateToolOutput,
  type AgentTool,
  type AgentToolContext,
  type JsonObject,
} from '../src/index.js';

const context: AgentToolContext = {
  idempotencyKey: 'test-call',
  callKey: 'test-call',
  iteration: 1,
  callIndex: 0,
};

function tool(name: string) {
  const found = defaultAgentTools.find((entry) => entry.name === name);
  if (!found) throw new Error(`missing tool: ${name}`);
  return found;
}

async function run(name: string, arguments_: JsonObject) {
  return tool(name).execute(arguments_, context);
}

describe('deterministic agent tools', () => {
  it('evaluates bounded arithmetic without eval', async () => {
    await expect(run('calculator', { expression: '2 + 3 * 4' })).resolves.toEqual({
      kind: 'success',
      result: { value: 14 },
    });
    await expect(run('calculator', { expression: '-(2 + 3) / 2' })).resolves.toEqual({
      kind: 'success',
      result: { value: -2.5 },
    });
    await expect(run('calculator', { expression: '2 / 0' })).resolves.toMatchObject({
      kind: 'failure',
      code: 'CALCULATOR_INVALID_EXPRESSION',
    });
    await expect(run('calculator', { expression: '2 +' })).resolves.toMatchObject({
      kind: 'failure',
      code: 'CALCULATOR_INVALID_EXPRESSION',
    });
    await expect(run('calculator', { expression: 42 })).resolves.toMatchObject({
      kind: 'failure',
      code: 'CALCULATOR_INVALID_ARGUMENT',
    });
    await expect(run('calculator', { expression: 'globalThis.process' })).resolves.toMatchObject({
      kind: 'failure',
      code: 'CALCULATOR_INVALID_EXPRESSION',
    });
  });

  it('transforms and looks up structured data deterministically', async () => {
    await expect(
      run('transform_data', {
        data: { keep: 1, drop: 2, rename: 3 },
        pick: ['keep', 'rename'],
        rename: { rename: 'renamed' },
      }),
    ).resolves.toEqual({
      kind: 'success',
      result: { result: { keep: 1, renamed: 3 } },
    });
    await expect(run('transform_data', { data: [1, 2] })).resolves.toMatchObject({
      kind: 'failure',
      code: 'TRANSFORM_INVALID_DATA',
    });
    await expect(run('mock_lookup', { key: 'alpha' })).resolves.toEqual({
      kind: 'success',
      result: { key: 'alpha', value: 'mock:alpha', source: 'mock' },
    });
    await expect(run('mock_lookup', { key: 7 })).resolves.toMatchObject({
      kind: 'failure',
      code: 'LOOKUP_INVALID_KEY',
    });
  });

  it('keeps the simulated external side effect explicit and bounded', async () => {
    await expect(run('simulated_side_effect', { operationId: 'op-1' })).resolves.toEqual({
      kind: 'success',
      result: { operationId: 'op-1', applied: true },
    });
    await expect(
      run('simulated_side_effect', { operationId: 'op-2', mode: 'failure' }),
    ).resolves.toMatchObject({ kind: 'failure', code: 'SIMULATED_SIDE_EFFECT_FAILED' });
    await expect(
      run('simulated_side_effect', { operationId: 'op-3', mode: 'unknown' }),
    ).resolves.toEqual({
      kind: 'unknown_outcome',
      code: 'SIMULATED_SIDE_EFFECT_UNKNOWN',
      message: 'Simulated side effect outcome is unknown.',
    });
  });

  it('rejects reserved transform targets and invalid rename values', async () => {
    await expect(
      run('transform_data', { data: { source: { value: 1 } }, rename: { source: '__proto__' } }),
    ).resolves.toMatchObject({ kind: 'failure', code: 'TRANSFORM_INVALID_TARGET' });
    expect(
      validateToolArguments(
        tool('transform_data').parameters,
        { data: { source: true }, rename: { source: 42 } },
        1_000,
      ),
    ).toMatchObject({ valid: false });
  });
});

describe('agent tool registry and validation', () => {
  it('exposes only explicitly allowlisted tools', () => {
    const registry = new AgentToolRegistry();
    expect(registry.names()).toEqual([
      'calculator',
      'http_get',
      'mock_lookup',
      'simulated_side_effect',
      'text_stats',
      'transform_data',
    ]);
    expect(registry.allowlist(['calculator'])).toEqual({ tools: [tool('calculator')] });
    expect(registry.allowlist(['missing'])).toEqual({ missing: 'missing' });
  });

  it('rejects duplicate, unsafe, or malformed tool registrations', () => {
    const registry = new AgentToolRegistry([]);
    registry.register(tool('calculator'));
    expect(() => registry.register(tool('calculator'))).toThrow(/duplicate/i);
    const unsafeName: AgentTool = { ...tool('calculator'), name: '../shell' };
    expect(() => registry.register(unsafeName)).toThrow(/safe identifiers/i);
  });

  it('validates required fields, types, additional properties, and size limits', () => {
    const schema = tool('calculator').parameters;
    expect(validateToolArguments(schema, { expression: '1+1' }, 1_000)).toMatchObject({
      valid: true,
    });
    expect(validateToolArguments(schema, {}, 1_000)).toMatchObject({ valid: false });
    expect(validateToolArguments(schema, { expression: 1 }, 1_000)).toMatchObject({
      valid: false,
    });
    expect(validateToolArguments(schema, { expression: '1+1', extra: true }, 1_000)).toMatchObject({
      valid: false,
    });
    expect(validateToolArguments(schema, { expression: 'x'.repeat(2_000) }, 1_000)).toMatchObject({
      valid: false,
    });
  });

  it('validates declared tool output schemas', () => {
    const schema = tool('calculator').outputSchema;
    if (!schema) throw new Error('calculator output schema missing');
    expect(validateToolOutput(schema, { value: 4 }, 1_000)).toBeUndefined();
    expect(validateToolOutput(schema, { value: '4' }, 1_000)).toMatch(/does not match/i);
    expect(validateToolOutput(schema, { value: 4, extra: true }, 1_000)).toMatch(/does not match/i);
    expect(validateToolOutput(schema, { value: 4 }, 4)).toMatch(/size limit/i);
  });
});

it('counts words and Unicode characters', async () => {
  expect(await run('text_stats', { text: 'hello 🌊' })).toEqual({
    kind: 'success',
    result: { words: 2, characters: 7 },
  });
});
it('limits HTTP reads to public repository metadata', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ stargazers_count: 2, forks_count: 1, extra: 'ignore' }))
    .mockResolvedValueOnce(new Response('x'.repeat(65537)))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', request);
  try {
    for (const repository of ['https://example.com', 'a/..', 'a/b?token=x'])
      expect(await run('http_get', { repository })).toMatchObject({ code: 'INVALID_REPOSITORY' });
    expect(request).not.toHaveBeenCalled();
    const args = { repository: 'devnaldo/resumable' };
    expect(await run('http_get', args)).toEqual({
      kind: 'success',
      result: { ...args, stars: 2, forks: 1 },
    });
    expect(request).toHaveBeenCalledWith(
      'https://api.github.com/repos/devnaldo/resumable',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(await run('http_get', args)).toMatchObject({ code: 'HTTP_LIMIT' });
    expect(await run('http_get', args)).toMatchObject({ retryable: true });
  } finally {
    vi.unstubAllGlobals();
  }
});
