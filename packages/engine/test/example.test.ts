import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { validateWorkflowDefinitionJson } from '../src/index.js';

const exampleUrl = new URL('../../../examples/workflows/branching-approval.json', import.meta.url);

describe('examples/workflows/branching-approval.json', () => {
  it('is valid and exposes branching, convergence, and deterministic graph metadata', () => {
    const raw = readFileSync(exampleUrl, 'utf8');
    const result = validateWorkflowDefinitionJson(raw);

    expect(result.valid).toBe(true);
    if (!result.valid) {
      return;
    }

    expect(result.definition.nodes.map((node) => node.id)).toEqual([
      'outline',
      'draft',
      'fact_check',
      'review',
      'approval',
      'publish',
    ]);
    expect(result.graph.topologicalOrder).toEqual([
      'outline',
      'draft',
      'fact_check',
      'review',
      'approval',
      'publish',
    ]);
    expect(result.graph.roots).toEqual(['outline']);
    expect(result.graph.terminals).toEqual(['publish']);
    expect(result.graph.edgeCount).toBe(6);
    expect(result.graph.dependents['outline']).toEqual(['draft', 'fact_check']);
    expect(result.graph.adjacency['review']).toEqual(['draft', 'fact_check']);
  });
});
