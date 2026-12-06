import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  db,
  transaction,
  Prisma,
  one,
  type Tx,
} from '../../../../packages/database/src/index.js';
import {
  uuid,
  workflowSchema,
  boundedJson,
  type Workflow,
} from '../../../../packages/shared/src/schemas.js';
import { AppError } from '../../../../packages/shared/src/errors.js';
import { validateWorkflow } from '../../../../packages/workflow-engine/src/graph/index.js';
import type { Engine } from '../../../../packages/workflow-engine/src/index.js';
import { membership } from '../auth/index.js';
import { pagination } from '../middleware/pagination.js';
import {
  demoNodeAllowed,
  isDemo,
} from '../../../../packages/shared/src/deployment.js';
export { pagination };
export interface WorkflowRow {
  id: string;
  workspace_id: string;
  name: string;
  draft: Workflow;
  latest_version: number;
}
export async function authorizedWorkflow(
  id: string,
  user: string,
  minimum = 'VIEWER',
  tx: Tx = db,
) {
  const rows = await tx.$queryRaw<
    WorkflowRow[]
  >`SELECT * FROM workflows WHERE id=${uuid.parse(id)}::uuid AND archived_at IS NULL`;
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND');
  await membership(tx, rows[0].workspace_id, user, minimum);
  return rows[0];
}
export function idempotency(req: Request) {
  return z
    .string()
    .min(1)
    .max(200)
    .parse(req.get('Idempotency-Key') ?? randomUUID());
}
export function workflowRouter(engine: Engine) {
  function demoDraft(draft: Workflow) {
    if (
      isDemo() &&
      (draft.nodes.length > 15 ||
        draft.settings.timeoutMs > 3600000 ||
        draft.nodes.some(
          (node) =>
            node.retry.maxAttempts > 3 ||
            !demoNodeAllowed(node.type, node.config),
        ))
    )
      throw new AppError(403, 'DEMO_POLICY');
  }
  function validate(raw: unknown) {
    try {
      return validateWorkflow(raw, engine.registry);
    } catch {
      throw new AppError(400, 'INVALID_WORKFLOW');
    }
  }
  const r = Router();
  r.post('/workspaces/:workspaceId/workflows', async (req, res) => {
    const workspace = uuid.parse(req.params.workspaceId),
      draft = workflowSchema.parse(req.body);
    demoDraft(draft);
    const row = await transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspace}::uuid FOR UPDATE`;
      await membership(tx, workspace, String(res.locals.userId), 'MEMBER');
      if (
        isDemo() &&
        (await tx.workflow.count({ where: { workspaceId: workspace } })) >= 5
      )
        throw new AppError(429, 'DEMO_WORKFLOW_LIMIT');
      return one<WorkflowRow>(
        tx,
        Prisma.sql`INSERT INTO workflows(workspace_id,name,draft) VALUES (${workspace}::uuid,${draft.name},${JSON.stringify(draft)}::jsonb) RETURNING *`,
      );
    });
    res.status(201).json(row);
  });
  r.get('/workspaces/:workspaceId/workflows', async (req, res) => {
    const workspace = uuid.parse(req.params.workspaceId);
    const p = pagination(req);
    await membership(db, workspace, String(res.locals.userId));
    const search = z
      .string()
      .max(200)
      .parse(req.query.search ?? '');
    res.json(
      await db.$queryRaw`SELECT * FROM workflows WHERE workspace_id=${workspace}::uuid AND archived_at IS NULL AND name ILIKE ${`%${search}%`} ORDER BY created_at ${p.direction},id ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`,
    );
  });
  r.get('/workflows/:workflowId', async (req, res) =>
    res.json(
      await authorizedWorkflow(
        String(req.params.workflowId),
        String(res.locals.userId),
      ),
    ),
  );
  r.put('/workflows/:workflowId', async (req, res) => {
    const draft = workflowSchema.parse(req.body);
    demoDraft(draft);
    await transaction(async (tx) => {
      const w = await authorizedWorkflow(
        String(req.params.workflowId),
        String(res.locals.userId),
        'MEMBER',
        tx,
      );
      await tx.$executeRaw`UPDATE workflows SET draft=${JSON.stringify(draft)}::jsonb,name=${draft.name} WHERE id=${w.id}::uuid`;
    });
    res.json({ updated: true });
  });
  r.delete('/workflows/:workflowId', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
      'MEMBER',
    );
    await db.$executeRaw`UPDATE workflows SET archived_at=now() WHERE id=${w.id}::uuid`;
    await db.$executeRaw`UPDATE triggers SET enabled=false WHERE workflow_id=${w.id}::uuid`;
    res.status(204).end();
  });
  r.post('/workflows/:workflowId/validate', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
    );
    validate(w.draft);
    res.json({ valid: true });
  });
  r.post('/workflows/:workflowId/publish', async (req, res) => {
    const version = await transaction(async (tx) => {
      const initial = await authorizedWorkflow(
        String(req.params.workflowId),
        String(res.locals.userId),
        'MEMBER',
        tx,
      );
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${initial.workspace_id}::uuid FOR UPDATE`;
      const w = await one<WorkflowRow>(
        tx,
        Prisma.sql`SELECT * FROM workflows WHERE id=${initial.id}::uuid AND archived_at IS NULL FOR UPDATE`,
      );
      const definition = validate(w.draft);
      const v = await one<{ id: string; version: number }>(
        tx,
        Prisma.sql`INSERT INTO workflow_versions(workspace_id,workflow_id,version,definition) VALUES (${w.workspace_id}::uuid,${w.id}::uuid,${w.latest_version + 1},${JSON.stringify(definition)}::jsonb) RETURNING *`,
      );
      await tx.$executeRaw`UPDATE workflows SET latest_version=${v.version} WHERE id=${w.id}::uuid`;
      await tx.$executeRaw`INSERT INTO audit_logs(workspace_id,user_id,action,resource_id) VALUES (${w.workspace_id}::uuid,${String(res.locals.userId)}::uuid,'WORKFLOW_PUBLISHED',${v.id}::uuid)`;
      return v;
    });
    res.status(201).json(version);
  });
  r.get('/workflows/:workflowId/versions', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
    );
    const p = pagination(req);
    res.json(
      await db.$queryRaw`SELECT * FROM workflow_versions WHERE workflow_id=${w.id}::uuid ORDER BY version ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`,
    );
  });
  r.get('/workflows/:workflowId/versions/:version', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
    );
    const version = z.coerce
      .number()
      .int()
      .positive()
      .parse(req.params.version);
    const rows = await db.$queryRaw<
      WorkflowRow[]
    >`SELECT * FROM workflow_versions WHERE workflow_id=${w.id}::uuid AND version=${version}`;
    if (!rows[0]) throw new AppError(404, 'NOT_FOUND');
    res.json(rows[0]);
  });
  r.post('/workflows/:workflowId/execute', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
      'MEMBER',
    );
    const body = z
      .object({
        input: z.unknown().default({}),
        version: z.number().int().positive().optional(),
      })
      .strict()
      .parse(req.body ?? {});
    const versions = await db.$queryRaw<
      { id: string; definition: Workflow }[]
    >`SELECT id,definition FROM workflow_versions WHERE workflow_id=${w.id}::uuid AND version=${body.version ?? w.latest_version}`;
    if (!versions[0]) throw new AppError(409, 'UNPUBLISHED_WORKFLOW');
    if (!versions[0].definition.nodes.some((n) => n.type === 'manual_trigger'))
      throw new AppError(409, 'NOT_MANUAL_WORKFLOW');
    res
      .status(202)
      .json(
        await engine.start(
          versions[0].id,
          boundedJson(body.input),
          idempotency(req),
        ),
      );
  });
  return r;
}
