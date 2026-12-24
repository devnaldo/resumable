import { describe, expect, it } from 'vitest';

import {
  MAX_NODE_DEPENDENCIES,
  MAX_NODE_INPUTS,
  MAX_NODE_OUTPUTS,
  MAX_WORKFLOW_DEFINITION_BYTES,
  MAX_WORKFLOW_INPUTS,
  MAX_WORKFLOW_NODES,
  WorkflowValidationError,
  assertValidWorkflowDefinition,
  validateWorkflowDefinition,
  validateWorkflowDefinitionJson,
} from '../src/index.js';

type JsonObject = Record<string, unknown>;

function transformNode(id: string, overrides: JsonObject = {}): JsonObject {
  return { id, type: 'transform', config: {}, ...overrides };
}

function llmNode(id: string, overrides: JsonObject = {}): JsonObject {
  return {
    id,
    type: 'llm',
    config: { model: 'simulated-basic', prompt: 'Write something.' },
    ...overrides,
  };
}

function workflow(nodes: JsonObject[], overrides: JsonObject = {}): JsonObject {
  return { schemaVersion: '1', nodes, ...overrides };
}

function issuePaths(result: ReturnType<typeof validateWorkflowDefinition>): string[] {
  if (result.valid) {
    return [];
  }
  return result.issues.map((issue) => issue.path.map(String).join('.'));
}

