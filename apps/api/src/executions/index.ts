import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../../../packages/database/src/index.js';
import { uuid } from '../../../../packages/shared/src/schemas.js';
import { AppError } from '../../../../packages/shared/src/errors.js';
import type { Run } from '../../../../packages/workflow-engine/src/types/index.js';
import type { Engine } from '../../../../packages/workflow-engine/src/index.js';
import { membership } from '../auth/index.js';
import {
  pagination,
  authorizedWorkflow,
  idempotency,
} from '../workflows/index.js';
async function authorizedRun(id: string, user: string, minimum = 'VIEWER') {
  const rows = await db.$queryRaw<
    Run[]
  >`SELECT * FROM workflow_runs WHERE id=${uuid.parse(id)}::uuid`;
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND');
  await membership(db, rows[0].workspace_id, user, minimum);
  return rows[0];
}
export function executionRouter(engine: Engine) {
  const r = Router();
  for (const scope of ['workspaces', 'workflows'])
    r.get(`/${scope}/:id/runs`, async (req, res) => {
      const id = uuid.parse(req.params.id);
      const p = pagination(req);
      const workspace =
        scope === 'workspaces'
          ? id
          : (await authorizedWorkflow(id, String(res.locals.userId)))
              .workspace_id;
      await membership(db, workspace, String(res.locals.userId));
      const status = z
        .enum([
          'QUEUED',
          'RUNNING',
          'WAITING',
          'SUCCEEDED',
          'FAILED',
          'CANCELLED',
          'REQUIRES_RECONCILIATION',
        ])
        .optional()
        .parse(req.query.status);
      res.json(
        scope === 'workspaces'
          ? await db.$queryRaw`SELECT * FROM workflow_runs WHERE workspace_id=${id}::uuid AND (${status ?? null}::text IS NULL OR status=${status ?? null}) ORDER BY created_at ${p.direction},id ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`
          : await db.$queryRaw`SELECT * FROM workflow_runs WHERE workflow_id=${id}::uuid AND (${status ?? null}::text IS NULL OR status=${status ?? null}) ORDER BY created_at ${p.direction},id ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`,
      );
    });
  r.get('/runs/:runId', async (req, res) =>
    res.json(
      await authorizedRun(String(req.params.runId), String(res.locals.userId)),
    ),
  );
  r.get('/runs/:runId/nodes', async (req, res) => {
    const run = await authorizedRun(
      String(req.params.runId),
      String(res.locals.userId),
    );
    res.json(
      await db.$queryRaw`SELECT * FROM node_runs WHERE run_id=${run.id}::uuid ORDER BY node_id`,
    );
  });
  r.get('/runs/:runId/events', async (req, res) => {
    const run = await authorizedRun(
      String(req.params.runId),
      String(res.locals.userId),
    );
    const p = pagination(req);
    const cursor = z
      .string()
      .regex(/^\d{1,19}$/)
      .parse(req.query.after ?? '0');
    const rows = await db.$queryRaw<
      { id: bigint }[]
    >`SELECT * FROM execution_events WHERE run_id=${run.id}::uuid AND id>${BigInt(cursor)} ORDER BY id LIMIT ${p.limit}`;
    res.json({
      items: rows.map((v) => ({ ...v, id: String(v.id) })),
      nextCursor: rows.length ? String(rows.at(-1)!.id) : null,
    });
  });
  r.get('/runs/:runId/nodes/:nodeId/attempts', async (req, res) => {
    const run = await authorizedRun(
      String(req.params.runId),
      String(res.locals.userId),
    );
    const p = pagination(req);
    res.json(
      await db.$queryRaw`SELECT a.* FROM task_attempts a JOIN node_runs n ON n.id=a.node_run_id WHERE n.run_id=${run.id}::uuid AND n.node_id=${String(req.params.nodeId)} ORDER BY a.attempt LIMIT ${p.limit} OFFSET ${p.offset}`,
    );
  });
  r.post('/runs/:runId/cancel', async (req, res) => {
    const run = await authorizedRun(
      String(req.params.runId),
      String(res.locals.userId),
      'MEMBER',
    );
    await engine.cancel(run.id);
    res.status(202).json({ requested: true });
  });
  r.post('/runs/:runId/retry', async (req, res) => {
    const run = await authorizedRun(
      String(req.params.runId),
      String(res.locals.userId),
      'MEMBER',
    );
    if (
      !['FAILED', 'CANCELLED', 'REQUIRES_RECONCILIATION'].includes(run.status)
    )
      throw new AppError(409, 'RUN_NOT_RETRYABLE');
    const { acknowledgeSideEffects } = z
      .object({ acknowledgeSideEffects: z.literal(true) })
      .parse(req.body);
    if (acknowledgeSideEffects)
      res
        .status(202)
        .json(
          await engine.start(
            run.version_id,
            run.input,
            idempotency(req),
            run.id,
          ),
        );
  });
  return r;
}
