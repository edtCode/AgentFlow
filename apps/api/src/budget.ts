import { Router } from 'express';
import { db, transaction } from '../../../packages/database/src/index.js';
import {
  budgetSchema,
  defaultBudget,
} from '../../../packages/ai-engine/src/usage.js';
import { uuid } from '../../../packages/shared/src/schemas.js';
import { membership } from './auth/index.js';

const path = '/workspaces/:workspaceId/ai-budget';
export function budgetRouter() {
  const r = Router();
  r.get(path, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    await membership(db, workspaceId, String(res.locals.userId));
    const policy =
      (await db.aiBudget.findUnique({ where: { workspaceId } })) ??
      defaultBudget;
    const usage = (
      await db.$queryRaw<{ micros: bigint }[]>`
      SELECT COALESCE(sum(COALESCE(cost_micros,reserved_micros)),0)::bigint AS micros
      FROM ai_usage WHERE workspace_id=${workspaceId}::uuid
      AND created_at>=date_trunc('day',clock_timestamp(),'UTC')`
    )[0]!;
    res.json({
      ...policy,
      workspaceId,
      workflowMicros: Number(policy.workflowMicros),
      dailyMicros: Number(policy.dailyMicros),
      todayCommittedOrReservedMicros: usage.micros.toString(),
    });
  });
  r.put(path, async (req, res) => {
    const workspaceId = uuid.parse(req.params.workspaceId);
    const userId = String(res.locals.userId);
    const body = budgetSchema.parse(req.body);
    await transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
      await membership(tx, workspaceId, userId, 'OWNER');
      const data = {
        ...body,
        workflowMicros: BigInt(body.workflowMicros),
        dailyMicros: BigInt(body.dailyMicros),
      };
      await tx.aiBudget.upsert({
        where: { workspaceId },
        update: data,
        create: { ...data, workspaceId },
      });
      await tx.auditLog.create({
        data: {
          workspaceId,
          userId,
          resourceId: workspaceId,
          action: 'AI_BUDGET_UPDATED',
        },
      });
    });
    res.json({ workspaceId, ...body });
  });
  return r;
}
