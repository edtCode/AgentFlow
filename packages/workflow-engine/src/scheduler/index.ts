import { type Tx, one, Prisma } from '../../../database/src/index.js';
import { type Json, type Workflow } from '../../../shared/src/schemas.js';
import { terminal, assertTransition } from '../state-machine/index.js';
import type { Run, NodeRun } from '../types/index.js';
import { graph } from '../graph/index.js';
export async function event(
  tx: Tx,
  run: Pick<Run, 'id' | 'workspace_id'>,
  type: string,
  nodeId?: string,
  metadata: Record<string, Json> = {},
) {
  await tx.$executeRaw`INSERT INTO execution_events(run_id,workspace_id,node_id,type,metadata)
    VALUES (${run.id}::uuid,${run.workspace_id}::uuid,${nodeId ?? null},${type},${JSON.stringify(metadata)}::jsonb)`;
}
export async function lockRun(tx: Tx, id: string): Promise<Run> {
  const run = await one<Run>(
    tx,
    Prisma.sql`SELECT r.*,v.definition FROM workflow_runs r JOIN workflow_versions v ON v.id=r.version_id WHERE r.id=${id}::uuid`,
  );
  await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${run.workspace_id}::uuid FOR UPDATE`;
  return one<Run>(
    tx,
    Prisma.sql`SELECT r.*,v.definition FROM workflow_runs r JOIN workflow_versions v ON v.id=r.version_id WHERE r.id=${id}::uuid FOR UPDATE OF r`,
  );
}
export async function transition(
  tx: Tx,
  run: Run,
  node: NodeRun,
  to: string,
  meta: Record<string, Json> = {},
) {
  assertTransition(node.status, to);
  if (node.status === to) return;
  if (node.status === 'WAITING' && node.waiting_kind === 'APPROVAL') {
    if (to === 'FAILED' || to === 'CANCELLED') {
      const changed = await tx.approval.updateMany({
        where: { nodeRunId: node.id, status: 'PENDING' },
        data: { status: 'CANCELLED', decidedAt: new Date() },
      });
      if (changed.count)
        await event(tx, run, 'APPROVAL_CANCELLED', node.node_id);
    }
    await tx.$executeRaw`UPDATE node_runs SET waiting_kind=NULL WHERE id=${node.id}::uuid`;
    node.waiting_kind = null;
  }
  await tx.$executeRaw`UPDATE node_runs SET status=${to} WHERE id=${node.id}::uuid`;
  node.status = to;
  await event(
    tx,
    run,
    to === 'RUNNING' ? 'NODE_STARTED' : `NODE_${to}`,
    node.node_id,
    meta,
  );
  if (to === 'REQUIRES_RECONCILIATION')
    await event(tx, run, 'RECONCILIATION_REQUIRED', node.node_id);
}
export function eligibility(
  w: Workflow,
  nodeId: string,
  rows: NodeRun[],
): 'WAIT' | 'READY' | 'SKIPPED' {
  const edges = graph(w).incoming.get(nodeId)!;
  if (!edges.length) return 'READY';
  const parents = new Map(rows.map((r) => [r.node_id, r]));
  if (edges.some((e) => !terminal.has(parents.get(e.source)!.status)))
    return 'WAIT';
  const active = edges.filter((e) => {
    const p = parents.get(e.source)!;
    return (
      p.status !== 'SKIPPED' &&
      (p.status !== 'SUCCEEDED' || p.ports.includes(e.sourcePort))
    );
  });
  const node = w.nodes.find((n) => n.id === nodeId)!;
  if (
    node.type === 'merge' &&
    node.config.policy === 'ALL_SUCCESS' &&
    edges.some(
      (e) =>
        parents.get(e.source)!.status !== 'SUCCEEDED' ||
        !parents.get(e.source)!.ports.includes(e.sourcePort),
    )
  )
    return 'SKIPPED';
  if (
    !active.length ||
    active.some((e) => parents.get(e.source)!.status !== 'SUCCEEDED')
  )
    return 'SKIPPED';
  return 'READY';
}
export async function schedule(tx: Tx, run: Run) {
  if (terminal.has(run.status)) return;
  const nodes = await tx.$queryRaw<
    NodeRun[]
  >`SELECT * FROM node_runs WHERE run_id=${run.id}::uuid ORDER BY node_id FOR UPDATE`;
  const timedOut = run.deadline.getTime() <= Date.now();
  const failed = nodes.some(
    (n) => n.status === 'FAILED' || n.status === 'REQUIRES_RECONCILIATION',
  );
  const stop =
    run.cancel_requested ||
    timedOut ||
    (failed && run.definition.settings.failurePolicy === 'fail_fast');
  if (timedOut && !run.cancel_requested) {
    await tx.$executeRaw`UPDATE workflow_runs SET cancel_requested=true WHERE id=${run.id}::uuid`;
    run.cancel_requested = true;
    await event(tx, run, 'WORKFLOW_DEADLINE_EXCEEDED');
  }
  // Traverse topological order only to propagate decisions; rows remain authoritative.
  const byId = new Map(nodes.map((n) => [n.node_id, n]));
  for (const id of graph(run.definition).order) {
    const n = byId.get(id)!;
    if (
      stop &&
      ['PENDING', 'READY', 'WAITING', 'RETRY_SCHEDULED'].includes(n.status)
    ) {
      await transition(tx, run, n, timedOut ? 'FAILED' : 'CANCELLED');
      continue;
    }
    if (n.status !== 'PENDING') continue;
    const decision = eligibility(run.definition, id, nodes);
    if (decision !== 'WAIT') await transition(tx, run, n, decision);
  }
  const allDone = nodes.every((n) => terminal.has(n.status));
  let status: string;
  if (allDone) {
    status = nodes.some((n) => n.status === 'REQUIRES_RECONCILIATION')
      ? 'REQUIRES_RECONCILIATION'
      : timedOut || nodes.some((n) => n.status === 'FAILED')
        ? 'FAILED'
        : run.cancel_requested || nodes.some((n) => n.status === 'CANCELLED')
          ? 'CANCELLED'
          : 'SUCCEEDED';
  } else
    status = nodes.some((n) => ['READY', 'RUNNING'].includes(n.status))
      ? 'RUNNING'
      : 'WAITING';
  if (status !== run.status) {
    assertTransition(run.status, status, 'run');
    await tx.$executeRaw`UPDATE workflow_runs SET status=${status},finished_at=${allDone ? new Date() : null} WHERE id=${run.id}::uuid`;
    run.status = status;
    await event(
      tx,
      run,
      status === 'RUNNING' ? 'WORKFLOW_STARTED' : `WORKFLOW_${status}`,
    );
  }
}
