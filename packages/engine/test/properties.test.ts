import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { validateWorkflowDefinition } from '../src/index.js';
import { analyzeWorkflowGraph } from '../src/graph.js';

interface GeneratedNode {
  id: string;
  type: 'transform';
  dependencies: string[];
  config: Record<string, never>;
}

function definitionFor(nodes: GeneratedNode[]): Record<string, unknown> {
  return { schemaVersion: '1', nodes };
}

/**
 * Generates a DAG by only allowing a node to depend on strictly earlier nodes.
 * This makes acyclicity a structural property of generation.
 */
const validDagArbitrary = fc.integer({ min: 1, max: 25 }).chain((nodeCount) =>
  fc
    .array(fc.array(fc.boolean(), { minLength: nodeCount, maxLength: nodeCount }), {
      minLength: nodeCount,
      maxLength: nodeCount,
    })
    .map((matrix) => {
      const nodes: GeneratedNode[] = matrix.map((row, nodeIndex) => ({
        id: `n${nodeIndex}`,
        type: 'transform',
        dependencies: row.flatMap((selected, dependencyIndex) =>
          selected && dependencyIndex < nodeIndex ? [`n${dependencyIndex}`] : [],
        ),
        config: {},
      }));
      return definitionFor(nodes);
    }),
);

const cyclicArbitrary = fc.integer({ min: 2, max: 25 }).map((nodeCount) => {
  const nodes: GeneratedNode[] = Array.from({ length: nodeCount }, (_, index) => ({
    id: `n${index}`,
    type: 'transform',
    dependencies: [index === 0 ? `n${nodeCount - 1}` : `n${index - 1}`],
    config: {},
  }));
  return definitionFor(nodes);
});

const selfDependentArbitrary = fc.integer({ min: 1, max: 20 }).chain((nodeCount) =>
  fc.integer({ min: 0, max: nodeCount - 1 }).map((selfIndex) => {
    const nodes: GeneratedNode[] = Array.from({ length: nodeCount }, (_, index) => ({
      id: `n${index}`,
      type: 'transform',
      dependencies: index === selfIndex ? [`n${index}`] : [],
      config: {},
    }));
    return definitionFor(nodes);
  }),
);

function referenceOrder(dependencies: ReadonlyMap<string, readonly string[]>): string[] {
  const remaining = new Set(dependencies.keys());
  const order: string[] = [];
  while (remaining.size > 0) {
    const next = [...remaining]
      .sort()
      .find((id) => dependencies.get(id)?.every((dependency) => !remaining.has(dependency)));
    if (next === undefined) throw new Error('Expected the reference graph to be acyclic.');
    order.push(next);
    remaining.delete(next);
  }
  return order;
}

function referenceAncestors(
  id: string,
  dependencies: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const pending = [...(dependencies.get(id) ?? [])];
  const seen = new Set<string>();
  for (const next of pending) {
    if (!seen.has(next)) {
      seen.add(next);
      pending.push(...(dependencies.get(next) ?? []));
    }
  }
  return seen;
}

describe('workflow definition properties', () => {
  it('always validates generated DAGs and produces an edge-respecting permutation', () => {
    fc.assert(
      fc.property(validDagArbitrary, (definition) => {
        const result = validateWorkflowDefinition(definition);
        expect(result.valid).toBe(true);
        if (!result.valid) {
          return;
        }

        const nodes = definition['nodes'] as GeneratedNode[];
        const ids = nodes.map((node) => node.id);
        expect(result.graph.nodeCount).toBe(nodes.length);
        expect(result.graph.topologicalOrder).toHaveLength(nodes.length);
        expect(new Set(result.graph.topologicalOrder)).toEqual(new Set(ids));

        const position = new Map(
          result.graph.topologicalOrder.map((id, index) => [id, index] as const),
        );
        let edgeCount = 0;
        for (const node of nodes) {
          const nodePosition = position.get(node.id);
          expect(nodePosition).toBeDefined();
          const uniqueDependencies = new Set(node.dependencies);
          edgeCount += uniqueDependencies.size;
          for (const dependency of uniqueDependencies) {
            const dependencyPosition = position.get(dependency);
            expect(dependencyPosition).toBeDefined();
            expect(dependencyPosition ?? Number.POSITIVE_INFINITY).toBeLessThan(
              nodePosition ?? Number.NEGATIVE_INFINITY,
            );
          }
        }
        expect(result.graph.edgeCount).toBe(edgeCount);
      }),
      { numRuns: 150 },
    );
  });

  it('matches scan-based ordering and traversal-based ancestry across generated DAGs', () => {
    fc.assert(
      fc.property(validDagArbitrary, (definition) => {
        const nodes = (definition['nodes'] as GeneratedNode[])
          .toReversed()
          .map((node) => ({ ...node, dependencies: node.dependencies.toReversed() }));
        const result = validateWorkflowDefinition(definitionFor(nodes));
        if (!result.valid) throw new Error('Expected a valid DAG.');
        const graph = analyzeWorkflowGraph(result.definition.nodes);
        if (!graph.ok) throw new Error('Expected successful graph analysis.');
        const dependencies = new Map(nodes.map((node) => [node.id, node.dependencies]));

        expect(result.graph.topologicalOrder).toEqual(referenceOrder(dependencies));
        for (const node of nodes) {
          const mask = graph.analysis.ancestors.get(node.id) ?? 0n;
          const ancestors = [...graph.analysis.indexById]
            .filter(([, index]) => (mask & (1n << BigInt(index))) !== 0n)
            .map(([id]) => id);
          expect(new Set(ancestors)).toEqual(referenceAncestors(node.id, dependencies));
        }
      }),
      { numRuns: 150 },
    );
  });

  it('resolves ancestry beyond the first 64 bit positions', () => {
    const identifiers = Array.from(
      { length: 100 },
      (_, index) => `node${String(index).padStart(3, '0')}`,
    ).reverse();
    const nodes = identifiers.map((id, index) => ({
      id,
      type: 'transform',
      dependencies: identifiers.slice(Math.max(index - 1, 0), index),
      inputs: index === 99 ? { value: '$nodes.node099.outputs.value' } : undefined,
      outputs: index === 0 ? ['value'] : [],
      config: {},
    }));
    const result = validateWorkflowDefinition({ schemaVersion: '1', nodes });
    if (!result.valid) throw new Error('Expected the final node to resolve its root predecessor.');
    expect(result.graph.topologicalOrder).toEqual(identifiers);
  });

  it('never accepts a generated dependency cycle', () => {
    fc.assert(
      fc.property(cyclicArbitrary, (definition) => {
        const result = validateWorkflowDefinition(definition);
        expect(result.valid).toBe(false);
        if (!result.valid) {
          expect(result.issues.some((issue) => issue.message.includes('cycle'))).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('never accepts a generated self dependency', () => {
    fc.assert(
      fc.property(selfDependentArbitrary, (definition) => {
        const result = validateWorkflowDefinition(definition);
        expect(result.valid).toBe(false);
        if (!result.valid) {
          expect(result.issues.some((issue) => issue.message.includes('itself'))).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});
