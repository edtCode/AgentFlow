import { type Tx, Prisma, one } from '../../database/src/index.js';
import { AppError, ExecutionError } from '../../shared/src/errors.js';
import { boundedJson } from '../../shared/src/schemas.js';
import type { NodeRun, Run } from './types/index.js';
import type { ApprovalRequest } from './registry/index.js';
import { fingerprint } from './retry/index.js';
import { event, schedule, transition } from './scheduler/index.js';
import { terminal } from './state-machine/index.js';

export function approvalDigest(scope: {
  workspaceId: string;
  runId: string;
  nodeRunId: string;
  versionId: string;
  agentRunId?: string | null;
  expiresAt: Date;
  actionKey: string;
  action: unknown;
}) {
  return fingerprint([
    scope.workspaceId,
    scope.runId,
    scope.nodeRunId,
    scope.versionId,
    scope.agentRunId ?? null,
    scope.actionKey,
    scope.expiresAt.toISOString(),
    scope.action,
  ]);
}

export async function suspendForApproval(
  tx: Tx,
  run: Run,
  node: NodeRun,
  request: ApprovalRequest,
) {
  const { expires } = await one<{ expires: Date }>(
    tx,
    Prisma.sql`
    SELECT date_trunc('milliseconds', LEAST(${run.deadline}::timestamptz,
      clock_timestamp()+${request.ttlMs}*interval '1 millisecond')) AS expires
  `,
  );
  const action = boundedJson(request.action, 16384);
  if (action === null)
    throw new ExecutionError('PERMANENT', 'INVALID_APPROVAL_ACTION');
  const scope = {
    workspaceId: run.workspace_id,
    runId: run.id,
    nodeRunId: node.id,
    agentRunId: request.agentRunId,
    actionKey: request.key,
    action,
    expiresAt: expires,
  };
  const approval = await tx.approval.create({
    data: {
      ...scope,
      digest: approvalDigest({ ...scope, versionId: run.version_id }),
    },
    select: { id: true },
  });
  await event(tx, run, 'APPROVAL_REQUESTED', node.node_id, {
    approvalId: approval.id,
  });
  return expires;
}

export async function decideApproval(
  tx: Tx,
  run: Run,
  approvalId: string,
  actor: string,
  decision: 'APPROVED' | 'REJECTED',
  digest: string,
  reason?: string,
) {
  const approval = await tx.approval.findFirst({
    where: { id: approvalId, workspaceId: run.workspace_id, runId: run.id },
  });
  if (!approval) throw new AppError(404, 'NOT_FOUND');
  if (
    approval.digest !== digest ||
    approvalDigest({ ...approval, versionId: run.version_id }) !== digest
  )
    throw new AppError(409, 'APPROVAL_ACTION_MISMATCH');
  if (approval.status === decision && approval.decidedBy === actor)
    return approval;
  const node = await one<NodeRun>(
    tx,
    Prisma.sql`SELECT * FROM node_runs WHERE id=${approval.nodeRunId}::uuid FOR UPDATE`,
  );
  if (
    approval.status !== 'PENDING' ||
    node.status !== 'WAITING' ||
    node.waiting_kind !== 'APPROVAL' ||
    terminal.has(run.status) ||
    run.cancel_requested
  )
    throw new AppError(409, 'APPROVAL_NOT_PENDING');
  const { live } = await one<{ live: boolean }>(
    tx,
    Prisma.sql`
    SELECT clock_timestamp()<LEAST(${approval.expiresAt}::timestamptz, ${run.deadline}::timestamptz) AS live`,
  );
  if (!live) throw new AppError(409, 'APPROVAL_EXPIRED');
  const updated = await tx.approval.update({
    where: { id: approvalId },
    data: { status: decision, decidedBy: actor, decidedAt: new Date(), reason },
  });
  await tx.auditLog.create({
    data: {
      workspaceId: run.workspace_id,
      userId: actor,
      resourceId: approvalId,
      action: `APPROVAL_${decision}`,
    },
  });
  await event(tx, run, `APPROVAL_${decision}`, node.node_id, { approvalId });
  await tx.$executeRaw`UPDATE node_runs SET available_at=clock_timestamp(),
    error=${decision === 'REJECTED' ? '{"kind":"PERMANENT","message":"APPROVAL_REJECTED"}' : null}::jsonb WHERE id=${node.id}::uuid`;
  await transition(tx, run, node, decision === 'APPROVED' ? 'READY' : 'FAILED');
  await schedule(tx, run);
  return updated;
}

export async function expireApproval(tx: Tx, run: Run, node: NodeRun) {
  const expired = await tx.$queryRaw<{ id: string }[]>`
    UPDATE approvals SET status='EXPIRED',decided_at=clock_timestamp()
    WHERE node_run_id=${node.id}::uuid AND status='PENDING' AND expires_at<=clock_timestamp()
    RETURNING id`;
  if (!expired[0]) return;
  await event(tx, run, 'APPROVAL_EXPIRED', node.node_id, {
    approvalId: expired[0].id,
  });
  await tx.$executeRaw`UPDATE node_runs SET error='{"kind":"PERMANENT","message":"APPROVAL_EXPIRED"}'::jsonb WHERE id=${node.id}::uuid`;
  await transition(tx, run, node, 'FAILED');
}
