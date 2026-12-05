import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import type { Router } from 'express';
import { z } from 'zod';
import { db } from '../../../../packages/database/src/index.js';
import { AppError } from '../../../../packages/shared/src/errors.js';
import type { Run } from '../../../../packages/workflow-engine/src/types/index.js';

export const eventCursor = z
  .string()
  .regex(/^\d{1,19}$/)
  .refine((v) => /^\d+$/.test(v) && BigInt(v) <= 9223372036854775807n);
export function executionEvents(
  run: Pick<Run, 'id' | 'workspace_id'>,
  after: string,
  limit: number,
) {
  return db.$queryRaw<{ id: bigint; type: string }[]>`
    SELECT * FROM execution_events WHERE run_id=${run.id}::uuid AND workspace_id=${run.workspace_id}::uuid
    AND id>${BigInt(after)} ORDER BY id LIMIT ${limit}`;
}

export function addExecutionStream(
  r: Router,
  authorizedRun: (id: string, user: string) => Promise<Run>,
) {
  const byUser = new Map<string, number>();
  let active = 0;
  r.get('/runs/:runId/events/stream', async (req, res) => {
    const userId = String(res.locals.userId);
    const sessionId = String(res.locals.sessionId);
    const run = await authorizedRun(String(req.params.runId), userId);
    let cursor = eventCursor.parse(
      req.get('Last-Event-ID') ?? req.query.after ?? '0',
    );
    const duration = Math.min(
      60_000,
      Number(res.locals.accessExpiresAt) - Date.now(),
    );
    if (duration <= 0) throw new AppError(401, 'UNAUTHENTICATED');
    if (active >= 64 || (byUser.get(userId) ?? 0) >= 4)
      throw new AppError(429, 'STREAM_CONNECTION_LIMIT');
    active++;
    byUser.set(userId, (byUser.get(userId) ?? 0) + 1);
    const disconnect = new AbortController();
    const onClose = () => disconnect.abort();
    res.once('close', onClose);
    const signal = AbortSignal.any([
      disconnect.signal,
      AbortSignal.timeout(duration),
    ]);
    async function send(frame: string) {
      signal.throwIfAborted();
      if (!res.write(frame))
        await once(res, 'drain', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        });
    }
    try {
      res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      await send('retry: 2000\n\n');
      let nextCheck = 0;
      while (!signal.aborted) {
        if (Date.now() >= nextCheck) {
          const allowed = await db.$queryRaw<{ id: string }[]>`
            SELECT s.id FROM refresh_sessions s JOIN workspace_members m ON m.user_id=s.user_id
            WHERE s.id=${sessionId}::uuid AND s.user_id=${userId}::uuid AND m.workspace_id=${run.workspace_id}::uuid
              AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`;
          if (!allowed.length) break;
          await send(': heartbeat\n\n');
          nextCheck = Date.now() + 10000;
        }
        const rows = await executionEvents(run, cursor, 50);
        for (const row of rows) {
          cursor = row.id.toString();
          await send(
            `id: ${cursor}\nevent: execution\ndata: ${JSON.stringify({ ...row, id: cursor })}\n\n`,
          );
        }
        if (rows.length < 50) await wait(500, undefined, { signal });
      }
    } catch {
      // Close and let the caller reconnect from its last fully parsed cursor.
    } finally {
      res.off('close', onClose);
      active--;
      const count = (byUser.get(userId) ?? 1) - 1;
      if (count) byUser.set(userId, count);
      else byUser.delete(userId);
      if (!res.destroyed) res.end();
    }
  });
}