describe('validateWorkflowDefinition', () => {
  it('validates a branching and converging DAG with deterministic graph metadata', () => {
    const definition = workflow(
      [
        transformNode('a'),
        transformNode('b'),
        llmNode('c', { dependencies: ['a'] }),
        {
          id: 'd',
          type: 'tool',
          dependencies: ['a', 'b'],
          config: { tool: 'lookup' },
        },
        {
          id: 'e',
          type: 'agent',
          dependencies: ['c', 'd'],
          config: { agent: 'reviewer' },
        },
      ],
      { inputs: [{ name: 'topic', type: 'string' }] },
    );

    const result = validateWorkflowDefinition(definition);

    expect(result.valid).toBe(true);
    if (!result.valid) {
      return;
    }

    expect(result.graph).toEqual({
      nodeCount: 5,
      edgeCount: 5,
      topologicalOrder: ['a', 'b', 'c', 'd', 'e'],
      roots: ['a', 'b'],
      terminals: ['e'],
      adjacency: {
        a: [],
        b: [],
        c: ['a'],
        d: ['a', 'b'],
        e: ['c', 'd'],
      },
      dependents: {
        a: ['c', 'd'],
        b: ['d'],
        c: ['e'],
        d: ['e'],
        e: [],
      },
    });

    const nodeById = new Map(result.definition.nodes.map((node) => [node.id, node]));
    expect(nodeById.get('a')?.dependencies).toEqual([]);
    expect(nodeById.get('a')?.inputs).toEqual({});
    expect(nodeById.get('a')?.outputs).toEqual([]);
  });

  it('applies node and input defaults', () => {
    const result = validateWorkflowDefinition(
      workflow([llmNode('a')], {
        inputs: [{ name: 'topic', type: 'string' }],
      }),
    );

    expect(result.valid).toBe(true);
    if (!result.valid) {
      return;
    }

    expect(result.definition.inputs).toEqual([{ name: 'topic', type: 'string', required: true }]);
    expect(result.definition.nodes[0]).toMatchObject({
      dependencies: [],
      inputs: {},
      outputs: [],
      config: { provider: 'simulated' },
    });
  });

  it('rejects duplicate node ids', () => {
    const result = validateWorkflowDefinition(
      workflow([transformNode('same'), transformNode('same')]),
    );

    expect(result.valid).toBe(false);
    expect(issuePaths(result)).toContain('nodes.1.id');
  });

  it('rejects a dependency on an unknown node', () => {
    const result = validateWorkflowDefinition(
      workflow([transformNode('a', { dependencies: ['missing'] })]),
    );

    expect(result.valid).toBe(false);
    expect(issuePaths(result)).toContain('nodes.0.dependencies.0');
  });

  it('rejects a self dependency', () => {
    const result = validateWorkflowDefinition(
      workflow([transformNode('a', { dependencies: ['a'] })]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((issue) => issue.message.includes('itself'))).toBe(true);
    }
  });

  it('rejects a dependency cycle', () => {
    const result = validateWorkflowDefinition(
      workflow([
        transformNode('a', { dependencies: ['b'] }),
        transformNode('b', { dependencies: ['a'] }),
      ]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues).toContainEqual({
        path: ['nodes'],
        message: 'Workflow contains a dependency cycle.',
      });
    }
  });

  it('rejects empty node lists', () => {
    const result = validateWorkflowDefinition(workflow([]));

    expect(result.valid).toBe(false);
    expect(issuePaths(result)).toContain('nodes');
  });

  it('rejects non-object and malformed top-level values', () => {
    for (const input of [null, undefined, 'workflow', 42, [], [{ id: 'a' }]]) {
      expect(validateWorkflowDefinition(input).valid).toBe(false);
    }
  });

  it('produces the same graph for the same nodes in any input order', () => {
    const nodes = [
      transformNode('a'),
      transformNode('b', { dependencies: ['a'] }),
      transformNode('c', { dependencies: ['a'] }),
      transformNode('d', { dependencies: ['b', 'c'] }),
    ];
    const shuffled = [nodes[3]!, nodes[1]!, nodes[0]!, nodes[2]!];

    const first = validateWorkflowDefinition(workflow(nodes));
    const second = validateWorkflowDefinition(workflow(shuffled));

    expect(first.valid).toBe(true);
    expect(second.valid).toBe(true);
    if (!first.valid || !second.valid) {
      return;
    }
    expect(first.graph.topologicalOrder).toEqual(second.graph.topologicalOrder);
    expect(first.graph.roots).toEqual(second.graph.roots);
    expect(first.graph.terminals).toEqual(second.graph.terminals);
    expect(first.graph.adjacency).toEqual(second.graph.adjacency);
    expect(first.graph.dependents).toEqual(second.graph.dependents);
    expect(first.graph.topologicalOrder).toEqual(['a', 'b', 'c', 'd']);
  });

  it(`accepts ${MAX_WORKFLOW_NODES} nodes and rejects more`, () => {
    const accepted = workflow(
      Array.from({ length: MAX_WORKFLOW_NODES }, (_, index) => transformNode(`n${index}`)),
    );
    const rejected = workflow(
      Array.from({ length: MAX_WORKFLOW_NODES + 1 }, (_, index) => transformNode(`n${index}`)),
    );

    expect(validateWorkflowDefinition(accepted).valid).toBe(true);
    expect(validateWorkflowDefinition(rejected).valid).toBe(false);
  });

  it(`accepts ${MAX_WORKFLOW_INPUTS} inputs and rejects more`, () => {
    const inputs = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `input${index}`, type: 'string' }));

    expect(
      validateWorkflowDefinition(
        workflow([transformNode('a')], { inputs: inputs(MAX_WORKFLOW_INPUTS) }),
      ).valid,
    ).toBe(true);
    expect(
      validateWorkflowDefinition(
        workflow([transformNode('a')], { inputs: inputs(MAX_WORKFLOW_INPUTS + 1) }),
      ).valid,
    ).toBe(false);
  });

  it(`accepts ${MAX_NODE_OUTPUTS} outputs and rejects more`, () => {
    const outputs = (count: number) =>
      Array.from({ length: count }, (_, index) => `output${index}`);

    expect(
      validateWorkflowDefinition(
        workflow([transformNode('a', { outputs: outputs(MAX_NODE_OUTPUTS) })]),
      ).valid,
    ).toBe(true);
    expect(
      validateWorkflowDefinition(
        workflow([transformNode('a', { outputs: outputs(MAX_NODE_OUTPUTS + 1) })]),
      ).valid,
    ).toBe(false);
  });

  it(`accepts ${MAX_NODE_DEPENDENCIES} dependencies and rejects more`, () => {
    const dependencyNodes = Array.from({ length: MAX_NODE_DEPENDENCIES }, (_, index) =>
      transformNode(`d${index}`),
    );
    const dependencies = dependencyNodes.map((node) => String(node['id']));

    expect(
      validateWorkflowDefinition(
        workflow([...dependencyNodes, transformNode('target', { dependencies })]),
      ).valid,
    ).toBe(true);
    expect(
      validateWorkflowDefinition(
        workflow([
          ...dependencyNodes,
          transformNode('target', { dependencies: [...dependencies, 'd0'] }),
        ]),
      ).valid,
    ).toBe(false);
  });

  it(`accepts ${MAX_NODE_INPUTS} node input references and rejects more`, () => {
    const nodeInputs = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`key${index}`, '$inputs.value']),
      );
    const definition = (count: number) =>
      workflow([transformNode('a', { inputs: nodeInputs(count) })], {
        inputs: [{ name: 'value', type: 'string' }],
      });

    expect(validateWorkflowDefinition(definition(MAX_NODE_INPUTS)).valid).toBe(true);
    expect(validateWorkflowDefinition(definition(MAX_NODE_INPUTS + 1)).valid).toBe(false);
  });

  it('rejects invalid discriminated node configs', () => {
    const invalidNodes = [
      { id: 'a', type: 'llm', config: { model: 'model' } },
      {
        id: 'a',
        type: 'llm',
        config: { model: 'model', prompt: 'prompt', provider: 'not a provider!' },
      },
      { id: 'a', type: 'tool', config: {} },
      { id: 'a', type: 'agent', config: { agent: '' } },
      { id: 'a', type: 'human_approval', config: { instructions: 42 } },
      { id: 'a', type: 'transform', config: { code: 'doSomething()' } },
      { id: 'a', type: 'unknown', config: {} },
    ];

    for (const node of invalidNodes) {
      expect(validateWorkflowDefinition(workflow([node])).valid).toBe(false);
    }
  });

  it('rejects unknown keys without echoing the supplied key', () => {
    const secretKey = 'privatePayloadValue';
    const result = validateWorkflowDefinition(
      workflow([transformNode('a', { [secretKey]: true })]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(JSON.stringify(result.issues)).not.toContain(secretKey);
    }
  });

  it('keeps user-defined record keys out of validation issue paths', () => {
    const key = 'privateReferenceIdentifier';
    const invalidInputs = [
      { [key]: '$inputs.missing' },
      { [key]: 42 },
      { [`${key} invalid`]: '$inputs.missing' },
    ];
    for (const inputs of invalidInputs) {
      const result = validateWorkflowDefinition(workflow([transformNode('a', { inputs })]));
      expect(result.valid).toBe(false);
      expect(JSON.stringify(result)).not.toContain(key);
      expect(issuePaths(result)).toContain('nodes.0.inputs');
    }
  });

  it('accepts supplementary Unicode and rejects strings that JSONB cannot represent', () => {
    const definition = (value: string, asKey = false) =>
      workflow([
        {
          id: 'a',
          type: 'tool',
          config: { tool: 'example', parameters: asKey ? { [value]: 0 } : { value } },
        },
      ]);

    expect(validateWorkflowDefinitionJson(JSON.stringify(definition('🌱', true))).valid).toBe(true);
    for (const value of ['\u0000', '\ud800', '\udfff']) {
      expect(validateWorkflowDefinitionJson(JSON.stringify(definition(value))).valid).toBe(false);
      expect(validateWorkflowDefinitionJson(JSON.stringify(definition(value, true))).valid).toBe(
        false,
      );
    }
  });

  it('rejects non-finite values before normalization can discard them', () => {
    const raw =
      '{"schemaVersion":"1","nodes":[{"id":"a","type":"tool","config":' +
      '{"tool":"example","parameters":{"number":1e999}}}]}';
    expect(validateWorkflowDefinitionJson(raw).valid).toBe(false);
    expect(validateWorkflowDefinition(JSON.parse(raw)).valid).toBe(false);
  });

  it('enforces the byte ceiling after defaults expand an otherwise admissible definition', () => {
    const parameters = { payload: '' };
    const definition = workflow([
      { id: 'a', type: 'tool', config: { tool: 'example', parameters } },
    ]);
    const available = MAX_WORKFLOW_DEFINITION_BYTES - Buffer.byteLength(JSON.stringify(definition));
    parameters.payload = 'x'.repeat(available);

    expect(Buffer.byteLength(JSON.stringify(definition))).toBe(MAX_WORKFLOW_DEFINITION_BYTES);
    expect(validateWorkflowDefinition(definition).valid).toBe(false);
    expect(validateWorkflowDefinitionJson(JSON.stringify(definition)).valid).toBe(false);
  });

  it('rejects excessively nested JSON without throwing', () => {
    let nested: unknown = 'leaf';
    for (let depth = 0; depth < 200; depth += 1) {
      nested = { next: nested };
    }

    const objectResult = validateWorkflowDefinition(
      workflow([transformNode('a')], {
        inputs: [{ name: 'payload', type: 'json', required: false, default: nested }],
      }),
    );
    const jsonResult = validateWorkflowDefinitionJson(
      JSON.stringify({
        schemaVersion: '1',
        nodes: [
          {
            id: 'a',
            type: 'tool',
            config: { tool: 'nested', parameters: { nested } },
          },
        ],
      }),
    );

    expect(objectResult.valid).toBe(false);
    expect(jsonResult.valid).toBe(false);
    if (!objectResult.valid) {
      expect(objectResult.issues[0]?.message).toMatch(/deeply nested/i);
    }
  });

  it('rejects reserved __proto__ keys in arbitrary JSON', () => {
    const parameters = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    const result = validateWorkflowDefinition(
      workflow([
        {
          id: 'a',
          type: 'tool',
          config: { tool: 'safe-tool', parameters },
        },
      ]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues[0]?.message).toMatch(/reserved JSON key/i);
    }
  });

  it('rejects duplicate outputs, workflow inputs, and dependency entries', () => {
    const duplicateOutputs = validateWorkflowDefinition(
      workflow([transformNode('a', { outputs: ['value', 'value'] })]),
    );
    const duplicateInputs = validateWorkflowDefinition(
      workflow([transformNode('a')], {
        inputs: [
          { name: 'topic', type: 'string' },
          { name: 'topic', type: 'number' },
        ],
      }),
    );
    const duplicateDependencies = validateWorkflowDefinition(
      workflow([transformNode('a'), transformNode('b', { dependencies: ['a', 'a'] })]),
    );

    expect(duplicateOutputs.valid).toBe(false);
    expect(duplicateInputs.valid).toBe(false);
    expect(duplicateDependencies.valid).toBe(false);
  });

  it('rejects input defaults that do not match the declared primitive type', () => {
    const mismatches = [
      { name: 'value', type: 'string', default: 1 },
      { name: 'value', type: 'number', default: '1' },
      { name: 'value', type: 'boolean', default: 'true' },
    ];

    for (const input of mismatches) {
      const result = validateWorkflowDefinition(
        workflow([transformNode('a')], { inputs: [input] }),
      );
      expect(result.valid).toBe(false);
      expect(issuePaths(result)).toContain('inputs.0.default');
    }

    expect(
      validateWorkflowDefinition(
        workflow([transformNode('a')], {
          inputs: [{ name: 'value', type: 'json', default: { nested: [1, true, null] } }],
        }),
      ).valid,
    ).toBe(true);
  });
});

