import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import {
  uuid,
  workflowSchema,
  type Json,
} from '../packages/shared/src/schemas.js';

const scenario = z
  .enum(['support', 'github', 'invoice'])
  .parse(process.argv[2]);
const settings = z
  .object({
    API_URL: z.url().default('http://localhost:3000'),
    ACCESS_TOKEN: z.string().min(1),
    WORKSPACE_ID: uuid,
    DEMO_APPROVE: z.enum(['true', 'false']).default('false'),
    WEBHOOK_SECRET: z.string().min(32).optional(),
  })
  .parse(process.env);
const workspace = `/workspaces/${settings.WORKSPACE_ID}`;
const identity = z.object({ id: uuid });

async function api(
  path: string,
  method = 'GET',
  body?: unknown,
  extra?: Record<string, string>,
) {
  const response = await fetch(`${settings.API_URL}/api/v1${path}`, {
    method,
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${settings.ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      ...extra,
    },
    body:
      body === undefined
        ? undefined
        : typeof body === 'string'
          ? body
          : JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      `${method} ${path} returned ${response.status}: ${await response.text()}`,
    );
  return response.status === 204
    ? undefined
    : ((await response.json()) as unknown);
}
function readExample(name: string) {
  return workflowSchema.parse(
    JSON.parse(readFileSync(`examples/part2/${name}.json`, 'utf8')),
  );
}
async function publish(definition: ReturnType<typeof readExample>) {
  const { id } = identity.parse(
    await api(`${workspace}/workflows`, 'POST', definition),
  );
  const { id: versionId } = identity.parse(
    await api(`/workflows/${id}/publish`, 'POST'),
  );
  return { id, versionId };
}
async function complete(id: string, approve = false) {
  const deadline = Date.now() + 90000;
  const printed = new Set<string>();
  while (Date.now() < deadline) {
    const { status } = z
      .object({ status: z.string() })
      .parse(await api(`/runs/${id}`));
    if (status === 'SUCCEEDED') return;
    if (['FAILED', 'CANCELLED', 'REQUIRES_RECONCILIATION'].includes(status))
      throw new Error(`Run ${id}: ${status}`);
    if (approve && status === 'WAITING') {
      const approvals = z
        .array(identity.extend({ digest: z.string() }))
        .parse(await api(`${workspace}/approvals?runId=${id}`));
      for (const approval of approvals) {
        const path = `${workspace}/approvals/${approval.id}/approve`;
        if (settings.DEMO_APPROVE === 'true') {
          await api(path, 'POST', {
            digest: approval.digest,
            reason: 'Explicit synthetic demo opt-in',
          });
        } else if (!printed.has(approval.id)) {
          printed.add(approval.id);
          console.log({ approval: `/api/v1${path}`, digest: approval.digest });
        }
      }
    }
    await pause(500);
  }
  throw new Error(
    `Run ${id} did not finish within 90 seconds. Its persisted state is available through the API.`,
  );
}
async function main() {
  let id: string;
  if (scenario === 'support') {
    const ingest = await publish(readExample('knowledge-ingestion'));
    const policy = identity.parse(
      await api(`${workspace}/knowledge-bases`, 'POST', {
        name: 'Synthetic shipping policies',
        ingestionVersionId: ingest.versionId,
        embedding: { provider: 'mock', model: 'hash-words-v1' },
      }),
    );
    const content =
      'Express shipping tracking is available once the parcel is dispatched.';
    const upload = z.object({ document: z.object({ runId: uuid }) }).parse(
      await api(`${workspace}/knowledge-bases/${policy.id}/documents`, 'POST', {
        filename: 'shipping.md',
        mediaType: 'text/markdown',
        contentBase64: Buffer.from(content).toString('base64'),
        metadata: { topic: 'shipping' },
      }),
    );
    await complete(upload.document.runId);
    const support = readExample('customer-support');
    support.nodes.find((n) => n.id === 'policy')!.config.knowledgeBaseId =
      policy.id;
    const workflow = await publish(support);
    id = identity.parse(
      await api(`/workflows/${workflow.id}/execute`, 'POST', {
        input: {
          question: 'Express shipping tracking for order ORD-1',
          customerEmail: 'customer@example.test',
        },
      }),
    ).id;
  } else if (scenario === 'github') {
    if (!settings.WEBHOOK_SECRET)
      throw new Error(
        'Set WEBHOOK_SECRET to the local API signing secret for the synthetic webhook.',
      );
    const workflow = await publish(readExample('github-review'));
    const trigger = identity.parse(
      await api(`/workflows/${workflow.id}/triggers`, 'POST', {
        kind: 'webhook',
        config: {},
      }),
    );
    const input = JSON.stringify({ number: 42 });
    const timestamp = String(Math.floor(Date.now() / 1000)),
      eventId = randomUUID();
    const key = createHmac('sha256', settings.WEBHOOK_SECRET)
      .update(`webhook:${trigger.id}`)
      .digest('hex');
    const signature = createHmac('sha256', key)
      .update(`${timestamp}.${eventId}.${input}`)
      .digest('hex');
    id = identity.parse(
      await api(`/webhooks/${trigger.id}`, 'POST', input, {
        'X-AgentFlow-Timestamp': timestamp,
        'X-AgentFlow-Event': eventId,
        'X-AgentFlow-Signature': signature,
      }),
    ).id;
  } else {
    const workflow = await publish(readExample('invoice'));
    const input: Json = {
      mediaType: 'text/plain',
      contentBase64: Buffer.from(
        'Invoice INV-42. Vendor VENDOR-1. Line sum: 120.00. Total: 125.00 USD.',
      ).toString('base64'),
    };
    id = identity.parse(
      await api(`/workflows/${workflow.id}/execute`, 'POST', { input }),
    ).id;
  }
  console.log({ scenario, runId: id });
  await complete(id, true);
  console.log({ scenario, runId: id, status: 'SUCCEEDED' });
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Demo failed');
  process.exitCode = 1;
});
