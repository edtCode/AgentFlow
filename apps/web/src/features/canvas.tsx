import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type NodeProps,
  type ReactFlowProps,
} from '@xyflow/react';
import { Workflow } from 'lucide-react';
import { memo, useMemo } from 'react';
import '@xyflow/react/dist/style.css';
import { Status } from '../components/ui';
import { nodeStyle } from '../components/node-style';
import { label } from '../lib/format';
import type { CanvasNode } from './graph';

const WorkflowNode = memo(function WorkflowNode({
  data,
  id,
  selected,
}: NodeProps<CanvasNode>) {
  const type = data.definition.type;
  const trigger = type.endsWith('_trigger');
  const { icon: Icon, name, tone } = nodeStyle(type);
  const ports =
    data.ports ?? (type === 'condition' ? ['true', 'false'] : ['default']);
  return (
    <div
      className={`workflow-node ${selected ? 'node-selected' : ''}`}
      data-tone={tone}
      data-status={data.status}
      data-branch={ports.length > 1 || undefined}
    >
      {!trigger && (
        <Handle
          type="target"
          position={Position.Left}
          aria-label={`Input to ${id}`}
        />
      )}
      <div className="node-title">
        <span className="node-icon">
          <Icon size={18} aria-hidden />
        </span>
        <div>
          <strong>{label(type)}</strong>
          <code>{id}</code>
        </div>
      </div>
      <small className="node-category">{name}</small>
      {data.status && <Status value={data.status} />}
      {ports.map((port, index) => (
        <Handle
          key={port}
          id={port}
          type="source"
          position={Position.Right}
          style={{ top: `${((index + 1) / (ports.length + 1)) * 100}%` }}
          aria-label={`${id} ${port} output`}
          title={port}
          data-port={port}
        >
          {ports.length > 1 && <span>{port}</span>}
        </Handle>
      ))}
    </div>
  );
});
const types = { workflow: WorkflowNode };
const edgeDefaults = {
  type: 'smoothstep',
  labelBgPadding: [5, 3] as [number, number],
  labelBgBorderRadius: 4,
};
const fitOptions = { padding: 0.24, maxZoom: 1.15 };
const noEdges: Edge[] = [];
export function Canvas({
  readOnly = false,
  edges = noEdges,
  nodes,
  ...props
}: ReactFlowProps<CanvasNode> & { readOnly?: boolean }) {
  const presented = useMemo(
    () =>
      edges.map((edge) => {
        const branch =
          edge.sourceHandle === 'true' || edge.sourceHandle === 'false'
            ? `edge-${edge.sourceHandle}`
            : '';
        return branch
          ? { ...edge, className: `${edge.className ?? ''} ${branch}` }
          : edge;
      }),
    [edges],
  );
  return (
    <ReactFlow<CanvasNode>
      fitView
      fitViewOptions={fitOptions}
      nodeTypes={types}
      nodes={nodes}
      edges={presented}
      defaultEdgeOptions={edgeDefaults}
      nodesDraggable={!readOnly}
      nodesConnectable={!readOnly}
      deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
      {...props}
    >
      <Background gap={21} size={1.3} color="var(--grid-dot)" />
      <Controls showInteractive={!readOnly} />
      <MiniMap<CanvasNode>
        pannable
        zoomable
        nodeColor={(node) => {
          const tone = nodeStyle(node.data.definition.type).tone;
          return tone === 'ai'
            ? 'var(--ai)'
            : tone === 'data'
              ? 'var(--muted)'
              : `var(--tone-${tone})`;
        }}
        maskColor="color-mix(in srgb, var(--bg) 67%, transparent)"
      />
      {nodes?.length === 0 && (
        <div className="canvas-empty">
          <Workflow size={30} aria-hidden />
          <strong>No nodes on the canvas</strong>
          <span>
            {readOnly
              ? 'This definition contains no nodes.'
              : 'Add a trigger from the node library to start.'}
          </span>
        </div>
      )}
    </ReactFlow>
  );
}