describe('node input references', () => {
  const upstream = transformNode('upstream', { outputs: ['value'] });

  it('accepts a valid upstream reference', () => {
    const result = validateWorkflowDefinition(
      workflow([
        upstream,
        transformNode('downstream', {
          dependencies: ['upstream'],
          inputs: { source: '$nodes.upstream.outputs.value' },
        }),
      ]),
    );

    expect(result.valid).toBe(true);
  });

  it('accepts references to transitive ancestors and workflow inputs', () => {
    const result = validateWorkflowDefinition(
      workflow(
        [
          upstream,
          transformNode('middle', {
            dependencies: ['upstream'],
            inputs: { value: '$nodes.upstream.outputs.value' },
          }),
          transformNode('downstream', {
            dependencies: ['middle'],
            inputs: {
              root: '$nodes.upstream.outputs.value',
              topic: '$inputs.topic',
            },
          }),
        ],
        { inputs: [{ name: 'topic', type: 'string' }] },
      ),
    );

    expect(result.valid).toBe(true);
  });

  it('rejects an unknown workflow input', () => {
    const result = validateWorkflowDefinition(
      workflow([transformNode('a', { inputs: { source: '$inputs.missing' } })]),
    );

    expect(result.valid).toBe(false);
    expect(issuePaths(result)).toContain('nodes.0.inputs');
  });

  it('rejects an unknown node', () => {
    const result = validateWorkflowDefinition(
      workflow([transformNode('a', { inputs: { source: '$nodes.missing.outputs.value' } })]),
    );

    expect(result.valid).toBe(false);
  });

  it('rejects an output the target node does not declare', () => {
    const result = validateWorkflowDefinition(
      workflow([
        upstream,
        transformNode('downstream', {
          dependencies: ['upstream'],
          inputs: { source: '$nodes.upstream.outputs.other' },
        }),
      ]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((issue) => issue.message.includes('does not declare'))).toBe(true);
    }
  });

  it('rejects a reference to a node that is not a transitive ancestor', () => {
    const result = validateWorkflowDefinition(
      workflow([
        upstream,
        transformNode('downstream', {
          inputs: { source: '$nodes.upstream.outputs.value' },
        }),
      ]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((issue) => issue.message.includes('not an ancestor'))).toBe(true);
    }
  });

  it('rejects malformed reference syntax', () => {
    for (const value of [
      'plain text',
      '$inputs.',
      '$inputs.topic.extra',
      '$nodes.upstream.outputs',
      '$nodes..outputs.value',
      '$nodes.upstream.inputs.value',
    ]) {
      const result = validateWorkflowDefinition(
        workflow([transformNode('a', { inputs: { source: value } })]),
      );
      expect(result.valid).toBe(false);
    }
  });

  it('rejects self references', () => {
    const result = validateWorkflowDefinition(
      workflow([
        transformNode('a', {
          outputs: ['value'],
          inputs: { source: '$nodes.a.outputs.value' },
        }),
      ]),
    );

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((issue) => issue.message.includes('itself'))).toBe(true);
    }
  });

  it('rejects input reference names that are not identifiers', () => {
    const result = validateWorkflowDefinition(
      workflow([transformNode('a', { inputs: { 'not a key': '$inputs.topic' } })]),
    );

    expect(result.valid).toBe(false);
  });
});

