import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app.js';
import { db } from '../../packages/database/src/index.js';
import { Engine } from '../../packages/workflow-engine/src/index.js';
import { createApplicationRegistry } from '../../packages/integrations/src/index.js';
import { basic } from '../fixtures/workflow.js';
import { enqueueWebhook } from '../../apps/api/src/triggers/index.js';
import { processSchedules } from '../../packages/workflow-engine/src/triggers/index.js';
import { readFileSync } from 'node:fs';
import { reset, setup, teardown } from './harness.js';

beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
afterEach(() => vi.unstubAllEnvs());

it('closes restricted registration and serializes demo workspace and run admission', async () => {
  const engine = new Engine(createApplicationRegistry());
  const api = request(createApp(engine));
  const registered = await api
    .post('/api/v1/auth/register')
    .send({ email: 'demo@example.test', password: 'test-only-password-270' })
    .expect(201);
  const other = await api
    .post('/api/v1/auth/register')
    .send({ email: 'other@example.test', password: 'test-only-password-270' })
    .expect(201);
  const token = `Bearer ${registered.body.accessToken}`;
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'demo');
  await api
    .post('/api/v1/auth/register')
    .send({ email: 'second@example.test', password: 'test-only-password-270' })
    .expect(403);
  const created = await Promise.all(
    [1, 2].map(() =>
      api
        .post('/api/v1/workspaces')
        .set('Authorization', token)
        .send({ name: 'Demo' }),
    ),
  );
  expect(created.map((r) => r.status).sort()).toEqual([201, 429]);
  const workspaceId = created.find((r) => r.status === 201)!.body.id;
  await api
    .get(`/api/v1/workspaces/${workspaceId}`)
    .set('Authorization', `Bearer ${other.body.accessToken}`)
    .expect(404);
  await api.get(`/api/v1/workspaces/${workspaceId}`).expect(401);
  await api
    .patch(`/api/v1/workspaces/${workspaceId}`)
    .set('Authorization', token)
    .send({ maxRuns: 10000 })
    .expect(403);
  await api
    .post(`/api/v1/workspaces/${workspaceId}/credentials`)
    .set('Authorization', token)
    .send({})
    .expect(403);
  const workflows = await Promise.all(
    Array.from({ length: 6 }, () =>
      api
        .post(`/api/v1/workspaces/${workspaceId}/workflows`)
        .set('Authorization', token)
        .send(basic()),
    ),
  );
  expect(workflows.filter((r) => r.status === 201)).toHaveLength(5);
  expect(workflows.filter((r) => r.status === 429)).toHaveLength(1);
  const workflowId = workflows.find((r) => r.status === 201)!.body.id;
  const version = await api
    .post(`/api/v1/workflows/${workflowId}/publish`)
    .set('Authorization', token)
    .send({})
    .expect(201);
  const runs = await Promise.all(
    [1, 2].map((i) =>
      engine.start(version.body.id, { i }, `demo-${i}`).then(
        () => 'ok',
        (e) => e.code,
      ),
    ),
  );
  expect(runs.sort()).toEqual(['DEMO_CONCURRENT_RUN_LIMIT', 'ok'].sort());
  expect(await db.workflowRun.count({ where: { workspaceId } })).toBe(1);
  const stored = await db.workflowRun.findFirstOrThrow({
    where: { workspaceId },
  });
  await db.workflowRun.update({
    where: { id: stored.id },
    data: { status: 'FAILED' },
  });
  for (let i = 0; i < 19; i++) {
    const run = await engine.start(version.body.id, { i }, `daily-${i}`);
    await db.workflowRun.update({
      where: { id: run.id },
      data: { status: 'SUCCEEDED' },
    });
  }
  await expect(
    engine.start(version.body.id, {}, 'daily-overflow'),
  ).rejects.toMatchObject({ code: 'DEMO_DAILY_RUN_LIMIT' });
  await api
    .post(`/api/v1/runs/${stored.id}/retry`)
    .set('Authorization', token)
    .send({ acknowledgeSideEffects: true })
    .expect(429);
  const webhook = await db.trigger.create({
    data: {
      workspaceId,
      workflowId,
      versionId: version.body.id,
      kind: 'webhook',
      config: {},
    },
  });
  await expect(
    enqueueWebhook(engine, webhook.id, 'delivery', {}),
  ).rejects.toMatchObject({ code: 'DEMO_DAILY_RUN_LIMIT' });
  const schedule = await db.trigger.create({
    data: {
      workspaceId,
      workflowId,
      versionId: version.body.id,
      kind: 'schedule',
      config: { cron: '* * * * *', timezone: 'UTC', missedPolicy: 'coalesce' },
      nextAt: new Date(Date.now() - 60000),
    },
  });
  await processSchedules(engine);
  expect(
    (await db.trigger.findUniqueOrThrow({ where: { id: schedule.id } })).lastAt,
  ).toBeNull();
  expect(await db.workflowRun.count({ where: { workspaceId } })).toBe(20);
});

