import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod';
import { db, transaction } from '../../../database/src/index.js';
import type { Json } from '../../../shared/src/schemas.js';
import type { Engine } from '../index.js';
import { logger } from '../../../shared/src/logger.js';
import { AppError } from '../../../shared/src/errors.js';
export const scheduleConfig = z
  .object({
    cron: z.string().min(1).max(128),
    timezone: z.string().min(1).max(100),
    missedPolicy: z.literal('coalesce').default('coalesce'),
  })
  .strict()
  .superRefine((v, c) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v.timezone });
      CronExpressionParser.parse(v.cron, { tz: v.timezone });
    } catch {
      c.addIssue({ code: 'custom', message: 'Invalid cron or timezone' });
    }
  });
export function nextOccurrence(
  c: z.infer<typeof scheduleConfig>,
  from = new Date(),
) {
  return CronExpressionParser.parse(c.cron, {
    tz: c.timezone,
    currentDate: from,
  })
    .next()
    .toDate();
}
export async function processSchedules(engine: Engine, limit = 100) {
  // Discover without locks, then take workspace before trigger locks. No trigger->
  // workspace lock inversion with API or execution-initiation transactions.
  const due = await db.$queryRaw<
    { id: string; workspace_id: string }[]
  >`SELECT id,workspace_id FROM triggers WHERE enabled AND kind='schedule' AND next_at<=now() ORDER BY next_at,id LIMIT ${limit}`;
  for (const candidate of due)
    await transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${candidate.workspace_id}::uuid FOR UPDATE`;
      const rows = await tx.$queryRaw<
        { id: string; version_id: string; config: Json; next_at: Date }[]
      >`SELECT * FROM triggers WHERE id=${candidate.id}::uuid AND enabled AND next_at<=now() FOR UPDATE SKIP LOCKED`;
      const t = rows[0];
      if (!t) return;
      const c = scheduleConfig.parse(t.config);
      await engine.startIn(
        tx,
        t.version_id,
        { scheduledAt: t.next_at.toISOString() },
        `schedule:${t.id}:${t.next_at.toISOString()}`,
      );
      await tx.$executeRaw`UPDATE triggers SET last_at=${t.next_at},next_at=${nextOccurrence(c)} WHERE id=${t.id}::uuid`;
    }).catch((error: unknown) => {
      // Keep the occurrence due for coalesced retry, but do not let one tenant's
      // capacity limit prevent dispatching unrelated tenants' schedules.
      logger.warn(
        {
          triggerId: candidate.id,
          workspaceId: candidate.workspace_id,
          code:
            error instanceof AppError ? error.code : 'SCHEDULE_DISPATCH_FAILED',
        },
        'Schedule dispatch failed; occurrence retained',
      );
    });
}
