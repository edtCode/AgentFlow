import {
  workflowSchema,
  assertJsonDepth,
  type Workflow,
  type Json,
} from '../../../shared/src/schemas.js';
import { limits } from '../../../shared/src/limits.js';
import { demoNodeAllowed, isDemo } from '../../../shared/src/deployment.js';
import { path } from '../context/variables.js';

export function graph(w: Workflow) {
  const outgoing = new Map(w.nodes.map((n) => [n.id, [] as Workflow['edges']]));
  const incoming = new Map(w.nodes.map((n) => [n.id, [] as Workflow['edges']]));
  const seen = new Set<string>();
  for (const e of w.edges) {
    if (!outgoing.has(e.source) || !incoming.has(e.target))
      throw new Error('Missing edge endpoint');
    if (e.source === e.target) throw new Error('Self edge');
    const key = `${e.source}:${e.target}:${e.sourcePort}`;
    if (seen.has(key)) throw new Error('Duplicate edge');
    seen.add(key);
    outgoing.get(e.source)!.push(e);
    incoming.get(e.target)!.push(e);
  }
  const indegree = new Map(
    [...incoming].map(([id, edges]) => [id, edges.length]),
  );
  const outdegree = new Map(
    [...outgoing].map(([id, edges]) => [id, edges.length]),
  );
  const roots = [...indegree].filter(([, d]) => d === 0).map(([id]) => id);
  const leaves = [...outdegree].filter(([, d]) => d === 0).map(([id]) => id);
  const degrees = new Map(indegree);
  const order = [...roots];
  for (let i = 0; i < order.length; i++) {
    for (const e of outgoing.get(order[i]!)!) {
      const d = degrees.get(e.target)! - 1;
      degrees.set(e.target, d);
      if (!d) order.push(e.target);
    }
  }
  if (order.length !== w.nodes.length) throw new Error('Cyclic graph');
  return { incoming, outgoing, indegree, outdegree, roots, leaves, order };
}
export function reachable(w: Workflow, start: string) {
  const { outgoing } = graph(w);
  const found = new Set([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++)
    for (const e of outgoing.get(queue[i]!) ?? [])
      if (!found.has(e.target)) {
        found.add(e.target);
        queue.push(e.target);
      }
  return found;
}
export function ancestors(w: Workflow, id: string): Set<string> {
  const { incoming } = graph(w);
  const found = new Set<string>();
  const queue = [id];
  for (let i = 0; i < queue.length; i++)
    for (const e of incoming.get(queue[i]!) ?? [])
      if (!found.has(e.source)) {
        found.add(e.source);
        queue.push(e.source);
      }
  return found;
}
export interface ConfigValidator {
  validate(type: string, config: unknown): unknown;
}
export function validateWorkflow(
  raw: unknown,
  registry: ConfigValidator,
): Workflow {
  assertJsonDepth(raw);
  const w = workflowSchema.parse(raw);
  const cap = limits();
  if (
    isDemo() &&
    (w.nodes.length > 15 ||
      w.settings.timeoutMs > 3600000 ||
      w.nodes.some((n) => n.retry.maxAttempts > 3))
  )
    throw new Error('Workflow exceeds demo limits');
  if (
    w.nodes.length > cap.MAX_GRAPH_NODES ||
    w.edges.length > cap.MAX_GRAPH_EDGES ||
    w.settings.timeoutMs > cap.MAX_WORKFLOW_MS ||
    w.nodes.some(
      (n) =>
        n.timeoutMs > cap.MAX_TASK_MS ||
        n.retry.maxAttempts > cap.MAX_RETRY_ATTEMPTS,
    )
  )
    throw new Error('Workflow exceeds configured resource limits');
  if (new Set(w.nodes.map((n) => n.id)).size !== w.nodes.length)
    throw new Error('Duplicate node ID');
  const g = graph(w);
  const triggers = w.nodes.filter((n) => n.type.endsWith('_trigger'));
  if (
    triggers.length !== 1 ||
    g.roots.length !== 1 ||
    g.roots[0] !== triggers[0]!.id
  )
    throw new Error('Exactly one root trigger required');
  if (reachable(w, triggers[0]!.id).size !== w.nodes.length)
    throw new Error('Unreachable nodes');
  const types = new Map(w.nodes.map((n) => [n.id, n.type]));
  for (const e of w.edges) {
    const condition = types.get(e.source) === 'condition';
    if (condition === (e.sourcePort === 'default'))
      throw new Error('Invalid output port');
  }
  for (const n of w.nodes) {
    if (isDemo() && !demoNodeAllowed(n.type, n.config))
      throw new Error('Node is not allowed in demo mode');
    registry.validate(n.type, n.config);
    const allowed = ancestors(w, n.id);
    const pending: Json[] = [n.config];
    while (pending.length) {
      const value = pending.pop()!;
      if (typeof value === 'string' && value.includes('{{')) {
        if (
          !/^\{\{(?:trigger\.input|nodes\.[\w-]+\.output)(?:\.[\w-]+)*\}\}$/.test(
            value,
          )
        )
          throw new Error('Invalid variable reference');
        path({}, value.slice(2, -2));
        const match = /^\{\{nodes\.([\w-]+)\.output/.exec(value);
        if (match && !allowed.has(match[1]!))
          throw new Error('Reference must target an upstream node');
      } else if (value && typeof value === 'object')
        pending.push(...Object.values(value));
    }
  }
  return w;
}
