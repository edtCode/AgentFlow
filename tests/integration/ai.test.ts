import request from 'supertest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vitest';
import { createApp } from '../../apps/api/src/app.js';
import { db } from '../../packages/database/src/index.js';
import { fixture, reset, setup, teardown } from './harness.js';
import { basic } from '../fixtures/workflow.js';
import { encryptCredential } from '../../packages/database/src/credentials.js';
import { ExecutionError } from '../../packages/shared/src/errors.js';

beforeAll(setup);
afterAll(teardown);
beforeEach(reset);
afterEach(() => vi.unstubAllEnvs());
afterEach(() => vi.unstubAllGlobals());

it('isolates credential metadata, persists ciphertext and revokes exact references', async () => {
  vi.stubEnv('CREDENTIAL_ACTIVE_KEY', 'test');
  vi.stubEnv('CREDENTIAL_KEYS', `test:${randomBytes(32).toString('base64')}`);
  const api = request(createApp());
  async function owner(email: string) {
    const account = await api
      .post('/api/v1/auth/register')
      .send({ email, password: randomBytes(16).toString('hex') })
      .expect(201);
    const authorization = `Bearer ${account.body.accessToken}`;
    const workspace = await api
      .post('/api/v1/workspaces')
      .set('Authorization', authorization)
      .send({ name: email })
      .expect(201);
    return { authorization, workspaceId: workspace.body.id };
  }
  const a = await owner('a@example.test');
  const b = await owner('b@example.test');
  const key = randomBytes(32).toString('hex');
  const path = `/api/v1/workspaces/${a.workspaceId}/credentials`;
  const created = await api
    .post(path)
    .set('Authorization', a.authorization)
    .send({
      name: 'test',
      kind: 'openai',
      workflowIds: [],
      secret: { apiKey: key },
    })
    .expect(201);
  expect(created.text.includes(key)).toBe(false);
  expect(created.body).not.toHaveProperty('ciphertext');
  expect(created.body).not.toHaveProperty('secret');
  const stored = await db.workspaceCredential.findUniqueOrThrow({
    where: { id: created.body.id },
  });
  expect(Buffer.from(stored.ciphertext!).includes(key)).toBe(false);
  await api
    .get(`${path}/${stored.id}`)
    .set('Authorization', b.authorization)
    .expect(404);
  await api
    .get(`/api/v1/workspaces/${b.workspaceId}/credentials/${stored.id}`)
    .set('Authorization', b.authorization)
    .expect(404);
  await api
    .post(`${path}/${stored.id}/revoke`)
    .set('Authorization', a.authorization)
    .expect(200);
  const revoked = await db.workspaceCredential.findUniqueOrThrow({
    where: { id: stored.id },
  });
  expect(revoked.revokedAt).toBeInstanceOf(Date);
  expect(revoked.ciphertext).toBeNull();
  await api
    .delete(`${path}/${stored.id}`)
    .set('Authorization', a.authorization)
    .expect(204);
});