it('does not use spoofed forwarded addresses to bypass auth throttling', async () => {
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'private');
  const api = request(createApp(new Engine(createApplicationRegistry())));
  for (let i = 0; i < 30; i++)
    await api
      .post('/api/v1/auth/register')
      .set('X-Forwarded-For', `203.0.113.${i + 1}`)
      .send({})
      .expect(403);
  await api
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', '203.0.113.254')
    .send({})
    .expect(429);
});

it('enforces knowledge-base and document limits for mock ingestion', async () => {
  const api = request(createApp(new Engine(createApplicationRegistry())));
  const account = await api
    .post('/api/v1/auth/register')
    .send({
      email: 'knowledge@example.test',
      password: 'test-only-password-270',
    })
    .expect(201);
  const auth = `Bearer ${account.body.accessToken}`;
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'demo');
  const workspace = await api
    .post('/api/v1/workspaces')
    .set('Authorization', auth)
    .send({ name: 'Knowledge' })
    .expect(201);
  const root = `/api/v1/workspaces/${workspace.body.id}`;
  const definition = JSON.parse(
    readFileSync('examples/part2/knowledge-ingestion.json', 'utf8'),
  );
  const workflow = await api
    .post(`${root}/workflows`)
    .set('Authorization', auth)
    .send(definition)
    .expect(201);
  const version = await api
    .post(`/api/v1/workflows/${workflow.body.id}/publish`)
    .set('Authorization', auth)
    .send({})
    .expect(201);
  const base = {
    name: 'Base',
    ingestionVersionId: version.body.id,
    embedding: { provider: 'mock', model: 'hash-words-v1' },
  };
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      api.post(`${root}/knowledge-bases`).set('Authorization', auth).send(base),
    ),
  );
  expect(results.filter((r) => r.status === 201)).toHaveLength(2);
  expect(results.filter((r) => r.status === 429)).toHaveLength(1);
  const baseId = results.find((r) => r.status === 201)!.body.id;
  for (let i = 0; i < 5; i++) {
    const response = await api
      .post(`${root}/knowledge-bases/${baseId}/documents`)
      .set('Authorization', auth)
      .send({
        filename: `doc${i}.txt`,
        mediaType: 'text/plain',
        contentBase64: Buffer.from(`document ${i}`).toString('base64'),
        metadata: {},
      })
      .expect(202);
    await db.workflowRun.update({
      where: { id: response.body.document.runId },
      data: { status: 'SUCCEEDED' },
    });
  }
  await api
    .post(`${root}/knowledge-bases/${baseId}/documents`)
    .set('Authorization', auth)
    .send({
      filename: 'overflow.txt',
      mediaType: 'text/plain',
      contentBase64: Buffer.from('overflow').toString('base64'),
      metadata: {},
    })
    .expect(429);
});

it('rejects unsafe previously published versions at demo admission', async () => {
  const engine = new Engine(createApplicationRegistry(['example.com']));
  const api = request(createApp(engine));
  const account = await api
    .post('/api/v1/auth/register')
    .send({ email: 'legacy@example.test', password: 'test-only-password-270' })
    .expect(201);
  const auth = `Bearer ${account.body.accessToken}`;
  const workspace = await api
    .post('/api/v1/workspaces')
    .set('Authorization', auth)
    .send({ name: 'Legacy' })
    .expect(201);
  const definition = basic();
  definition.nodes[1] = {
    ...definition.nodes[1]!,
    type: 'http_request',
    config: { url: 'https://example.com', method: 'GET' },
  };
  const workflow = await api
    .post(`/api/v1/workspaces/${workspace.body.id}/workflows`)
    .set('Authorization', auth)
    .send(definition)
    .expect(201);
  const version = await api
    .post(`/api/v1/workflows/${workflow.body.id}/publish`)
    .set('Authorization', auth)
    .send({})
    .expect(201);
  vi.stubEnv('AGENTFLOW_DEPLOYMENT_MODE', 'demo');
  await expect(
    engine.start(version.body.id, {}, 'legacy-run'),
  ).rejects.toMatchObject({ code: 'DEMO_POLICY' });
});
