import { useMemo } from 'react';
import { Background, Controls, ReactFlow, type Edge, type Node } from '@xyflow/react';
import type { CanvasLayout, TaskSummary, WorkflowDefinition } from '../api/types';
import { layoutNodes } from '../editor/editor-state';

const STATUS_COLOR: Record<string, string> = {
  pending: '#63758a',
  ready: '#7dd3fc',
  running: '#7dd3fc',
  retry_wait: '#fbbf24',
  waiting_approval: '#fbbf24',
  succeeded: '#34d399',
  failed: '#fb7185',
  unknown_outcome: '#fb7185',
  cancelled: '#c4b5fd',
};

export function DagView({
  definition,
  tasks,
  height = 430,
  layout,
  selectedId,
  onSelect,
}: {
  definition: WorkflowDefinition;
  tasks?: TaskSummary[];
  height?: number;
  layout?: CanvasLayout | undefined;
  selectedId?: string | undefined;
  onSelect?: (id: string) => void;
}) {
  const { nodes, edges } = useMemo(() => {
    const taskByNode = new Map((tasks ?? []).map((task) => [task.nodeId, task]));
    const positions = layoutNodes(definition, layout);
    const nodes: Node[] = definition.nodes.map((node) => {
      const task = taskByNode.get(node.id);
      const status = task?.status ?? 'pending';
      const color = STATUS_COLOR[status] ?? '#63758a';
      return {
        id: node.id,
        position: positions[node.id] ?? { x: 0, y: 0 },
        selected: node.id === selectedId,
        data: {
          label: (
            <div style={{ minWidth: 150 }}>
              <div className="mono" style={{ fontSize: 11, color: '#9fb1c5' }}>
                {node.id}
              </div>
              <div style={{ fontWeight: 700, fontSize: 13 }}>{node.type}</div>
              <div style={{ color, fontSize: 11, marginTop: 2 }}>
                {status.replaceAll('_', ' ')}
                {task ? ` · ${task.attemptCount} attempt${task.attemptCount === 1 ? '' : 's'}` : ''}
              </div>
            </div>
          ),
        },
        style: {
          border: `1px solid ${color}`,
          borderLeft: `4px solid ${color}`,
          background: '#131b25',
          color: '#e6edf5',
          borderRadius: 10,
          padding: 10,
          width: 180,
        },
      };
    });
    const edges: Edge[] = definition.nodes.flatMap((node) =>
      (node.dependencies ?? []).map((dependency) => {
        const targetStatus = taskByNode.get(node.id)?.status;
        return {
          id: JSON.stringify([dependency, node.id]),
          source: dependency,
          target: node.id,
          type: 'smoothstep',
          animated: targetStatus === 'running',
          style: { stroke: '#35465a', strokeWidth: 1.5 },
        };
      }),
    );
    return { nodes, edges };
  }, [definition, tasks, layout, selectedId]);

  return (
    <div className="panel overflow-hidden" style={{ height }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        fitView
        minZoom={0.35}
        maxZoom={1.5}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        nodesFocusable={Boolean(onSelect)}
        onNodeClick={(_, node) => onSelect?.(node.id)}
        onNodesChange={(changes) => {
          for (const change of changes) {
            if (change.type === 'select' && change.selected) onSelect?.(change.id);
          }
        }}
        elementsSelectable
      >
        <Background color="#263241" gap={24} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
