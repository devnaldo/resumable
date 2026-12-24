import type { NormalizedWorkflowNode } from './schema.js';
import type { WorkflowGraphSummary } from './types.js';

function compareIdentifiers(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

class MinHeap {
  private readonly items: string[] = [];

  get size(): number {
    return this.items.length;
  }

  push(value: string): void {
    const items = this.items;
    items.push(value);
    let index = items.length - 1;
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      const parent = items[parentIndex];
      if (parent === undefined || parent <= value) {
        break;
      }
      items[index] = parent;
      index = parentIndex;
    }
    items[index] = value;
  }

  pop(): string | undefined {
    const items = this.items;
    const first = items[0];
    const last = items.pop();
    if (items.length === 0 || last === undefined) {
      return first;
    }

    let index = 0;
    items[0] = last;
    for (;;) {
      const leftIndex = index * 2 + 1;
      const rightIndex = leftIndex + 1;
      let smallestIndex = index;
      let smallest = items[index];

      const left = items[leftIndex];
      if (left !== undefined && smallest !== undefined && left < smallest) {
        smallest = left;
        smallestIndex = leftIndex;
      }
      const right = items[rightIndex];
      if (right !== undefined && smallest !== undefined && right < smallest) {
        smallestIndex = rightIndex;
      }
      if (smallestIndex === index) {
        break;
      }
      const swap = items[smallestIndex];
      if (swap === undefined) {
        break;
      }
      items[index] = swap;
      items[smallestIndex] = last;
      index = smallestIndex;
      // Track the value now at the current index on the next iteration.
    }

    return first;
  }
}

export interface WorkflowGraphAnalysis {
  summary: WorkflowGraphSummary;
  /** Bitmasks of transitive ancestors, keyed by node id. */
  ancestors: ReadonlyMap<string, bigint>;
  /** Stable index for each node id, used with the ancestor bitmasks. */
  indexById: ReadonlyMap<string, number>;
}

export type WorkflowGraphAnalysisResult =
  { ok: true; analysis: WorkflowGraphAnalysis } | { ok: false; reason: 'cycle' };

/**
 * Builds the deterministic graph summary for structurally valid nodes.
 *
 * Callers must ensure node ids are unique, dependencies reference existing
 * nodes, and no node depends on itself. Duplicate dependency entries are
 * deduplicated here. Kahn's iterative traversal examines each edge once.
 * Heap operations cost O(V log V) total, and sorting the adjacency lists
 * costs at most O(E log V). Ancestor unions process one bitmask per edge.
 */
export function analyzeWorkflowGraph(
  nodes: readonly NormalizedWorkflowNode[],
): WorkflowGraphAnalysisResult {
  const sortedIds = nodes.map((node) => node.id).sort(compareIdentifiers);
  const indexById = new Map<string, number>();
  sortedIds.forEach((id, index) => {
    indexById.set(id, index);
  });

  const dependenciesById = new Map<string, string[]>();
  const dependentsById = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const id of sortedIds) {
    dependenciesById.set(id, []);
    dependentsById.set(id, []);
  }

  for (const node of nodes) {
    const dependencies = [...new Set(node.dependencies)].sort(compareIdentifiers);
    dependenciesById.set(node.id, dependencies);
    indegree.set(node.id, dependencies.length);
    for (const dependency of dependencies) {
      const dependents = dependentsById.get(dependency);
      if (dependents !== undefined) {
        dependents.push(node.id);
      }
    }
  }

  for (const dependents of dependentsById.values()) {
    dependents.sort(compareIdentifiers);
  }

  const heap = new MinHeap();
  for (const id of sortedIds) {
    if ((indegree.get(id) ?? 0) === 0) {
      heap.push(id);
    }
  }

  const topologicalOrder: string[] = [];
  while (heap.size > 0) {
    const id = heap.pop();
    if (id === undefined) {
      break;
    }
    topologicalOrder.push(id);
    for (const dependent of dependentsById.get(id) ?? []) {
      const remaining = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) {
        heap.push(dependent);
      }
    }
  }

  if (topologicalOrder.length !== nodes.length) {
    return { ok: false, reason: 'cycle' };
  }

  const ancestors = new Map<string, bigint>();
  for (const id of topologicalOrder) {
    let mask = 0n;
    for (const dependency of dependenciesById.get(id) ?? []) {
      const dependencyIndex = indexById.get(dependency);
      if (dependencyIndex === undefined) {
        continue;
      }
      mask |= 1n << BigInt(dependencyIndex);
      mask |= ancestors.get(dependency) ?? 0n;
    }
    ancestors.set(id, mask);
  }

  let edgeCount = 0;
  for (const dependencies of dependenciesById.values()) {
    edgeCount += dependencies.length;
  }

  const roots = sortedIds.filter((id) => (dependenciesById.get(id) ?? []).length === 0);
  const terminals = sortedIds.filter((id) => (dependentsById.get(id) ?? []).length === 0);

  const summary: WorkflowGraphSummary = {
    nodeCount: nodes.length,
    edgeCount,
    topologicalOrder,
    roots,
    terminals,
    adjacency: Object.fromEntries(
      sortedIds.map((id) => [id, [...(dependenciesById.get(id) ?? [])]]),
    ),
    dependents: Object.fromEntries(
      sortedIds.map((id) => [id, [...(dependentsById.get(id) ?? [])]]),
    ),
  };

  return { ok: true, analysis: { summary, ancestors, indexById } };
}
