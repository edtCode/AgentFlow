import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, teardown, reset, fixture } from '../integration/harness.js';
import { db } from '../../packages/database/src/index.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('claims a logical task once across concurrent consumers and initiates idempotently', async () => {
  const { engine, versionId } = await fixture();
  const starts = await Promise.all(
    Array.from({ length: 10 }, () => engine.start(versionId, { x: 1 }, 'same')),
  );
  expect(new Set(starts.map((r) => r.id)).size).toBe(1);
  await expect(engine.start(versionId, { x: 2 }, 'same')).rejects.toThrow(
    'IDEMPOTENCY_CONFLICT',
  );
  const claims = await Promise.all(
    Array.from({ length: 10 }, () => engine.claim(randomUUID())),
  );
  expect(claims.filter(Boolean)).toHaveLength(1);
  const claim = claims.find((c) => !!c)!;
  const result = await engine.execute(claim, new AbortController().signal);
  expect(await engine.complete(claim.node, result)).toBe(true);
  expect(await engine.complete(claim.node, result)).toBe(false);
  const rows = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM node_runs WHERE run_id=${starts[0]!.id}::uuid AND node_id='save'`;
  expect(rows[0]!.status).toBe('READY');
});
it('enforces workspace and workflow capacity atomically', async () => {
  const { engine, workspaceId, versionId } = await fixture();
  await db.$executeRaw`UPDATE workspaces SET concurrency=1 WHERE id=${workspaceId}::uuid`;
  await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      engine.start(versionId, {}, `capacity-${i}`),
    ),
  );
  const claims = await Promise.all(
    Array.from({ length: 8 }, () => engine.claim(randomUUID())),
  );
  expect(
    claims.filter((c) => c?.run.workspace_id === workspaceId),
  ).toHaveLength(1);
});
