import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, teardown, reset, fixture } from '../integration/harness.js';
import { db } from '../../packages/database/src/index.js';
import { basic } from '../fixtures/workflow.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('recovers expired safe tasks and fences stale completions', async () => {
  const { engine, versionId } = await fixture();
  const run = await engine.start(versionId, {}, 'recovery');
  const old = await engine.claim(randomUUID());
  expect(old).not.toBeNull();
  await db.$executeRaw`UPDATE node_runs SET lease_until=now()-interval '1 second' WHERE id=${old!.node.id}::uuid`;
  expect(await engine.heartbeat(old!.node)).toBe(false);
  await engine.recover();
  await db.$executeRaw`UPDATE node_runs SET available_at=now() WHERE run_id=${run.id}::uuid AND status='RETRY_SCHEDULED'`;
  await engine.recover();
  const newer = await engine.claim(randomUUID());
  expect(newer!.node.fence).toBeGreaterThan(old!.node.fence);
  expect(await engine.complete(old!.node, { output: 'stale' })).toBe(false);
  expect(await engine.complete(newer!.node, { output: 'new' })).toBe(true);
});
it('durable delay is not reclaimed or executed again', async () => {
  const w = basic();
  w.nodes[1]!.type = 'delay';
  w.nodes[1]!.config = { durationMs: 10000 };
  const { engine, versionId } = await fixture(w);
  const run = await engine.start(versionId, {}, 'delay');
  const trigger = await engine.claim(randomUUID());
  await engine.complete(trigger!.node, { output: {} });
  const delay = await engine.claim(randomUUID());
  await engine.complete(
    delay!.node,
    await engine.execute(delay!, new AbortController().signal),
  );
  expect(await engine.claim(randomUUID())).toBeNull();
  await db.$executeRaw`UPDATE node_runs SET available_at=now() WHERE run_id=${run.id}::uuid AND status='WAITING'`;
  await engine.recover();
  const rows = await db.$queryRaw<
    { status: string; attempt: number }[]
  >`SELECT status,attempt FROM node_runs WHERE run_id=${run.id}::uuid ORDER BY node_id`;
  expect(rows.every((n) => n.status === 'SUCCEEDED' && n.attempt === 1)).toBe(
    true,
  );
});
