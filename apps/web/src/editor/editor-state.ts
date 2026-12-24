import {
  MAX_NODE_DEPENDENCIES,
  MAX_WORKFLOW_NODES,
  parseNodeInputReference,
  type WorkflowNodeType,
} from '@resumable/engine/browser';
import type { CanvasLayout, WorkflowDefinition, WorkflowNode } from '../api/types';
export type { CanvasLayout } from '../api/types';

export interface EditorDocument {
  definition: WorkflowDefinition;
  layout: CanvasLayout;
}

export interface EditorHistory {
  past: EditorDocument[];
  present: EditorDocument;
  future: EditorDocument[];
}

type EditorAction =
  { type: 'change' | 'reset'; document: EditorDocument } | { type: 'undo' | 'redo' };

export function emptyEditorDocument(): EditorDocument {
  return { definition: { schemaVersion: '1', nodes: [] }, layout: {} };
}

export function editorReducer(state: EditorHistory, action: EditorAction): EditorHistory {
  switch (action.type) {
    case 'reset':
      return { past: [], present: action.document, future: [] };
    case 'change':
      return state.present === action.document
        ? state
        : { past: [...state.past.slice(-49), state.present], present: action.document, future: [] };
    case 'undo': {
      const present = state.past.at(-1);
      return present
        ? { past: state.past.slice(0, -1), present, future: [state.present, ...state.future] }
        : state;
    }
    case 'redo': {
      const [present, ...future] = state.future;
      return present ? { past: [...state.past, state.present], present, future } : state;
    }
  }
}

function ancestors(definition: WorkflowDefinition, target: string): Set<string> {
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  const pending = [...(nodes.get(target)?.dependencies ?? [])];
  const result = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (result.has(id)) continue;
    result.add(id);
    pending.push(...(nodes.get(id)?.dependencies ?? []));
  }
  return result;
}

export function eligibleReferences(definition: WorkflowDefinition, target: string) {
  const upstream = ancestors(definition, target);
  return [
    ...(definition.inputs ?? []).map(({ name, required, default: fallback }) => ({
      value: `$inputs.${name}`,
      label: `Workflow input · ${name}${required === false && fallback === undefined ? ' (may be missing)' : ''}`,
    })),
    ...definition.nodes.flatMap(({ id, outputs }) =>
      id !== target && upstream.has(id)
        ? (outputs ?? []).map((name) => ({
            value: `$nodes.${id}.outputs.${name}`,
            label: `${id} · ${name}`,
          }))
        : [],
    ),
  ];
}

function replaceNodes(document: EditorDocument, nodes: WorkflowNode[]): EditorDocument {
  return { ...document, definition: { ...document.definition, nodes } };
}

export function connectNodes(
  document: EditorDocument,
  source: string,
  target: string,
): EditorDocument {
  const { definition } = document;
  const targetNode = definition.nodes.find((node) => node.id === target);
  if (!targetNode || !definition.nodes.some((node) => node.id === source)) {
    throw new Error('Choose two workflow nodes.');
  }
  if (source === target || ancestors(definition, source).has(target)) {
    throw new Error('This dependency would create a cycle.');
  }
  const dependencies = targetNode.dependencies ?? [];
  if (dependencies.includes(source)) throw new Error('This dependency already exists.');
  if (dependencies.length >= MAX_NODE_DEPENDENCIES) throw new Error('Dependency limit reached.');
  return replaceNodes(
    document,
    definition.nodes.map((node) =>
      node === targetNode ? { ...node, dependencies: [...dependencies, source] } : node,
    ),
  );
}

function cleanBrokenMappings(previous: EditorDocument, next: EditorDocument): EditorDocument {
  return replaceNodes(
    next,
    next.definition.nodes.map((node) => {
      if (!node.inputs) return node;
      const before = new Set(
        eligibleReferences(previous.definition, node.id).map(({ value }) => value),
      );
      const after = new Set(eligibleReferences(next.definition, node.id).map(({ value }) => value));
      const entries = Object.entries(node.inputs);
      const preserved = entries.filter(([, value]) => !before.has(value) || after.has(value));
      return preserved.length === entries.length
        ? node
        : { ...node, inputs: Object.fromEntries(preserved) };
    }),
  );
}

export function disconnectNodes(
  document: EditorDocument,
  source: string,
  target: string,
): EditorDocument {
  const next = replaceNodes(
    document,
    document.definition.nodes.map((node) =>
      node.id === target && node.dependencies?.includes(source)
        ? { ...node, dependencies: node.dependencies.filter((dependency) => dependency !== source) }
        : node,
    ),
  );
  return cleanBrokenMappings(document, next);
}

export function removeNode(document: EditorDocument, id: string): EditorDocument {
  const layout = { ...document.layout };
  delete layout[id];
  const next = replaceNodes(
    { ...document, layout },
    document.definition.nodes
      .filter((node) => node.id !== id)
      .map((node) =>
        node.dependencies?.includes(id)
          ? { ...node, dependencies: node.dependencies.filter((dependency) => dependency !== id) }
          : node,
      ),
  );
  return cleanBrokenMappings(document, next);
}

