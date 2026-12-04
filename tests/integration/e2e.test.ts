import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import request from 'supertest';
import { setup, teardown, reset } from './harness.js';
import { createApp } from '../../apps/api/src/app.js';
import { workflowSchema } from '../../packages/shared/src/schemas.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('executes the shipped conditional example from REST with an independent worker', async () => {
  const app = createApp(),
    email = `${randomUUID()}@example.com`,
    password = 'A-secure-password-123';
  expect(
    (await request(app).post('/api/v1/auth/register').send({ email, password }))
      .status,
  ).toBe(201);
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password });
  expect(login.status).toBe(200);
  const token = login.body.accessToken as string;
  const workspace = await request(app)
    .post('/api/v1/workspaces')
    .auth(token, { type: 'bearer' })
    .send({ name: 'Example' });
  const wid = workspace.body.id as string;
  const definition = workflowSchema.parse(
    JSON.parse(readFileSync('examples/workflows/03-conditional.json', 'utf8')),
  );
  const workflow = await request(app)
    .post(`/api/v1/workspaces/${wid}/workflows`)
    .auth(token, { type: 'bearer' })
    .send(definition);
  const workflowId = workflow.body.id as string;
  expect(workflow.status).toBe(201);
  expect(
    (
      await request(app)
        .post(`/api/v1/workflows/${workflowId}/publish`)
        .auth(token, { type: 'bearer' })
    ).status,
  ).toBe(201);
  const run = await request(app)
    .post(`/api/v1/workflows/${workflowId}/execute`)
    .auth(token, { type: 'bearer' })
    .send({ input: { enabled: true, recordKey: 'example-record' } });
  expect(run.status).toBe(202);
  const runId = run.body.id as string;
  const worker = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/worker/src/index.ts'],
    {
      env: { ...process.env, LOG_LEVEL: 'silent', POLL_MS: '50' },
      stdio: 'ignore',
    },
  );
  try {
    let state = 'RUNNING';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && state !== 'SUCCEEDED') {
      const response = await request(app)
        .get(`/api/v1/runs/${runId}`)
        .auth(token, { type: 'bearer' });
      state = response.body.status as string;
      if (state !== 'SUCCEEDED') await pause(100);
    }
    expect(state).toBe('SUCCEEDED');
    const nodes = await request(app)
      .get(`/api/v1/runs/${runId}/nodes`)
      .auth(token, { type: 'bearer' });
    const output = (nodes.body as { node_id: string; output: unknown }[]).find(
      (n) => n.node_id === 'save',
    )!.output;
    expect(output).toEqual([{ branch: 'approved' }]);
  } finally {
    await new Promise<void>((resolve) => {
      if (worker.exitCode !== null) {
        resolve();
        return;
      }
      worker.once('exit', () => resolve());
      worker.kill('SIGTERM');
    });
  }
  expect(
    (
      await request(app)
        .post('/api/v1/auth/logout')
        .auth(token, { type: 'bearer' })
    ).status,
  ).toBe(204);
  expect(
    (await request(app).get('/api/v1/auth/me').auth(token, { type: 'bearer' }))
      .status,
  ).toBe(401);
});
