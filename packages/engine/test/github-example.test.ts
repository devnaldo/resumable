import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinitionJson } from '../src/index.js';

describe('examples/workflows/github-pr-risk.json', () => {
  it('validates the fetch, analysis, approval, and final assessment DAG', () => {
    const raw = readFileSync(
      new URL('../../../examples/workflows/github-pr-risk.json', import.meta.url),
      'utf8',
    );
    const result = validateWorkflowDefinitionJson(raw);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.definition.nodes.map((node) => node.id)).toEqual([
      'fetch',
      'analyze',
      'approval',
      'final',
    ]);
    expect(result.graph.topologicalOrder).toEqual(['fetch', 'analyze', 'approval', 'final']);
    expect(result.graph.edgeCount).toBe(4);
    const approval = result.definition.nodes.find((node) => node.id === 'approval');
    expect(approval?.type).toBe('human_approval');
  });
});