function nextId(document: EditorDocument, prefix: string): string {
  if (document.definition.nodes.length >= MAX_WORKFLOW_NODES)
    throw new Error('Node limit reached.');
  const ids = new Set(document.definition.nodes.map((node) => node.id));
  if (!ids.has(prefix)) return prefix;
  for (let suffix = 2; ; suffix++) {
    const id = `${prefix.slice(0, 60)}_${suffix}`;
    if (!ids.has(id)) return id;
  }
}

export function createNode(document: EditorDocument, type: WorkflowNodeType): EditorDocument {
  const id = nextId(document, type);
  const nodes: Record<WorkflowNodeType, WorkflowNode> = {
    llm: { id, type: 'llm', config: { model: 'simulated-basic', prompt: '' }, outputs: ['result'] },
    agent: { id, type: 'agent', config: { agent: id }, outputs: ['result'] },
    tool: { id, type: 'tool', config: { tool: 'github_pr_fetch' }, outputs: ['pullRequest'] },
    transform: { id, type: 'transform', config: {}, outputs: ['result'] },
    human_approval: { id, type: 'human_approval', config: {}, outputs: ['decision'] },
  };
  return replaceNodes(document, [...document.definition.nodes, nodes[type]]);
}

export function duplicateNode(document: EditorDocument, id: string): EditorDocument {
  const node = document.definition.nodes.find((item) => item.id === id);
  if (!node) throw new Error('Choose a workflow node.');
  const copyId = nextId(document, `${id.slice(0, 59)}_copy`);
  const positions = layoutNodes(document.definition, document.layout);
  const original = positions[id]!;
  const coordinateLimit = 1_000_000;
  const x = original.x > coordinateLimit - 40 ? original.x - 40 : original.x + 40;
  const offset = original.y > coordinateLimit - 200 * MAX_WORKFLOW_NODES ? -100 : 100;
  let y = original.y + offset;
  const occupied = [{ x: 0, y: 0 }, ...Object.values(positions)];
  while (occupied.some((point) => Math.abs(x - point.x) < 180 && Math.abs(y - point.y) < 90)) {
    y += offset;
  }
  const layout = Object.fromEntries(
    Object.entries(document.layout).filter(([nodeId]) => Object.hasOwn(positions, nodeId)),
  );
  return replaceNodes({ ...document, layout: { ...layout, [copyId]: { x, y } } }, [
    ...document.definition.nodes,
    { ...structuredClone(node), id: copyId },
  ]);
}

export function renameNode(document: EditorDocument, from: string, to: string): EditorDocument {
  if (!document.definition.nodes.some(({ id }) => id === from))
    throw new Error('Choose a workflow node.');
  if (from === to) return document;
  if (!/^(?!__proto__$)[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(to))
    throw new Error('Enter a valid node identifier.');
  if (document.definition.nodes.some(({ id }) => id === to))
    throw new Error('A node already uses this identifier.');
  const layout = { ...document.layout };
  delete layout[to];
  if (Object.hasOwn(layout, from)) {
    layout[to] = layout[from]!;
    delete layout[from];
  }
  return replaceNodes(
    { ...document, layout },
    document.definition.nodes.map((node) => ({
      ...node,
      id: node.id === from ? to : node.id,
      ...(node.dependencies
        ? {
            dependencies: node.dependencies.map((dependency) =>
              dependency === from ? to : dependency,
            ),
          }
        : {}),
      ...(node.inputs
        ? {
            inputs: Object.fromEntries(
              Object.entries(node.inputs).map(([name, value]) => {
                const reference = parseNodeInputReference(value);
                return [
                  name,
                  reference?.kind === 'node_output' && reference.nodeId === from
                    ? `$nodes.${to}.outputs.${reference.outputName}`
                    : value,
                ];
              }),
            ),
          }
        : {}),
    })),
  );
}

export function layoutNodes(
  definition: WorkflowDefinition,
  pinned: CanvasLayout = {},
): CanvasLayout {
  const ids = new Set(definition.nodes.map(({ id }) => id));
  const levels = new Map<string, number>();
  const columns = new Map<number, number>();
  for (let pass = 0; pass < definition.nodes.length; pass++) {
    for (const node of definition.nodes) {
      if (levels.has(node.id)) continue;
      const dependencies = (node.dependencies ?? []).filter((id) => ids.has(id));
      if (dependencies.every((id) => levels.has(id))) {
        levels.set(node.id, Math.max(0, ...dependencies.map((id) => levels.get(id)! + 1)));
      }
    }
  }
  return Object.fromEntries(
    definition.nodes.map(({ id }) => {
      const level = levels.get(id) ?? 0;
      const index = columns.get(level) ?? 0;
      columns.set(level, index + 1);
      return [
        id,
        Object.hasOwn(pinned, id) ? pinned[id]! : { x: (level + 1) * 240, y: index * 120 },
      ];
    }),
  );
}
