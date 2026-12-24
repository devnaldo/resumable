import { describe, expect, it } from 'vitest';
import { approvalNode, llmNode, toolNode, transformNode, workflow } from '../src/index.js';

describe('workflow definition helpers', () => {
  it('builds a declarative DAG with references and retry policy', () => {
    const definition = workflow({
      description: 'A typed workflow',
      inputs: [{ name: 'topic', type: 'string' }],
    })
      .tool(
        'fetch',
        { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 10 } },
        {
          outputs: ['value'],
        },
      )
      .llm(
        'analyze',
        {
          provider: 'simulated',
          model: 'mock-model',
          prompt: 'Analyze the topic',
        },
        {
          dependencies: ['fetch'],
          inputs: { value: '$nodes.fetch.outputs.value' },
          outputs: ['text'],
          retry: { maxAttempts: 2, backoffSeconds: 0 },
        },
      )
      .approval('review', { reason: 'Human review required' }, { dependencies: ['analyze'] })
      .transform('finish', {
        dependencies: ['review'],
        inputs: { value: '$nodes.analyze.outputs.text' },
      })
      .build();

    expect(definition.schemaVersion).toBe('1');
    expect(definition.nodes.map((node) => node.id)).toEqual([
      'fetch',
      'analyze',
      'review',
      'finish',
    ]);
    expect(definition.nodes[1]).toMatchObject({
      type: 'llm',
      dependencies: ['fetch'],
      retry: { maxAttempts: 2, backoffSeconds: 0 },
    });
    expect(JSON.stringify(definition)).not.toContain('eval(');
  });

  it('supports direct node helpers and rejects empty workflows', () => {
    const node = transformNode('step', { outputs: ['value'], description: 'Copy' });
    expect(node).toMatchObject({ type: 'transform', config: { description: 'Copy' } });
    expect(toolNode('tool', { tool: '__simulate__' }).type).toBe('tool');
    expect(
      llmNode('llm', { provider: 'simulated', model: 'mock-model', prompt: 'Hello' }).type,
    ).toBe('llm');
    expect(approvalNode('approval').config).toEqual({});
    expect(() => workflow().build()).toThrow(/at least one node/i);
  });
});
