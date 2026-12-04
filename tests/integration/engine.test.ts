import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setup, teardown, reset, fixture } from './harness.js';
import { db, transaction } from '../../packages/database/src/index.js';
import { basic, conditional } from '../fixtures/workflow.js';
import { ExecutionError } from '../../packages/shared/src/errors.js';
import type { Engine } from '../../packages/workflow-engine/src/index.js';
import { processSchedules } from '../../packages/workflow-engine/src/triggers/index.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
async function drain(engine: Engine) {
  for (let i = 0; i < 30; i++) {
    const task = await engine.claim(randomUUID());
    if (!task) return;
    await engine.complete(
      task.node,
      await engine.execute(task, new AbortController().signal),
    );
  }
  throw new Error('Drain exceeded task budget');
}
it('executes conditional branches, persists deterministic merge and events', async () => {
  const { engine, versionId } = await fixture(conditional());
  const run = await engine.start(versionId, { enabled: true }, 'condition');
  await drain(engine);
  const nodes = await db.$queryRaw<
    { node_id: string; status: string; output: unknown }[]
  >`SELECT * FROM node_runs WHERE run_id=${run.id}::uuid`;
  expect(nodes.find((n) => n.node_id === 'no')!.status).toBe('SKIPPED');
  expect(nodes.find((n) => n.node_id === 'join')!.output).toEqual([
    { branch: 'yes' },
  ]);
  const status = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM workflow_runs WHERE id=${run.id}::uuid`;
  expect(status[0]!.status).toBe('SUCCEEDED');
  const events = await db.$queryRaw<
    { type: string }[]
  >`SELECT type FROM execution_events WHERE run_id=${run.id}::uuid ORDER BY id`;
  expect(events.at(-1)!.type).toBe('WORKFLOW_SUCCEEDED');
});
it('finishes full restricted-record vertical slice and replays internal effects safely', async () => {
  const { engine, versionId, workspaceId } = await fixture();
  const run = await engine.start(versionId, { customer: 42 }, 'record');
  const start = await engine.claim(randomUUID());
  await engine.complete(
    start!.node,
    await engine.execute(start!, new AbortController().signal),
  );
  const save = await engine.claim(randomUUID());
  const first = await engine.execute(save!, new AbortController().signal);
  expect(await engine.execute(save!, new AbortController().signal)).toEqual(
    first,
  );
  await engine.complete(save!.node, first);
  const rows = await db.$queryRaw<
    { value: unknown }[]
  >`SELECT value FROM workflow_records WHERE workspace_id=${workspaceId}::uuid`;
  expect(rows).toEqual([{ value: { customer: 42 } }]);
  const nodes = await db.$queryRaw<
    { attempt: number }[]
  >`SELECT attempt FROM node_runs WHERE run_id=${run.id}::uuid`;
  expect(nodes.every((n) => n.attempt === 1)).toBe(true);
});
it('concurrent parent completions release a join once and enforce per-run concurrency', async () => {
  const w = conditional();
  w.nodes[1]!.type = 'json_transform';
  w.nodes[1]!.config = { mappings: { x: 'value' } };
  w.edges[1]!.sourcePort = 'default';
  w.edges[2]!.sourcePort = 'default';
  w.settings.maxConcurrency = 2;
  const { engine, versionId } = await fixture(w);
  const run = await engine.start(versionId, {}, 'parallel');
  for (let i = 0; i < 2; i++) {
    const c = await engine.claim(randomUUID());
    await engine.complete(c!.node, { output: {} });
  }
  const parents = [
    await engine.claim(randomUUID()),
    await engine.claim(randomUUID()),
  ];
  expect(parents.every(Boolean)).toBe(true);
  expect(await engine.claim(randomUUID())).toBeNull();
  await Promise.all(
    parents.map((p) => engine.complete(p!.node, { output: p!.node.node_id })),
  );
  const join = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM node_runs WHERE run_id=${run.id}::uuid AND node_id='join'`;
  expect(join).toEqual([{ status: 'READY' }]);
  const ready = await db.$queryRaw<
    { count: bigint }[]
  >`SELECT count(*) FROM execution_events WHERE run_id=${run.id}::uuid AND node_id='join' AND type='NODE_READY'`;
  expect(Number(ready[0]!.count)).toBe(1);
});
it('retries only retryable failures, respecting attempt budgets', async () => {
  const { engine, versionId } = await fixture();
  const run = await engine.start(versionId, {}, 'attempts');
  let claim = await engine.claim(randomUUID());
  expect(await engine.heartbeat(claim!.node)).toBe(true);
  for (let i = 1; i <= 3; i++) {
    await engine.complete(
      claim!.node,
      undefined,
      new ExecutionError('RETRYABLE', 'temporary', 100),
    );
    if (i < 3) {
      await db.$executeRaw`UPDATE node_runs SET available_at=now() WHERE run_id=${run.id}::uuid AND status='RETRY_SCHEDULED'`;
      await engine.recover();
      claim = await engine.claim(randomUUID());
    }
  }
  const rows = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM workflow_runs WHERE id=${run.id}::uuid`;
  expect(rows[0]!.status).toBe('FAILED');
});
it('permanent errors never retry, unsafe abandoned operations require reconciliation', async () => {
  const w = basic();
  w.nodes[1]!.type = 'http_request';
  w.nodes[1]!.config = { url: 'https://example.com', method: 'POST' };
  const { engine, versionId } = await fixture(w);
  const run = await engine.start(versionId, {}, 'unsafe');
  const start = await engine.claim(randomUUID());
  await engine.complete(start!.node, { output: {} });
  const http = await engine.claim(randomUUID());
  await db.$executeRaw`UPDATE node_runs SET lease_until=now()-interval '1 second' WHERE id=${http!.node.id}::uuid`;
  await engine.recover();
  const state = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM workflow_runs WHERE id=${run.id}::uuid`;
  expect(state[0]!.status).toBe('REQUIRES_RECONCILIATION');
  const f = await fixture();
  const r = await f.engine.start(f.versionId, {}, 'invalid');
  const c = await f.engine.claim(randomUUID());
  await f.engine.complete(
    c!.node,
    undefined,
    new ExecutionError('PERMANENT', 'invalid config'),
  );
  const states = await db.$queryRaw<
    { status: string; attempt: number }[]
  >`SELECT status,attempt FROM node_runs WHERE run_id=${r.id}::uuid AND node_id='start'`;
  expect(states).toEqual([{ status: 'FAILED', attempt: 1 }]);
});
it('cancels waiting tasks and waits for active tasks to settle', async () => {
  const { engine, versionId } = await fixture();
  const run = await engine.start(versionId, {}, 'cancel');
  const c = await engine.claim(randomUUID());
  await engine.cancel(run.id);
  expect(await engine.heartbeat(c!.node)).toBe(false);
  await engine.complete(
    c!.node,
    undefined,
    new ExecutionError('CANCELLED', 'cancelled'),
  );
  const rows = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM workflow_runs WHERE id=${run.id}::uuid`;
  expect(rows[0]!.status).toBe('CANCELLED');
  expect(await engine.claim(randomUUID())).toBeNull();
});
it('continues independent branches after permanent failure', async () => {
  const w = conditional();
  w.settings.failurePolicy = 'continue_independent';
  w.nodes[1]!.type = 'json_transform';
  w.nodes[1]!.config = { mappings: { x: 'v' } };
  w.edges[1]!.sourcePort = 'default';
  w.edges[2]!.sourcePort = 'default';
  const { engine, versionId } = await fixture(w);
  const run = await engine.start(versionId, {}, 'continue');
  for (let i = 0; i < 2; i++) {
    const c = await engine.claim(randomUUID());
    await engine.complete(c!.node, { output: {} });
  }
  const a = await engine.claim(randomUUID()),
    b = await engine.claim(randomUUID());
  await engine.complete(
    a!.node,
    undefined,
    new ExecutionError('PERMANENT', 'broken branch'),
  );
  await engine.complete(b!.node, { output: {} });
  const nodes = await db.$queryRaw<
    { node_id: string; status: string }[]
  >`SELECT node_id,status FROM node_runs WHERE run_id=${run.id}::uuid`;
  expect(nodes.find((n) => n.node_id === b!.node.node_id)!.status).toBe(
    'SUCCEEDED',
  );
  expect(nodes.find((n) => n.node_id === 'join')!.status).toBe('SKIPPED');
});
it('scheduled occurrences coalesce and are unique across schedulers', async () => {
  const w = basic();
  w.nodes[0]!.type = 'schedule_trigger';
  const { engine, workspaceId, workflowId, versionId } = await fixture(w);
  await db.$executeRaw`INSERT INTO triggers(workspace_id,workflow_id,version_id,kind,config,next_at) VALUES (${workspaceId}::uuid,${workflowId}::uuid,${versionId}::uuid,'schedule','{"cron":"* * * * *","timezone":"UTC","missedPolicy":"coalesce"}',now()-interval '1 day')`;
  await Promise.all(Array.from({ length: 5 }, () => processSchedules(engine)));
  const count = await db.$queryRaw<
    { count: bigint }[]
  >`SELECT count(*) FROM workflow_runs WHERE workspace_id=${workspaceId}::uuid`;
  expect(Number(count[0]!.count)).toBe(1);
});
it('a capacity-limited schedule does not block other tenants', async () => {
  const w = basic();
  w.nodes[0]!.type = 'schedule_trigger';
  const blocked = await fixture(w),
    healthy = await fixture(w);
  await db.$executeRaw`UPDATE workspaces SET max_runs=1 WHERE id=${blocked.workspaceId}::uuid`;
  await blocked.engine.start(blocked.versionId, {}, 'occupy-capacity');
  for (const [f, age] of [
    [blocked, 100],
    [healthy, 1],
  ] as const)
    await db.$executeRaw`INSERT INTO triggers(workspace_id,workflow_id,version_id,kind,config,next_at) VALUES (${f.workspaceId}::uuid,${f.workflowId}::uuid,${f.versionId}::uuid,'schedule','{"cron":"* * * * *","timezone":"UTC","missedPolicy":"coalesce"}',now()-${age}*interval '1 second')`;
  await processSchedules(blocked.engine);
  const rows = await db.$queryRaw<
    { count: bigint }[]
  >`SELECT count(*) FROM workflow_runs WHERE workspace_id=${healthy.workspaceId}::uuid`;
  expect(Number(rows[0]!.count)).toBe(1);
});
it('transaction rollback leaves no partial result or downstream readiness', async () => {
  const { engine, versionId } = await fixture();
  const run = await engine.start(versionId, {}, 'rollback');
  const c = await engine.claim(randomUUID());
  await expect(
    transaction(async (tx) => {
      await tx.$executeRaw`UPDATE node_runs SET output='{"partial":true}'::jsonb WHERE id=${c!.node.id}::uuid`;
      throw new Error('Injected transaction failure');
    }),
  ).rejects.toThrow();
  const rows = await db.$queryRaw<
    { node_id: string; status: string; output: unknown }[]
  >`SELECT node_id,status,output FROM node_runs WHERE run_id=${run.id}::uuid`;
  expect(rows.find((n) => n.node_id === 'start')!.output).toBeNull();
  expect(rows.find((n) => n.node_id === 'save')!.status).toBe('PENDING');
});
it('rolls back actual completion when downstream scheduling cannot commit', async () => {
  const { engine, versionId } = await fixture();
  const run = await engine.start(versionId, {}, 'atomic-completion');
  const c = await engine.claim(randomUUID());
  await db.$executeRawUnsafe(`CREATE FUNCTION test_fail_ready() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.node_id='save' AND NEW.type='NODE_READY' THEN RAISE EXCEPTION 'Injected scheduling failure'; END IF; RETURN NEW; END $$`);
  await db.$executeRawUnsafe(
    'CREATE TRIGGER test_ready BEFORE INSERT ON execution_events FOR EACH ROW EXECUTE FUNCTION test_fail_ready()',
  );
  try {
    await expect(
      engine.complete(c!.node, { output: { acknowledged: false } }),
    ).rejects.toThrow();
    const rows = await db.$queryRaw<
      { node_id: string; status: string; output: unknown }[]
    >`SELECT node_id,status,output FROM node_runs WHERE run_id=${run.id}::uuid`;
    expect(rows.find((n) => n.node_id === 'start')).toMatchObject({
      status: 'RUNNING',
      output: null,
    });
    expect(rows.find((n) => n.node_id === 'save')!.status).toBe('PENDING');
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER test_ready ON execution_events');
    await db.$executeRawUnsafe('DROP FUNCTION test_fail_ready()');
  }
  await engine.complete(c!.node, { output: { acknowledged: true } });
});
it('enforces unique logical nodes and immutable snapshots after draft edits', async () => {
  const { engine, versionId, workflowId, workspaceId } = await fixture();
  const run = await engine.start(versionId, { original: true }, 'snapshot');
  await expect(
    db.$executeRaw`INSERT INTO node_runs(run_id,workspace_id,node_id,status) VALUES (${run.id}::uuid,${workspaceId}::uuid,'start','PENDING')`,
  ).rejects.toThrow();
  await db.$executeRaw`UPDATE workflows SET draft='{}' WHERE id=${workflowId}::uuid`;
  await drain(engine);
  const rows = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM workflow_runs WHERE id=${run.id}::uuid`;
  expect(rows[0]!.status).toBe('SUCCEEDED');
});
it('expires workflow deadlines and does not execute cancelled timers', async () => {
  const { engine, versionId } = await fixture();
  const run = await engine.start(versionId, {}, 'deadline');
  await db.$executeRaw`UPDATE workflow_runs SET deadline=now()-interval '1 second' WHERE id=${run.id}::uuid`;
  await engine.recover();
  const rows = await db.$queryRaw<
    { status: string }[]
  >`SELECT status FROM workflow_runs WHERE id=${run.id}::uuid`;
  expect(rows[0]!.status).toBe('FAILED');
  expect(await engine.claim(randomUUID())).toBeNull();
});