describe('validateWorkflowDefinitionJson', () => {
  const validDefinition = workflow([
    transformNode('a', { outputs: ['value'] }),
    transformNode('b', {
      dependencies: ['a'],
      inputs: { value: '$nodes.a.outputs.value' },
    }),
  ]);

  it('parses and validates a JSON definition', () => {
    const result = validateWorkflowDefinitionJson(JSON.stringify(validDefinition));

    expect(result.valid).toBe(true);
  });

  it('rejects malformed JSON without echoing its content', () => {
    const secret = 'super-secret-payload';
    const result = validateWorkflowDefinitionJson(`{"secret":"${secret}",`);

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues[0]?.message).not.toContain(secret);
    }
  });

  it('rejects non-object JSON values', () => {
    for (const raw of ['null', '[]', '"text"', '42', 'true']) {
      expect(validateWorkflowDefinitionJson(raw).valid).toBe(false);
    }
  });

  it(`accepts exactly ${MAX_WORKFLOW_DEFINITION_BYTES} bytes and rejects one byte more`, () => {
    const base = JSON.stringify(validDefinition);
    const padding = MAX_WORKFLOW_DEFINITION_BYTES - Buffer.byteLength(base, 'utf8');

    expect(validateWorkflowDefinitionJson(`${base}${' '.repeat(padding)}`).valid).toBe(true);
    expect(validateWorkflowDefinitionJson(`${base}${' '.repeat(padding + 1)}`).valid).toBe(false);
  });

  it(`rejects payloads larger than ${MAX_WORKFLOW_DEFINITION_BYTES} bytes`, () => {
    const oversized = JSON.stringify({ padding: 'x'.repeat(MAX_WORKFLOW_DEFINITION_BYTES) });
    const result = validateWorkflowDefinitionJson(oversized);

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues[0]?.path).toEqual([]);
    }
  });

  it('counts UTF-8 bytes rather than characters', () => {
    const oversized = JSON.stringify({
      padding: 'é'.repeat(MAX_WORKFLOW_DEFINITION_BYTES / 2 + 1),
    });

    expect(validateWorkflowDefinitionJson(oversized).valid).toBe(false);
  });
});

describe('assertValidWorkflowDefinition', () => {
  it('returns the normalized definition', () => {
    const normalized = assertValidWorkflowDefinition(workflow([llmNode('a')]));

    expect(normalized.nodes[0]?.dependencies).toEqual([]);
    expect(normalized.nodes[0]?.config).toMatchObject({ provider: 'simulated' });
  });

  it('throws a WorkflowValidationError with safe issues', () => {
    let error: unknown;
    try {
      assertValidWorkflowDefinition(workflow([]));
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(WorkflowValidationError);
    if (error instanceof WorkflowValidationError) {
      expect(error.issues.length).toBeGreaterThan(0);
      expect(error.message).toContain('invalid');
    }
  });
});
