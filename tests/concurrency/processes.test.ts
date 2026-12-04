import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { setup, teardown, reset, fixture } from '../integration/harness.js';
import { db } from '../../packages/database/src/index.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('five independent worker processes consume the PostgreSQL queue', async () => {
  const { engine, versionId, workspaceId } = await fixture();
  await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      engine.start(versionId, { i }, `process-${i}`),
    ),
  );
  const children = Array.from({ length: 5 }, () =>
    spawn(process.execPath, ['--import', 'tsx', 'apps/worker/src/index.ts'], {
      env: {
        ...process.env,
        WORKER_CONCURRENCY: '2',
        LEASE_MS: '30000',
        HEARTBEAT_MS: '10000',
        RECOVERY_MS: '1000',
        POLL_MS: '50',
        LOG_LEVEL: 'silent',
      },
      stdio: 'ignore',
    }),
  );
  try {
    const deadline = Date.now() + 45000;
    let completed = 0;
    while (Date.now() < deadline && completed < 25) {
      const rows = await db.$queryRaw<
        { count: bigint }[]
      >`SELECT count(*) FROM workflow_runs WHERE workspace_id=${workspaceId}::uuid AND status='SUCCEEDED'`;
      completed = Number(rows[0]!.count);
      if (completed < 25) await pause(100);
    }
    expect(completed).toBe(25);
    const attempts = await db.$queryRaw<
      { count: bigint }[]
    >`SELECT count(DISTINCT a.worker_id) FROM task_attempts a JOIN node_runs n ON n.id=a.node_run_id WHERE n.workspace_id=${workspaceId}::uuid`;
    expect(Number(attempts[0]!.count)).toBeGreaterThan(1);
    const duplicate = await db.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM node_runs WHERE workspace_id=${workspaceId}::uuid AND attempt<>1`;
    expect(Number(duplicate[0]!.count)).toBe(0);
  } finally {
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null) {
              resolve();
              return;
            }
            child.once('exit', () => resolve());
            child.kill('SIGTERM');
          }),
      ),
    );
  }
}, 60000);
