import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { setup, teardown, reset, fixture } from './harness.js';
import { basic } from '../fixtures/workflow.js';
import { createApp } from '../../apps/api/src/app.js';
import { signingKey } from '../../apps/api/src/triggers/index.js';
import { db } from '../../packages/database/src/index.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('authenticates exact webhook bytes and deduplicates signed events', async () => {
  const w = basic();
  w.nodes[0]!.type = 'webhook_trigger';
  const { engine, workspaceId, workflowId, versionId } = await fixture(w);
  const id = randomUUID();
  await db.$executeRaw`INSERT INTO triggers(id,workspace_id,workflow_id,version_id,kind,config) VALUES (${id}::uuid,${workspaceId}::uuid,${workflowId}::uuid,${versionId}::uuid,'webhook','{}')`;
  const app = createApp(engine),
    body = '{"customer":42}',
    ts = String(Math.floor(Date.now() / 1000)),
    event = 'event-1';
  const sig = createHmac('sha256', signingKey(id))
    .update(`${ts}.${event}.${body}`)
    .digest('hex');
  const send = (signature: string, payload = body, timestamp = ts) =>
    request(app)
      .post(`/api/v1/webhooks/${id}`)
      .set('Content-Type', 'application/json')
      .set('X-AgentFlow-Timestamp', timestamp)
      .set('X-AgentFlow-Event', event)
      .set('X-AgentFlow-Signature', signature)
      .send(payload);
  expect((await send('0'.repeat(64))).status).toBe(401);
  const first = await send(sig),
    again = await send(sig);
  expect(first.status).toBe(202);
  expect(again.body.id).toBe(first.body.id);
  expect(again.body.duplicate).toBe(true);
  const changed = '{"customer":43}',
    changedSig = createHmac('sha256', signingKey(id))
      .update(`${ts}.${event}.${changed}`)
      .digest('hex');
  expect((await send(changedSig, changed)).status).toBe(409);
  expect((await send(sig, body, '1000000000')).status).toBe(401);
});
it('serializes publishing, rejects cycles, preserves version snapshots and last owner', async () => {
  const app = createApp();
  const user = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email: `${randomUUID()}@example.com`,
      password: 'A-secure-password-123',
    });
  const token = user.body.accessToken as string,
    userId = user.body.user.id as string;
  const workspace = await request(app)
    .post('/api/v1/workspaces')
    .auth(token, { type: 'bearer' })
    .send({ name: 'Test' });
  const wid = workspace.body.id as string;
  expect(
    (
      await request(app)
        .delete(`/api/v1/workspaces/${wid}/members/${userId}`)
        .auth(token, { type: 'bearer' })
    ).status,
  ).toBe(409);
  const wf = await request(app)
    .post(`/api/v1/workspaces/${wid}/workflows`)
    .auth(token, { type: 'bearer' })
    .send(basic());
  const id = wf.body.id as string;
  const versions = await Promise.all(
    Array.from({ length: 4 }, () =>
      request(app)
        .post(`/api/v1/workflows/${id}/publish`)
        .auth(token, { type: 'bearer' }),
    ),
  );
  expect(versions.every((v) => v.status === 201)).toBe(true);
  expect(new Set(versions.map((v) => v.body.version as number)).size).toBe(4);
  const bad = basic();
  bad.edges.push({ source: 'save', target: 'start', sourcePort: 'default' });
  expect(
    (
      await request(app)
        .put(`/api/v1/workflows/${id}`)
        .auth(token, { type: 'bearer' })
        .send(bad)
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .post(`/api/v1/workflows/${id}/publish`)
        .auth(token, { type: 'bearer' })
    ).status,
  ).toBe(400);
  await expect(
    db.$executeRaw`UPDATE workflow_versions SET definition='{}' WHERE workflow_id=${id}::uuid`,
  ).rejects.toThrow();
});
