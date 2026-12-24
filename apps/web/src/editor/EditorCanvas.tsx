import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useReactFlow,
  useViewportStore,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
  type Rect,
} from '@xyflow/react';
import { WORKFLOW_NODE_TYPES, type WorkflowNodeType } from '@resumable/engine/browser';
import {
  connectNodes,
  createNode,
  disconnectNodes,
  layoutNodes,
  removeNode,
  type EditorDocument,
} from './editor-state';

export const NODE_LABELS: Record<WorkflowNodeType, string> = {
  llm: 'LLM',
  agent: 'AI agent',
  tool: 'Tool',
  transform: 'Transform',
  human_approval: 'Human approval',
};

export const NODE_DRAG_TYPE = 'application/x-resumable-node';

const ENTRY_ID = '$entry';

type CanvasNode = Node<{ label: string; invalid?: boolean; entry?: boolean }, 'workflow'>;
type NodeSize = Pick<Rect, 'width' | 'height'>;

function measuredBounds(nodes: CanvasNode[]): Rect | undefined {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { position, measured } of nodes) {
    if (!measured?.width || !measured.height) return;
    left = Math.min(left, position.x);
    top = Math.min(top, position.y);
    right = Math.max(right, position.x + measured.width);
    bottom = Math.max(bottom, position.y + measured.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function CanvasFit({ nodes, request }: { nodes: CanvasNode[]; request: number }) {
  const { fitBounds, viewportInitialized } = useReactFlow();
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const fitted = useRef('');
  useEffect(() => {
    const key = `${nodes.length}:${request}:${width}:${height}`;
    if (fitted.current === key || !viewportInitialized || !width || !height) return;
    const bounds = measuredBounds(nodes);
    if (!bounds) return;
    fitted.current = key;
    void fitBounds(bounds, { padding: 0.2 });
  }, [fitBounds, height, nodes, request, viewportInitialized, width]);
  return null;
}

function WorkflowCard({ id, data, selected }: NodeProps<CanvasNode>) {
  return (
    <div
      className={`rounded-md border bg-[var(--surface,#151b24)] px-3 py-2 shadow-sm ${selected ? 'border-sky-400' : 'border-slate-600'}`}
      style={{ width: 170 }}
    >
      {!data.entry && <Handle type="target" position={Position.Left} />}
      <strong>{data.label}</strong>
      <div className="muted break-all text-xs">{data.entry ? 'Manual execution' : id}</div>
      {data.invalid && <div className="text-xs text-amber-400">Check configuration</div>}
      {!data.entry && <Handle type="source" position={Position.Right} />}
    </div>
  );
}

const nodeTypes = { workflow: WorkflowCard };

export function EditorCanvas({
  document,
  selectedId,
  onSelect,
  onChange,
  onError,
  invalidNodeIds,
}: {
  document: EditorDocument;
  selectedId?: string | undefined;
  onSelect: (id: string | undefined) => void;
  onChange: (document: EditorDocument) => void;
  onError: (message: string) => void;
  invalidNodeIds?: ReadonlySet<string> | undefined;
}) {
  const [sourceId, setSource] = useState('');
  const [targetId, setTarget] = useState('');
  const [miniMap, setMiniMap] = useState(false);
  const [flow, setFlow] = useState<ReactFlowInstance<CanvasNode>>();
  const [sizes, setSizes] = useState(() => new Map<string, NodeSize>());
  const [fitRequest, setFitRequest] = useState(0);
  const [drag, setDrag] = useState<{ id: string; position: { x: number; y: number } }>();
  const { definition, layout } = document;
  const positions = useMemo(() => layoutNodes(definition, layout), [definition, layout]);
  const source = Object.hasOwn(positions, sourceId) ? sourceId : '';
  const target = Object.hasOwn(positions, targetId) ? targetId : '';
  useEffect(() => {
    setSizes((previous) => {
      const retained = new Map(previous);
      for (const id of retained.keys()) {
        if (id !== ENTRY_ID && !Object.hasOwn(positions, id)) retained.delete(id);
      }
      return retained.size === previous.size ? previous : retained;
    });
  }, [positions]);

  function requestFit() {
    setFitRequest((request) => request + 1);
  }

  // Keep React Flow's measurements across controlled projection updates.
  // They belong to this canvas instance and never enter the draft or undo history.
  const nodes: CanvasNode[] = [
    {
      id: ENTRY_ID,
      type: 'workflow',
      position: { x: 0, y: 0 },
      data: { label: 'Workflow inputs', entry: true },
      draggable: false,
      deletable: false,
      connectable: false,
      selected: selectedId === ENTRY_ID,
      measured: sizes.get(ENTRY_ID) ?? {},
    },
    ...definition.nodes.map((node): CanvasNode => ({
      id: node.id,
      type: 'workflow',
      position: drag?.id === node.id ? drag.position : (positions[node.id] ?? { x: 0, y: 0 }),
      data: { label: NODE_LABELS[node.type], invalid: invalidNodeIds?.has(node.id) ?? false },
      selected: selectedId === node.id,
      measured: sizes.get(node.id) ?? {},
    })),
  ];
  const edges = definition.nodes.flatMap((node) =>
    (node.dependencies ?? [])
      .filter((id) => Object.hasOwn(positions, id))
      .map((dependency) => ({
        id: JSON.stringify([dependency, node.id]),
        source: dependency,
        target: node.id,
        type: 'smoothstep',
      })),
  );

  function connect(from: string, to: string) {
    try {
      onChange(connectNodes(document, from, to));
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Could not connect nodes.');
    }
  }

  return (
    <section aria-label="Workflow canvas" className="min-w-0">
      <div className="mb-2 flex flex-wrap items-end gap-2">
        <label className="min-w-0 max-w-full text-sm">
          Depends on
          <select
            className="input block max-w-full"
            value={source}
            onChange={(event) => setSource(event.target.value)}
          >
            <option value="">Source node</option>
            {definition.nodes.map(({ id }) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <label className="min-w-0 max-w-full text-sm">
          Dependent node
          <select
            className="input block max-w-full"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          >
            <option value="">Target node</option>
            {definition.nodes.map(({ id }) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn"
          disabled={!source || !target}
          onClick={() => connect(source, target)}
        >
          Connect dependency
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onChange({ ...document, layout: layoutNodes(definition) });
            requestFit();
          }}
        >
          Auto-layout
        </button>
        <button type="button" className="btn" onClick={requestFit}>
          Fit View
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={miniMap}
          onClick={() => setMiniMap(!miniMap)}
        >
          Minimap
        </button>
      </div>
      <p className="muted mb-2 text-xs">
        Dependencies control execution order. Set data mappings in each node’s inspector.
      </p>
      <div className="h-[min(60vh,540px)] min-h-64 overflow-hidden rounded-md border border-slate-700">
        <ReactFlow<CanvasNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          minZoom={0.005}
          onInit={setFlow}
          onNodeClick={(_, node) => onSelect(node.id)}
          onNodesChange={(changes) => {
            const measured = new Map<string, NodeSize>();
            for (const change of changes) {
              if (change.type === 'dimensions' && change.dimensions)
                measured.set(change.id, change.dimensions);
              if (change.type === 'select' && change.selected) onSelect(change.id);
              if (change.type !== 'position' || !change.position || change.id === ENTRY_ID)
                continue;
              if (change.dragging) setDrag({ id: change.id, position: change.position });
              else if (change.dragging === undefined)
                onChange({ ...document, layout: { ...layout, [change.id]: change.position } });
            }
            if (measured.size) setSizes((previous) => new Map([...previous, ...measured]));
          }}
          onNodeDragStop={(_, node) => {
            setDrag(undefined);
            onChange({ ...document, layout: { ...layout, [node.id]: node.position } });
          }}
          onPaneClick={() => onSelect(undefined)}
          onConnect={(connection) => connect(connection.source, connection.target)}
          onBeforeDelete={async ({ nodes: deletedNodes, edges: deletedEdges }) => {
            if (deletedNodes.some(({ id }) => id === ENTRY_ID)) return false;
            let next = document;
            for (const { id } of deletedNodes) next = removeNode(next, id);
            for (const edge of deletedEdges) next = disconnectNodes(next, edge.source, edge.target);
            const previousById = new Map(definition.nodes.map((node) => [node.id, node]));
            const affected = next.definition.nodes.flatMap((node) =>
              Object.keys(previousById.get(node.id)?.inputs ?? {})
                .filter((name) => !Object.hasOwn(node.inputs ?? {}, name))
                .map((name) => `${node.id} · ${name}`),
            );
            const detail = affected.length
              ? ` This also clears mappings for ${affected.join(', ')}.`
              : '';
            if (!window.confirm(`Remove selected nodes or dependencies?${detail}`)) return false;
            onChange(next);
            onSelect(undefined);
            return false;
          }}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(event) => {
            event.preventDefault();
            const type = WORKFLOW_NODE_TYPES.find(
              (value) => value === event.dataTransfer.getData(NODE_DRAG_TYPE),
            );
            if (!type || !flow) return;
            try {
              const next = createNode(document, type);
              const node = next.definition.nodes.at(-1)!;
              const position = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
              onChange({ ...next, layout: { ...next.layout, [node.id]: position } });
              onSelect(node.id);
            } catch (error) {
              onError(error instanceof Error ? error.message : 'Could not add node.');
            }
          }}
        >
          <Background />
          <CanvasFit nodes={nodes} request={fitRequest} />
          <Controls showFitView={false} showInteractive={false} />
          {miniMap && <MiniMap />}
        </ReactFlow>
      </div>
    </section>
  );
}
