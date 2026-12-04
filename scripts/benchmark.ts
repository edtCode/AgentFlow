import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
const c = z
  .object({
    API_URL: z.string().url().default('http://localhost:3000'),
    ACCESS_TOKEN: z.string(),
    WORKSPACE_ID: z.string().uuid(),
    RUNS: z.coerce.number().int().min(1).max(10000).default(1000),
    TASKS_PER_RUN: z.coerce.number().int().min(2).max(100).default(10),
    WORKER_COUNT: z.coerce.number().int().positive(),
  })
  .parse(process.env);
async function call(path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`${c.API_URL}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${c.ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value: unknown = await r.json();
  if (!r.ok) throw new Error(`${r.status}: ${JSON.stringify(value)}`);
  return value;
}
async function main() {
  const nodes = [
    { id: 'start', type: 'manual_trigger', config: {} },
    ...Array.from({ length: c.TASKS_PER_RUN - 1 }, (_, i) => ({
      id: `n${i}`,
      type: 'json_transform',
      config: { mappings: { value: 'synthetic' } },
    })),
  ];
  const edges = nodes.slice(1).map((n) => ({ source: 'start', target: n.id }));
  const workflow = z.object({ id: z.string() }).parse(
    await call(`/workspaces/${c.WORKSPACE_ID}/workflows`, 'POST', {
      name: 'Synthetic workload',
      schemaVersion: 1,
      nodes,
      edges,
      settings: {
        timeoutMs: 3600000,
        maxConcurrency: 10,
        failurePolicy: 'fail_fast',
      },
    }),
  );
  await call(`/workflows/${workflow.id}/publish`, 'POST');
  const latencies: number[] = [],
    ids: string[] = [];
  const started = performance.now();
  for (let offset = 0; offset < c.RUNS; offset += 10)
    await Promise.all(
      Array.from({ length: Math.min(10, c.RUNS - offset) }, async () => {
        const begin = performance.now();
        const run = z.object({ id: z.string() }).parse(
          await call(`/workflows/${workflow.id}/execute`, 'POST', {
            input: {},
          }),
        );
        latencies.push(performance.now() - begin);
        ids.push(run.id);
      }),
    );
  const deadline = Date.now() + 3600000;
  while (Date.now() < deadline) {
    const pending = z
      .array(z.object({ status: z.string() }))
      .parse(await call(`/workflows/${workflow.id}/runs?limit=100`));
    if (
      pending.some((r) =>
        ['FAILED', 'REQUIRES_RECONCILIATION', 'CANCELLED'].includes(r.status),
      )
    )
      throw new Error('Workload contains unsuccessful runs');
    // Count every page: do not infer all completed from the latest 100.
    let completed = 0;
    for (let offset = 0; offset < c.RUNS; offset += 100) {
      const page = z
        .array(z.object({ status: z.string() }))
        .parse(
          await call(
            `/workflows/${workflow.id}/runs?limit=100&offset=${offset}`,
          ),
        );
      completed += page.filter((r) => r.status === 'SUCCEEDED').length;
    }
    if (completed === c.RUNS) {
      latencies.sort((a, b) => a - b);
      console.log(
        JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            hardware: {
              platform: os.platform(),
              cpu: os.cpus()[0]?.model,
              cpuCount: os.cpus().length,
              memoryBytes: os.totalmem(),
              node: process.version,
            },
            workerCount: c.WORKER_COUNT,
            runCount: ids.length,
            taskCount: ids.length * c.TASKS_PER_RUN,
            graph: 'manual trigger fan-out to declarative transforms',
            totalMs: performance.now() - started,
            initiationP95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
            databaseSettings:
              'Capture SHOW ALL from the measured deployment separately; not inferred by this client.',
          },
          null,
          2,
        ),
      );
      return;
    }
    await pause(1000);
  }
  throw new Error('Benchmark exceeded one-hour deadline');
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