it('serializes paid reservations and rejects revoked references before dispatch', async () => {
  vi.stubEnv('CREDENTIAL_ACTIVE_KEY', 'test');
  vi.stubEnv('CREDENTIAL_KEYS', `test:${randomBytes(32).toString('base64')}`);
  vi.stubEnv(
    'AI_MODEL_PRICES',
    JSON.stringify([
      { provider: 'openai', model: 'fixture', input: 1000000, output: 1000000 },
    ]),
  );
  const id = randomUUID();
  const graph = basic();
  graph.nodes[1] = {
    ...graph.nodes[1]!,
    type: 'llm',
    config: {
      provider: 'openai',
      model: 'fixture',
      credential: { id, version: 1 },
      prompt: 'Summarize input.',
    },
  };
  const { engine, versionId, workspaceId, workflowId } = await fixture(graph);
  engine.options.leaseMs = 30000;
  const identity = {
    workspaceId,
    id,
    workflowIds: [workflowId],
    kind: 'openai',
    version: 1,
  };
  await db.workspaceCredential.create({
    data: {
      ...identity,
      ...encryptCredential(identity, {
        apiKey: randomBytes(24).toString('hex'),
      }),
      name: 'budget test',
    },
  });
  await db.aiBudget.create({
    data: {
      workspaceId,
      requestTokens: 2000,
      nodeTokens: 4000,
      workflowMicros: 2000n,
      dailyMicros: 2000n,
      concurrent: 4,
    },
  });
  let release!: (response: Response) => void;
  let dispatch!: () => void;
  const releases = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const dispatched = new Promise<void>((resolve) => {
    dispatch = resolve;
  });
  const upstream = vi.fn(() => {
    dispatch();
    return releases;
  });
  vi.stubGlobal('fetch', upstream);
  await Promise.all([
    engine.start(versionId, {}, randomUUID()),
    engine.start(versionId, {}, randomUUID()),
  ]);
  const roots = [
    (await engine.claim(randomUUID()))!,
    (await engine.claim(randomUUID()))!,
  ];
  for (const root of roots) {
    expect(root.node.node_id).toBe(graph.nodes[0]!.id);
    await engine.complete(root.node, { output: {} });
  }
  const first = (await engine.claim(randomUUID()))!,
    second = (await engine.claim(randomUUID()))!;
  const execution = engine.execute(first, AbortSignal.timeout(8000));
  try {
    await Promise.race([
      dispatched,
      execution.then(() => {
        throw new Error('Provider never dispatched');
      }),
    ]);
    await expect(
      engine.execute(second, AbortSignal.timeout(8000)),
    ).rejects.toMatchObject({ message: 'AI_BUDGET_EXCEEDED' });
    expect(upstream).toHaveBeenCalledTimes(1);
    // An in-flight dispatch is allowed to finish after revocation. Reset the
    // budget to prove the next attempt is denied by credential policy itself.
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`;
      await tx.workspaceCredential.update({
        where: { id },
        data: {
          revokedAt: new Date(),
          nonce: null,
          ciphertext: null,
          tag: null,
        },
      });
      await tx.aiBudget.update({
        where: { workspaceId },
        data: { dailyMicros: 8000n },
      });
    });
    await expect(
      engine.execute(second, AbortSignal.timeout(8000)),
    ).rejects.toEqual(
      new ExecutionError('PERMANENT', 'CREDENTIAL_UNAVAILABLE'),
    );
  } finally {
    release(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'done' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
      ),
    );
    await execution;
  }
  expect(await db.aiUsage.count({ where: { workspaceId } })).toBe(1);
});

it('runs structured mock generation through the queue and persists usage', async () => {
  const graph = basic();
  graph.nodes[1] = {
    ...graph.nodes[1]!,
    type: 'information_extractor',
    config: {
      provider: 'mock',
      model: 'deterministic',
      prompt: 'Extract the order',
      mockResponse: '{"order":"ORD-1"}',
      outputSchema: {
        type: 'object',
        properties: { order: { type: 'string' } },
        required: ['order'],
        additionalProperties: false,
      },
    },
  };
  const { engine, versionId } = await fixture(graph);
  const run = await engine.start(versionId, { order: 'ORD-1' }, randomUUID());
  for (let i = 0; i < 2; i++) {
    const claim = await engine.claim(randomUUID());
    expect(claim).not.toBeNull();
    expect(
      await engine.complete(
        claim!.node,
        await engine.execute(claim!, new AbortController().signal),
      ),
    ).toBe(true);
  }
  expect(
    await db.workflowRun.findUnique({ where: { id: run.id } }),
  ).toMatchObject({ status: 'SUCCEEDED' });
  const node = await db.nodeRun.findFirst({
    where: { runId: run.id, nodeId: graph.nodes[1]!.id },
  });
  expect(node?.output).toMatchObject({ data: { order: 'ORD-1' } });
  expect(
    await db.aiUsage.findFirst({ where: { runId: run.id } }),
  ).toMatchObject({ outcome: 'SUCCEEDED', costMicros: 0n, outputTokens: 17 });
});
