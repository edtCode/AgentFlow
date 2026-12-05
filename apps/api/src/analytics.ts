import { Router } from 'express';
import { z } from 'zod';
import { db, Prisma } from '../../../packages/database/src/index.js';
import { AppError } from '../../../packages/shared/src/errors.js';
import { uuid } from '../../../packages/shared/src/schemas.js';
import { membership } from './auth/index.js';
import { pagination } from './middleware/pagination.js';

const dates = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  workflowId: uuid.optional(),
});
const day = 86400000;
export function analyticsRouter() {
  const r = Router();
  r.get('/workspaces/:workspaceId/analytics', async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    await membership(db, workspaceId, String(res.locals.userId));
    const q = dates.parse(req.query),
      p = pagination(req);
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 7 * day);
    if (from >= to || to.getTime() - from.getTime() > 31 * day)
      throw new AppError(400, 'ANALYTICS_DATE_RANGE');
    const scope = Prisma.sql`r.workspace_id=${workspaceId}::uuid
      ${q.workflowId ? Prisma.sql`AND r.workflow_id=${q.workflowId}::uuid` : Prisma.empty}`;
    const window = Prisma.sql`${scope} AND r.created_at>=${from} AND r.created_at<${to}`;
    const threshold = Prisma.sql`u.workspace_id=${workspaceId}::uuid AND u.created_at>=${from} AND u.created_at<${to} AND ${scope}`;
    const usageFields = Prisma.sql`count(*) AS requests, sum(u.input_tokens) AS input_tokens,
      sum(u.output_tokens) AS output_tokens, sum(u.total_tokens) AS total_tokens,
      sum(u.cost_micros) AS estimated_usd_micros, sum(COALESCE(u.cost_micros,u.reserved_micros)) AS committed_or_reserved_usd_micros,
      count(*) FILTER(WHERE u.total_tokens IS NULL) AS missing_token_usage`;
    const [execution, pending, nodes, usage, byModel, byWorkflow] =
      await Promise.all([
        db.$queryRaw`SELECT count(*) AS total, count(*) FILTER(WHERE status='SUCCEEDED') AS successful,
        count(*) FILTER(WHERE status='FAILED') AS failed, count(*) FILTER(WHERE status='CANCELLED') AS cancelled,
        count(*) FILTER(WHERE status='REQUIRES_RECONCILIATION') AS reconciliation,
        (count(*) FILTER(WHERE status='SUCCEEDED'))::float8 / NULLIF(count(finished_at),0) AS success_rate,
        avg(extract(epoch FROM finished_at-created_at)*1000)::float8 AS average_duration_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at-created_at)*1000) AS p95_ms
        FROM workflow_runs r WHERE ${window}`,
        db.$queryRaw`SELECT count(*) AS pending_approvals FROM approvals a
        JOIN workflow_runs r ON r.id=a.run_id WHERE ${scope} AND a.status='PENDING' AND a.expires_at>clock_timestamp()`,
        db.$queryRaw`SELECT n.node_id, count(*) AS total,
        count(*) FILTER(WHERE n.status='FAILED') AS failed,
        count(*) FILTER(WHERE n.status='REQUIRES_RECONCILIATION') AS reconciliation,
        COALESCE(sum(GREATEST(0,n.attempt-1)),0)::bigint AS additional_attempts,
        (SELECT count(*) FROM task_attempts a JOIN node_runs retry ON retry.id=a.node_run_id
          JOIN workflow_runs r ON r.id=retry.run_id WHERE ${window} AND retry.node_id=n.node_id AND a.error_class='RETRYABLE' AND a.retry_at IS NOT NULL) AS scheduled_retries
        FROM node_runs n JOIN workflow_runs r ON r.id=n.run_id WHERE ${window}
        GROUP BY n.node_id ORDER BY failed DESC,n.node_id LIMIT ${p.limit} OFFSET ${p.offset}`,
        db.$queryRaw`SELECT ${usageFields} FROM ai_usage u JOIN workflow_runs r ON r.id=u.run_id WHERE ${threshold}`,
        db.$queryRaw`SELECT u.provider,u.model,${usageFields} FROM ai_usage u JOIN workflow_runs r ON r.id=u.run_id
        WHERE ${threshold} GROUP BY u.provider,u.model ORDER BY requests DESC,u.provider,u.model LIMIT ${p.limit} OFFSET ${p.offset}`,
        db.$queryRaw`SELECT r.workflow_id,${usageFields} FROM ai_usage u JOIN workflow_runs r ON r.id=u.run_id
        WHERE ${threshold} GROUP BY r.workflow_id ORDER BY requests DESC,r.workflow_id LIMIT ${p.limit} OFFSET ${p.offset}`,
      ]);
    res
      .type('json')
      .send(
        JSON.stringify(
          { from, to, execution, pending, nodes, usage, byModel, byWorkflow },
          (_key, value: unknown) =>
            typeof value === 'bigint' || value instanceof Prisma.Decimal
              ? value.toString()
              : value,
        ),
      );
  });
  return r;
}
