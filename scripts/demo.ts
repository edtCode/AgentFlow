import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
const base = process.env.API_URL ?? 'http://localhost:3000';
const token = z.string().min(1).parse(process.env.ACCESS_TOKEN);
const workspace = z.string().uuid().parse(process.env.WORKSPACE_ID);
async function api(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(data));
  return data;
}
async function main() {
  const definition: unknown = JSON.parse(
    readFileSync(
      process.argv[2] ?? 'examples/workflows/03-conditional.json',
      'utf8',
    ),
  );
  const workflow = z
    .object({ id: z.string() })
    .parse(await api(`/workspaces/${workspace}/workflows`, 'POST', definition));
  await api(`/workflows/${workflow.id}/publish`, 'POST');
  const run = z.object({ id: z.string() }).parse(
    await api(`/workflows/${workflow.id}/execute`, 'POST', {
      input: {
        enabled: true,
        customerId: 42,
        recordKey: `demo-${randomUUID()}`,
      },
    }),
  );
  console.log({ runId: run.id });
  const deadline = Date.now() + 360000;
  while (Date.now() < deadline) {
    const state = z
      .object({ status: z.string() })
      .parse(await api(`/runs/${run.id}`));
    if (
      ['SUCCEEDED', 'FAILED', 'CANCELLED', 'REQUIRES_RECONCILIATION'].includes(
        state.status,
      )
    ) {
      console.log(state);
      console.log(await api(`/runs/${run.id}/nodes`));
      if (state.status !== 'SUCCEEDED') process.exitCode = 1;
      return;
    }
    await pause(500);
  }
  throw new Error('Demo timed out');
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
