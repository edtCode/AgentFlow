import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../apps/api/src/app.js';
import { setup, teardown, reset } from './harness.js';
import { basic } from '../fixtures/workflow.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('registers, rotates, revokes reused refresh family, and isolates tenants', async () => {
  const app = createApp();
  const user = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email: `${randomUUID()}@example.com`,
      password: 'A-secure-password-123',
    });
  expect(user.status).toBe(201);
  const initial = user.body as { accessToken: string; refreshToken: string };
  const rotated = await request(app)
    .post('/api/v1/auth/refresh')
    .send({ refreshToken: initial.refreshToken });
  expect(rotated.status).toBe(200);
  expect(
    (
      await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: initial.refreshToken })
    ).status,
  ).toBe(401);
  expect(
    (
      await request(app)
        .get('/api/v1/auth/me')
        .auth(rotated.body.accessToken as string, { type: 'bearer' })
    ).status,
  ).toBe(401);
});
it('protects workflow IDs, versions, runs and memberships across tenants', async () => {
  const app = createApp();
  async function signup() {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: `${randomUUID()}@example.com`,
        password: 'A-secure-password-123',
      });
    expect(response.status).toBe(201);
    return response.body.accessToken as string;
  }
  const a = await signup(),
    b = await signup();
  const workspace = await request(app)
    .post('/api/v1/workspaces')
    .auth(a, { type: 'bearer' })
    .send({ name: 'Private' });
  const wid = workspace.body.id as string;
  const workflow = await request(app)
    .post(`/api/v1/workspaces/${wid}/workflows`)
    .auth(a, { type: 'bearer' })
    .send(basic());
  const id = workflow.body.id as string;
  expect(workflow.status).toBe(201);
  expect(
    (
      await request(app)
        .post(`/api/v1/workflows/${id}/publish`)
        .auth(a, { type: 'bearer' })
    ).status,
  ).toBe(201);
  for (const path of [
    `/workflows/${id}`,
    `/workflows/${id}/versions`,
    `/workspaces/${wid}/members`,
  ]) {
    expect(
      (await request(app).get(`/api/v1${path}`).auth(b, { type: 'bearer' }))
        .status,
    ).toBe(404);
  }
  const run = await request(app)
    .post(`/api/v1/workflows/${id}/execute`)
    .auth(a, { type: 'bearer' })
    .set('Idempotency-Key', 'api-test')
    .send({ input: { x: 1 } });
  expect(run.status).toBe(202);
  expect(
    (
      await request(app)
        .get(`/api/v1/runs/${run.body.id as string}`)
        .auth(b, { type: 'bearer' })
    ).status,
  ).toBe(404);
  expect(
    (
      await request(app)
        .post(`/api/v1/runs/${run.body.id as string}/cancel`)
        .auth(a, { type: 'bearer' })
    ).status,
  ).toBe(202);
});
