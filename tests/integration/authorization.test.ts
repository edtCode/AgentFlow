import { beforeAll, beforeEach, afterAll, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { setup, teardown, reset } from './harness.js';
import { createApp } from '../../apps/api/src/app.js';
import { basic } from '../fixtures/workflow.js';
beforeAll(setup);
beforeEach(reset);
afterAll(teardown);
it('enforces viewer restrictions, privileged role protection and revocation', async () => {
  const app = createApp();
  async function user() {
    const r = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: `${randomUUID()}@example.com`,
        password: 'A-secure-password-123',
      });
    return {
      token: r.body.accessToken as string,
      id: r.body.user.id as string,
    };
  }
  const owner = await user(),
    viewer = await user(),
    admin = await user();
  const w = await request(app)
    .post('/api/v1/workspaces')
    .auth(owner.token, { type: 'bearer' })
    .send({ name: 'RBAC' });
  const wid = w.body.id as string;
  for (const [u, role] of [
    [viewer, 'VIEWER'],
    [admin, 'ADMIN'],
  ] as const)
    expect(
      (
        await request(app)
          .post(`/api/v1/workspaces/${wid}/members`)
          .auth(owner.token, { type: 'bearer' })
          .send({ userId: u.id, role })
      ).status,
    ).toBe(201);
  expect(
    (
      await request(app)
        .get(`/api/v1/workspaces/${wid}`)
        .auth(viewer.token, { type: 'bearer' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .post(`/api/v1/workspaces/${wid}/workflows`)
        .auth(viewer.token, { type: 'bearer' })
        .send(basic())
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .patch(`/api/v1/workspaces/${wid}/members/${viewer.id}`)
        .auth(admin.token, { type: 'bearer' })
        .send({ role: 'OWNER' })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .delete(`/api/v1/workspaces/${wid}/members/${owner.id}`)
        .auth(admin.token, { type: 'bearer' })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .delete(`/api/v1/workspaces/${wid}/members/${viewer.id}`)
        .auth(owner.token, { type: 'bearer' })
    ).status,
  ).toBe(204);
  expect(
    (
      await request(app)
        .get(`/api/v1/workspaces/${wid}`)
        .auth(viewer.token, { type: 'bearer' })
    ).status,
  ).toBe(404);
});
it('manages a timezone-aware persisted schedule through REST', async () => {
  const app = createApp();
  const u = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email: `${randomUUID()}@example.com`,
      password: 'A-secure-password-123',
    });
  const token = u.body.accessToken as string;
  const w = await request(app)
    .post('/api/v1/workspaces')
    .auth(token, { type: 'bearer' })
    .send({ name: 'Schedules' });
  const graph = basic();
  graph.nodes[0]!.type = 'schedule_trigger';
  const f = await request(app)
    .post(`/api/v1/workspaces/${w.body.id as string}/workflows`)
    .auth(token, { type: 'bearer' })
    .send(graph);
  const id = f.body.id as string;
  await request(app)
    .post(`/api/v1/workflows/${id}/publish`)
    .auth(token, { type: 'bearer' });
  const trigger = await request(app)
    .post(`/api/v1/workflows/${id}/triggers`)
    .auth(token, { type: 'bearer' })
    .send({
      kind: 'schedule',
      config: { cron: '*/5 * * * *', timezone: 'UTC' },
    });
  expect(trigger.status).toBe(201);
  expect(trigger.body.next_at).toBeTruthy();
  const tid = trigger.body.id as string;
  expect(
    (
      await request(app)
        .patch(`/api/v1/triggers/${tid}`)
        .auth(token, { type: 'bearer' })
        .send({ enabled: false })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .get(`/api/v1/workflows/${id}/triggers`)
        .auth(token, { type: 'bearer' })
    ).body[0].enabled,
  ).toBe(false);
  expect(
    (
      await request(app)
        .delete(`/api/v1/triggers/${tid}`)
        .auth(token, { type: 'bearer' })
    ).status,
  ).toBe(204);
});
