import { it, expect, vi, beforeEach } from 'vitest';
import { PassThrough } from 'node:stream';
import type { ClientRequest, IncomingMessage } from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { httpExecutor } from '../../packages/integrations/src/http/index.js';
import type { ExecutionContext } from '../../packages/workflow-engine/src/registry/index.js';
import { logger } from '../../packages/shared/src/logger.js';
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('node:https', () => ({ default: { request: vi.fn() } }));
beforeEach(() => {
  vi.mocked(lookup).mockReset();
  vi.mocked(lookup).mockResolvedValue([
    { address: '93.184.216.34', family: 4 },
  ] as never);
  vi.mocked(https.request).mockReset();
});
const context = (): ExecutionContext => ({
  workspaceId: 'w',
  workflowId: 'wf',
  versionId: 'v',
  runId: 'r',
  nodeRunId: 'nr',
  nodeId: 'n',
  attempt: 1,
  fence: 1,
  workerId: 'worker',
  idempotencyKey: 'stable',
  signal: new AbortController().signal,
  deadline: new Date(Date.now() + 10000),
  logger,
  dependencies: {},
  trigger: {},
});
function respond(
  status: number,
  body: string,
  headers: Record<string, string> = {},
) {
  vi.mocked(https.request).mockImplementation(((...args: unknown[]) => {
    const callback = args[2] as (response: IncomingMessage) => void;
    const req = new PassThrough();
    Object.assign(req, {
      setTimeout: vi.fn(),
      end: () => {
        queueMicrotask(() => {
          const res = Object.assign(new PassThrough(), {
            statusCode: status,
            headers: { 'content-type': 'application/json', ...headers },
          });
          callback(res as unknown as IncomingMessage);
          res.end(body);
        });
      },
    });
    return req as unknown as ClientRequest;
  }) as typeof https.request);
}
it('pins a validated DNS address and sends stable idempotency headers', async () => {
  respond(200, '{"id":42}');
  const executor = httpExecutor(['example.com']);
  const result = await executor.execute(
    {},
    executor.validate({
      url: 'https://example.com',
      method: 'POST',
      idempotencySupported: true,
    }),
    context(),
  );
  expect(result.output).toEqual({ id: 42 });
  const options = vi.mocked(https.request).mock
    .calls[0]![1] as https.RequestOptions;
  expect(options.agent).toBe(false);
  expect(options.family).toBe(4);
  expect(options.headers).toMatchObject({ 'Idempotency-Key': 'stable' });
  expect(options.lookup).toBeTypeOf('function');
});
it.each([429, 503])(
  'classifies safe HTTP %s with Retry-After',
  async (status) => {
    respond(status, '{}', { 'retry-after': '2' });
    const e = httpExecutor(['example.com']);
    await expect(
      e.execute({}, e.validate({ url: 'https://example.com' }), context()),
    ).rejects.toMatchObject({ kind: 'RETRYABLE', retryAfterMs: 2000 });
  },
);
it('does not retry uncertain unsafe external outcomes', async () => {
  respond(503, '{}');
  const e = httpExecutor(['example.com']);
  await expect(
    e.execute(
      {},
      e.validate({ url: 'https://example.com', method: 'POST' }),
      context(),
    ),
  ).rejects.toMatchObject({ kind: 'UNCERTAIN' });
});
it('revalidates redirects before connecting and rejects private answers', async () => {
  respond(302, '{}', { location: 'https://private.example.com/' });
  vi.mocked(lookup)
    .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
    .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never);
  const e = httpExecutor(['example.com', 'private.example.com']);
  await expect(
    e.execute({}, e.validate({ url: 'https://example.com' }), context()),
  ).rejects.toMatchObject({ kind: 'PERMANENT' });
  expect(https.request).toHaveBeenCalledTimes(1);
});
it('enforces response-size and JSON parsing limits', async () => {
  respond(200, '{"long":"value"}');
  const e = httpExecutor(['example.com']);
  await expect(
    e.execute(
      {},
      e.validate({ url: 'https://example.com', maxResponseBytes: 2 }),
      context(),
    ),
  ).rejects.toMatchObject({ kind: 'PERMANENT' });
  respond(200, 'not json');
  await expect(
    e.execute({}, e.validate({ url: 'https://example.com' }), context()),
  ).rejects.toMatchObject({ kind: 'PERMANENT' });
});
