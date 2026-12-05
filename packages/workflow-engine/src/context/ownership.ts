import type { Tx } from '../../../database/src/index.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import type { ExecutionContext } from '../registry/index.js';
import { lockRun } from '../scheduler/index.js';

/** Serializes executor-side state changes with cancellation and queue settlement. */
export async function lockOwnedExecution(tx: Tx, ctx: ExecutionContext) {
  const run = await lockRun(tx, ctx.runId);
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT n.id FROM node_runs n JOIN workflow_runs r ON r.id=n.run_id
    WHERE n.id=${ctx.nodeRunId}::uuid AND n.run_id=${ctx.runId}::uuid
    AND n.workspace_id=${ctx.workspaceId}::uuid AND n.worker_id=${ctx.workerId}::uuid
    AND n.fence=${ctx.fence} AND n.attempt=${ctx.attempt}
    AND n.status='RUNNING' AND n.lease_until>clock_timestamp()
    AND r.deadline>clock_timestamp() AND NOT r.cancel_requested
    AND NOT EXISTS (
      SELECT 1 FROM node_runs failed WHERE failed.run_id=r.id
      AND failed.status IN ('FAILED','REQUIRES_RECONCILIATION')
      AND ${run.definition.settings.failurePolicy}='fail_fast'
    ) FOR UPDATE OF n`;
  if (!rows.length || ctx.signal.aborted)
    throw new ExecutionError('CANCELLED', 'EXECUTION_NOT_OWNED');
  return run;
}
