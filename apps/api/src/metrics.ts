import { createHash, timingSafeEqual } from 'node:crypto';
import type { Express } from 'express';
import { db } from '../../../packages/database/src/index.js';
import { AppError } from '../../../packages/shared/src/errors.js';

const digest = (s: string) => createHash('sha256').update(s).digest();
let cache: { expires: number; response: Promise<string> } | undefined;

async function collect() {
  const rows = await db.$queryRaw<{ name: string; value: number }[]>`
    WITH cutoff AS (SELECT clock_timestamp()-interval '15 minutes' AS since),
      queue AS (
        SELECT count(*) FILTER(WHERE status='READY') AS ready,
          count(*) FILTER(WHERE status='RUNNING') AS running,
          count(DISTINCT worker_id) FILTER(WHERE status='RUNNING' AND lease_until>clock_timestamp()) AS busy_workers
        FROM node_runs WHERE status IN ('READY','RUNNING')
      ),
      attempts AS (
        SELECT count(*) AS total, avg(duration_ms)::float8 AS latency,
          count(*) FILTER(WHERE retry_at IS NOT NULL AND error_class='RETRYABLE') AS retries
        FROM task_attempts,cutoff WHERE completed_at>=since
      ),
      runs AS (
        SELECT count(*) AS total, avg(extract(epoch FROM finished_at-created_at)*1000)::float8 AS latency
        FROM workflow_runs,cutoff WHERE finished_at>=since
      ),
      events AS (
        SELECT count(*) FILTER(WHERE type='WORKER_LEASE_EXPIRED') AS lease_recovered,
          count(*) FILTER(WHERE type='AGENT_DECISION') AS iterations,
          count(*) FILTER(WHERE type='TOOL_COMPLETED') AS tools_completed,
          count(*) FILTER(WHERE type='TOOL_STARTED') AS tools_started
        FROM execution_events,cutoff WHERE created_at>=since
      ),
      usage AS (
        SELECT sum(total_tokens) AS tokens, sum(cost_micros) AS cost,
          avg(latency_ms)::float8 AS latency, count(*) FILTER(WHERE total_tokens IS NULL) AS unknown
        FROM ai_usage,cutoff WHERE created_at>=since
      ),
      approvals AS (
        SELECT avg(extract(epoch FROM decided_at-created_at)*1000)::float8 AS waiting
        FROM approvals,cutoff WHERE decided_at>=since
      )
    SELECT measurements.name,COALESCE(measurements.value,0)::float8 AS value
    FROM queue,attempts,runs,events,usage,approvals,
    LATERAL (VALUES
      ('queue_ready',queue.ready),('tasks_running',queue.running),('workers_busy',queue.busy_workers),
      ('attempts_15m',attempts.total),('task_latency_ms_15m',attempts.latency),('retries_15m',attempts.retries),
      ('workflows_15m',runs.total),('workflow_latency_ms_15m',runs.latency),
      ('expired_leases_15m',events.lease_recovered),('agent_iterations_15m',events.iterations),
      ('tools_completed_15m',events.tools_completed),('tools_started_15m',events.tools_started),
      ('ai_reported_tokens_15m',usage.tokens),('ai_estimated_usd_micros_15m',usage.cost),
      ('ai_latency_ms_15m',usage.latency),('ai_unknown_usage_15m',usage.unknown),
      ('approval_wait_ms_15m',approvals.waiting)
    ) measurements(name,value)`;
  return rows
    .map(
      ({ name, value }) =>
        `# TYPE agentflow_${name} gauge\nagentflow_${name} ${value}\n`,
    )
    .join('');
}

export function addMetrics(app: Express) {
  app.get('/metrics', async (req, res) => {
    const token = process.env.METRICS_TOKEN;
    if (!token || token.length < 32) throw new AppError(404, 'NOT_FOUND');
    if (
      !timingSafeEqual(
        digest(req.get('Authorization') ?? ''),
        digest(`Bearer ${token}`),
      )
    )
      throw new AppError(401, 'UNAUTHENTICATED');
    if (!cache || cache.expires < Date.now())
      cache = { expires: Date.now() + 10000, response: collect() };
    res
      .set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(await cache.response);
  });
}
