import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  db,
  transaction,
  one,
  Prisma,
} from '../../../../packages/database/src/index.js';
import { config } from '../../../../packages/shared/src/config.js';
import {
  uuid,
  boundedJson,
  type Workflow,
  type Json,
} from '../../../../packages/shared/src/schemas.js';
import { AppError } from '../../../../packages/shared/src/errors.js';
import { fingerprint } from '../../../../packages/workflow-engine/src/retry/index.js';
import {
  scheduleConfig,
  nextOccurrence,
} from '../../../../packages/workflow-engine/src/triggers/index.js';
import type { Engine } from '../../../../packages/workflow-engine/src/index.js';
import { authorizedWorkflow, pagination } from '../workflows/index.js';
import { membership } from '../auth/index.js';
const triggerCreate = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('webhook'),
      version: z.number().int().positive().optional(),
      config: z.object({}).strict().default({}),
    })
    .strict(),
  z
    .object({
      kind: z.literal('schedule'),
      version: z.number().int().positive().optional(),
      config: scheduleConfig,
    })
    .strict(),
]);
export function signingKey(id: string) {
  return createHmac('sha256', config().WEBHOOK_SECRET)
    .update(`webhook:${id}`)
    .digest('hex');
}
interface Trigger {
  id: string;
  workspace_id: string;
  workflow_id: string;
  version_id: string;
  kind: string;
  enabled: boolean;
  config: Json;
}
async function authorizedTrigger(id: string, user: string) {
  const rows = await db.$queryRaw<
    Trigger[]
  >`SELECT * FROM triggers WHERE id=${uuid.parse(id)}::uuid`;
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND');
  await membership(db, rows[0].workspace_id, user, 'MEMBER');
  return rows[0];
}
export function triggerRouter() {
  const r = Router();
  r.post('/workflows/:workflowId/triggers', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
      'MEMBER',
    );
    const b = triggerCreate.parse(req.body);
    const versions = await db.$queryRaw<
      { id: string; definition: Workflow }[]
    >`SELECT * FROM workflow_versions WHERE workflow_id=${w.id}::uuid AND version=${b.version ?? w.latest_version}`;
    if (
      !versions[0] ||
      !versions[0].definition.nodes.some((n) => n.type === `${b.kind}_trigger`)
    )
      throw new AppError(409, 'TRIGGER_TYPE_MISMATCH');
    const next = b.kind === 'schedule' ? nextOccurrence(b.config) : null;
    const t = await one<Trigger>(
      db,
      Prisma.sql`INSERT INTO triggers(workspace_id,workflow_id,version_id,kind,config,next_at) VALUES (${w.workspace_id}::uuid,${w.id}::uuid,${versions[0].id}::uuid,${b.kind},${JSON.stringify(b.config)}::jsonb,${next}) RETURNING *`,
    );
    // Signing keys are provisioned out-of-band by the CLI, never by normal API responses.
    res.status(201).json(t);
  });
  r.get('/workflows/:workflowId/triggers', async (req, res) => {
    const w = await authorizedWorkflow(
      String(req.params.workflowId),
      String(res.locals.userId),
    );
    const p = pagination(req);
    res.json(
      await db.$queryRaw`SELECT * FROM triggers WHERE workflow_id=${w.id}::uuid ORDER BY created_at ${p.direction},id ${p.direction} LIMIT ${p.limit} OFFSET ${p.offset}`,
    );
  });
  r.patch('/triggers/:triggerId', async (req, res) => {
    const t = await authorizedTrigger(
      String(req.params.triggerId),
      String(res.locals.userId),
    );
    const b = z
      .object({ enabled: z.boolean(), config: z.unknown().optional() })
      .strict()
      .parse(req.body);
    const c =
      t.kind === 'schedule'
        ? scheduleConfig.parse(b.config ?? t.config)
        : z
            .object({})
            .strict()
            .parse(b.config ?? t.config);
    await db.$executeRaw`UPDATE triggers SET enabled=${b.enabled},config=${JSON.stringify(c)}::jsonb,next_at=${t.kind === 'schedule' ? nextOccurrence(scheduleConfig.parse(c)) : null} WHERE id=${t.id}::uuid`;
    res.json({ updated: true });
  });
  r.delete('/triggers/:triggerId', async (req, res) => {
    const t = await authorizedTrigger(
      String(req.params.triggerId),
      String(res.locals.userId),
    );
    await db.$executeRaw`UPDATE triggers SET enabled=false WHERE id=${t.id}::uuid`;
    res.status(204).end();
  });
  return r;
}
export function webhookHandler(engine: Engine): RequestHandler[] {
  return [
    rateLimit({
      windowMs: 60000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
    async (req, res) => {
      const id = uuid.parse(req.params.webhookId);
      const timestamp = z
        .string()
        .regex(/^\d{10}$/)
        .parse(req.get('X-AgentFlow-Timestamp'));
      const eventId = z
        .string()
        .min(1)
        .max(200)
        .parse(req.get('X-AgentFlow-Event'));
      const signature = req.get('X-AgentFlow-Signature') ?? '';
      if (
        Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
        !/^[a-f0-9]{64}$/.test(signature)
      )
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE');
      const raw = req.body as unknown;
      if (!Buffer.isBuffer(raw)) throw new AppError(400, 'JSON_BODY_REQUIRED');
      const expected = createHmac('sha256', signingKey(id))
        .update(`${timestamp}.${eventId}.`)
        .update(raw)
        .digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
        throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE');
      let input: Json;
      try {
        input = boundedJson(JSON.parse(raw.toString('utf8')));
      } catch {
        throw new AppError(400, 'INVALID_JSON');
      }
      const result = await enqueueWebhook(engine, id, eventId, input);
      res.status(202).json(result);
    },
  ];
}

export async function enqueueWebhook(
  engine: Engine,
  id: string,
  eventId: string,
  input: Json,
  authorize?: (workspaceId: string) => void,
) {
  return transaction(async (tx) => {
    const triggers = await tx.$queryRaw<
      Trigger[]
    >`SELECT * FROM triggers WHERE id=${id}::uuid AND kind='webhook' AND enabled`;
    const t = triggers[0];
    if (!t) throw new AppError(404, 'NOT_FOUND');
    await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${t.workspace_id}::uuid FOR UPDATE`;
    authorize?.(t.workspace_id);
    const current =
      await tx.$queryRaw`SELECT id FROM triggers WHERE id=${id}::uuid AND enabled FOR UPDATE`;
    if (!Array.isArray(current) || !current.length)
      throw new AppError(404, 'NOT_FOUND');
    const fp = fingerprint(input);
    const receipts = await tx.$queryRaw<
      { fingerprint: string; run_id: string }[]
    >`SELECT * FROM webhook_receipts WHERE trigger_id=${id}::uuid AND event_id=${eventId}`;
    if (receipts[0]) {
      if (receipts[0].fingerprint !== fp)
        throw new AppError(409, 'WEBHOOK_EVENT_CONFLICT');
      return { id: receipts[0].run_id, duplicate: true };
    }
    const run = await engine.startIn(
      tx,
      t.version_id,
      input,
      `webhook:${id}:${eventId}`,
    );
    await tx.$executeRaw`INSERT INTO webhook_receipts(trigger_id,event_id,fingerprint,run_id) VALUES (${id}::uuid,${eventId},${fp},${run.id}::uuid)`;
    return run;
  });
}
