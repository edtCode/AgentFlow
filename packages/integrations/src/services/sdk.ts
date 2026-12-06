import { z } from 'zod';
import { isDemo } from '../../../shared/src/deployment.js';
import {
  resolveCredential,
  credentialReference,
  type credentialKind,
} from '../../../database/src/credentials.js';
import { transaction } from '../../../database/src/index.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, type Json } from '../../../shared/src/schemas.js';
import { lockOwnedExecution } from '../../../workflow-engine/src/context/ownership.js';
import type {
  ExecutionContext,
  NodeExecutor,
} from '../../../workflow-engine/src/registry/index.js';

export async function integrationCredential<
  K extends z.output<typeof credentialKind>,
>(
  ctx: ExecutionContext,
  reference: z.output<typeof credentialReference>,
  kind: K,
) {
  if (isDemo()) throw new ExecutionError('PERMANENT', 'DEMO_POLICY');
  return transaction(async (tx) => {
    await lockOwnedExecution(tx, ctx);
    return resolveCredential(tx, ctx, reference, kind);
  });
}

export function allowlisted(env: string, item: string) {
  return (process.env[env] ?? '')
    .split(',')
    .map((s) => s.trim())
    .includes(item);
}

export function integrationNode<C>(
  type: string,
  schema: z.ZodType<C>,
  safeToRetry: (c: C) => boolean,
  execute: (config: C, ctx: ExecutionContext) => Promise<Json>,
): NodeExecutor<C> {
  return {
    type,
    metadata: {
      description: type.replaceAll('_', ' '),
      ports: ['default'],
      config: boundedJson(z.toJSONSchema(schema, { io: 'input' })) as Record<
        string,
        Json
      >,
    },
    validate: (v) => schema.parse(v),
    safeToRetry,
    execute: async (_input, c, ctx) => ({ output: await execute(c, ctx) }),
  };
}

/** Only fixed service origins are passed by adapters; redirects are always disabled. */
export async function requestService(
  ctx: ExecutionContext,
  url: URL,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: Json,
  idempotent = method === 'GET',
) {
  const timeout = Math.min(15000, ctx.deadline.getTime() - Date.now());
  if (ctx.signal.aborted || timeout <= 0)
    throw new ExecutionError('CANCELLED', 'INTEGRATION_CANCELLED');
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeout)]);
  const unknown = idempotent ? 'RETRYABLE' : 'UNCERTAIN';
  try {
    const response = await fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        const hint = response.headers.get('retry-after') ?? '';
        const delay = /^\d{1,8}$/.test(hint)
          ? Number(hint) * 1000
          : Date.parse(hint) - Date.now();
        throw new ExecutionError(
          idempotent ? 'RETRYABLE' : 'PERMANENT',
          'INTEGRATION_RATE_LIMITED',
          Number.isFinite(delay)
            ? Math.min(86400000, Math.max(0, delay))
            : undefined,
        );
      }
      if (response.status === 408 || response.status >= 500)
        throw new ExecutionError(unknown, 'INTEGRATION_UPSTREAM_ERROR');
      if (response.status === 401 || response.status === 403)
        throw new ExecutionError('PERMANENT', 'INTEGRATION_UNAUTHORIZED');
      throw new ExecutionError('PERMANENT', 'INTEGRATION_REQUEST_REJECTED');
    }
    const reader = response.body?.getReader();
    if (!reader)
      throw new ExecutionError(
        method === 'GET' ? 'PERMANENT' : unknown,
        'INTEGRATION_INVALID_RESPONSE',
      );
    let bytes = 0;
    const parts: Uint8Array[] = [];
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 524288) {
          await reader.cancel();
          throw new ExecutionError(
            method === 'GET' ? 'PERMANENT' : unknown,
            'INTEGRATION_RESPONSE_LIMIT',
          );
        }
        parts.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    try {
      return boundedJson(
        JSON.parse(Buffer.concat(parts).toString('utf8')),
        524288,
      );
    } catch {
      throw new ExecutionError(
        method === 'GET' ? 'PERMANENT' : unknown,
        'INTEGRATION_INVALID_RESPONSE',
      );
    }
  } catch (error) {
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError(unknown, 'INTEGRATION_TRANSPORT_FAILURE');
  }
}

export function checkedResult<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  secrets: string[],
  write = false,
): z.output<S> {
  const data = schema.safeParse(raw);
  if (
    !data.success ||
    secrets.some((secret) => JSON.stringify(data.data).includes(secret))
  )
    throw new ExecutionError(
      write ? 'UNCERTAIN' : 'PERMANENT',
      'INTEGRATION_INVALID_RESPONSE',
    );
  return data.data;
}
