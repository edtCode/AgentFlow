import type { Connection, Edge, Node } from '@xyflow/react';
import { createStore } from 'zustand/vanilla';
import type { Schema } from '../lib/api';

// The generated Node enum reflects Part 1. The live registry is authoritative.
export type DefinitionNode = Omit<
  Schema<'Node'>,
  'type' | 'retry' | 'timeoutMs'
> & {
  type: string;
  timeoutMs?: number;
  retry?: Partial<NonNullable<Schema<'Node'>['retry']>>;
};
export type Definition = Omit<Schema<'Workflow'>, 'nodes'> & {
  nodes: DefinitionNode[];
};
export type WireDefinition = Schema<'Workflow'>;
export type CanvasNode = Node<
  { definition: DefinitionNode; ports?: string[]; status?: string },
  'workflow'
>;
export type Graph = {
  nodes: CanvasNode[];
  edges: Edge[];
  properties: Omit<Definition, 'nodes' | 'edges'>;
};
export const blankGraph: Definition = {
  name: 'Untitled workflow',
  schemaVersion: 1,
  nodes: [
    {
      id: 'start',
      type: 'manual_trigger',
      config: {},
      position: { x: 80, y: 100 },
    },
  ],
  edges: [],
};
export function toCanvas(definition: Definition): Graph {
  const { nodes, edges, ...properties } = definition;
  return {
    properties,
    nodes: nodes.map((node, index) => ({
      id: node.id,
      type: 'workflow',
      position: node.position ?? {
        x: 60 + (index % 3) * 250,
        y: 60 + Math.floor(index / 3) * 125,
      },
      data: { definition: node },
    })),
    edges: edges.map((edge) => {
      const sourceHandle = edge.sourcePort ?? 'default';
      return {
        id: `${edge.source}:${sourceHandle}:${edge.target}`,
        source: edge.source,
        target: edge.target,
        sourceHandle,
        label: sourceHandle === 'default' ? undefined : sourceHandle,
      };
    }),
  };
}
export function fromCanvas(graph: Graph): Definition {
  return {
    ...graph.properties,
    nodes: graph.nodes.map(({ position, data }) => ({
      ...data.definition,
      position: { x: position.x, y: position.y },
    })),
    edges: graph.edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      sourcePort: (edge.sourceHandle ?? 'default') as
        | 'default'
        | 'true'
        | 'false',
    })),
  };
}
export function ancestors(
  node: string,
  edges: Pick<Edge, 'source' | 'target'>[],
) {
  const found = new Set<string>();
  const pending = [node];
  while (pending.length) {
    const current = pending.pop();
    for (const { source, target } of edges) {
      if (target === current && !found.has(source)) {
        found.add(source);
        pending.push(source);
      }
    }
  }
  return [...found];
}
export function connectionProblem(connection: Connection, graph: Graph) {
  if (
    connection.target === connection.source ||
    ancestors(connection.source, graph.edges).includes(connection.target)
  )
    return 'This connection would create a cycle.';
  if (
    graph.nodes
      .find((node) => node.id === connection.target)
      ?.data.definition.type.endsWith('_trigger')
  )
    return 'A trigger cannot have an incoming connection.';
  if (
    graph.edges.some(
      (edge) =>
        edge.source === connection.source &&
        edge.target === connection.target &&
        (edge.sourceHandle ?? 'default') ===
          (connection.sourceHandle ?? 'default'),
    )
  )
    return 'That connection already exists.';
  return null;
}
export function definitionFingerprint(definition: Definition) {
  return JSON.stringify(definition, (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
        )
      : value,
  );
}
export function createEditor(initial: Definition) {
  const graph = toCanvas(initial);
  return createStore<{
    graph: Graph;
    saved: string;
    past: Graph[];
    future: Graph[];
    update: (graph: Graph, record?: boolean) => void;
    undo: () => void;
    redo: () => void;
    savedAt: (definition: Definition) => void;
  }>((set) => ({
    graph,
    saved: definitionFingerprint(fromCanvas(graph)),
    past: [],
    future: [],
    update: (graph, record = true) =>
      set((state) =>
        record
          ? { graph, past: [...state.past.slice(-49), state.graph], future: [] }
          : { graph },
      ),
    undo: () =>
      set((state) => {
        const previous = state.past.at(-1);
        return previous
          ? {
              graph: previous,
              past: state.past.slice(0, -1),
              future: [state.graph, ...state.future],
            }
          : state;
      }),
    redo: () =>
      set((state) => {
        const next = state.future[0];
        return next
          ? {
              graph: next,
              past: [...state.past, state.graph],
              future: state.future.slice(1),
            }
          : state;
      }),
    savedAt: (definition) => set({ saved: definitionFingerprint(definition) }),
  }));
}
