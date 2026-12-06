import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import { isDemo } from '../../../shared/src/deployment.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import { boundedJson, json, type Json } from '../../../shared/src/schemas.js';
import type {
  NodeExecutor,
  ExecutionContext,
  NodeResult,
} from '../../../workflow-engine/src/registry/index.js';
export const httpConfig = z
  .object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: z.string().url().max(4096),
    headers: z.record(z.string(), z.string().max(4096)).default({}),
    query: z.record(z.string(), z.string()).default({}),
    body: json.optional(),
    timeoutMs: z.number().int().min(100).max(30000).default(10000),
    maxResponseBytes: z.number().int().min(1).max(262144).default(262144),
    idempotencySupported: z.boolean().default(false),
  })
  .strict()
  .superRefine((v, c) => {
    try {
      const url = new URL(v.url);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        (url.port && url.port !== '443')
      )
        c.addIssue({
          code: 'custom',
          message: 'Only credential-free HTTPS on port 443 is allowed',
        });
    } catch {
      c.addIssue({ code: 'custom', message: 'Invalid HTTPS URL' });
    }
    for (const key of Object.keys(v.headers))
      if (
        [
          'host',
          'connection',
          'content-length',
          'transfer-encoding',
          'cookie',
          'authorization',
          'proxy-authorization',
        ].includes(key.toLowerCase())
      )
        c.addIssue({
          code: 'custom',
          message: 'Credential and transport headers are prohibited in Part 1',
        });
    for (const [key, value] of Object.entries(v.headers)) {
      try {
        http.validateHeaderName(key);
        http.validateHeaderValue(key, value);
      } catch {
        c.addIssue({ code: 'custom', message: 'Invalid HTTP header' });
      }
    }
  });
export function publicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}
export async function destination(
  url: URL,
  hosts: string[],
  signal?: AbortSignal,
) {
  if (isDemo()) throw new ExecutionError('PERMANENT', 'DEMO_POLICY');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  )
    throw new ExecutionError(
      'PERMANENT',
      'Only credential-free HTTPS on port 443 is allowed',
    );
  if (!hosts.includes(url.hostname.toLowerCase()))
    throw new ExecutionError('PERMANENT', 'Destination not allowlisted');
  signal?.throwIfAborted();
  const addresses = await new Promise<{ address: string; family: number }[]>(
    (resolve, reject) => {
      const abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      void lookup(url.hostname, { all: true, verbatim: true }).then(
        (addresses) => {
          signal?.removeEventListener('abort', abort);
          resolve(addresses);
        },
        (error: unknown) => {
          signal?.removeEventListener('abort', abort);
          reject(error);
        },
      );
    },
  );
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw new ExecutionError('PERMANENT', 'Prohibited network destination');
  return addresses[0]!;
}
async function request(
  config: z.infer<typeof httpConfig>,
  context: ExecutionContext,
  hosts: string[],
  target = new URL(config.url),
  redirects = 0,
  bearer?: string,
): Promise<NodeResult> {
  for (const [k, v] of Object.entries(config.query))
    if (!redirects) target.searchParams.set(k, v);
  let pinned: Awaited<ReturnType<typeof destination>>;
  try {
    pinned = await destination(target, hosts, context.signal);
  } catch (error) {
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError(
      config.method === 'GET' || config.idempotencySupported
        ? 'RETRYABLE'
        : 'PERMANENT',
      'DNS resolution failed',
    );
  }
  context.signal.throwIfAborted();
  const headers: http.OutgoingHttpHeaders = redirects
    ? {}
    : { ...config.headers };
  if (config.idempotencySupported && !redirects)
    headers['Idempotency-Key'] = context.idempotencyKey;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const body =
    config.body === undefined ? undefined : JSON.stringify(config.body);
  if (body) headers['Content-Type'] = 'application/json';
  const safe = config.method === 'GET' || config.idempotencySupported;
  return new Promise<NodeResult>((resolve, reject) => {
    let received = false;
    const req = https.request(
      target,
      {
        method: config.method,
        headers,
        signal: context.signal,
        // Bind the connection to the address we validated; never resolve twice.
        lookup: (_hostname, _options, callback) =>
          callback(null, pinned.address, pinned.family),
        agent: false,
        family: pinned.family,
      },
      (res) => {
        received = true;
        const status = res.statusCode ?? 500;
        if ([301, 302, 303, 307, 308].includes(status)) {
          res.resume();
          if (
            bearer ||
            redirects >= 3 ||
            !res.headers.location ||
            config.method !== 'GET'
          ) {
            reject(
              new ExecutionError('PERMANENT', 'Unsafe or excessive redirects'),
            );
            return;
          }
          try {
            request(
              { ...config, headers: {}, query: {} },
              context,
              hosts,
              new URL(res.headers.location, target),
              redirects + 1,
            ).then(resolve, reject);
          } catch {
            reject(new ExecutionError('PERMANENT', 'Invalid redirect target'));
          }
          return;
        }
        if (status >= 400) {
          res.resume();
          const retry = status === 429 || status >= 500;
          const retryHeader = res.headers['retry-after'];
          let retryMs: number | undefined;
          if (retryHeader) {
            const seconds = Number(retryHeader);
            retryMs = Number.isFinite(seconds)
              ? seconds * 1000
              : Date.parse(retryHeader) - Date.now();
            if (!Number.isFinite(retryMs)) retryMs = undefined;
          }
          reject(
            new ExecutionError(
              !safe && retry
                ? 'UNCERTAIN'
                : retry && safe
                  ? 'RETRYABLE'
                  : 'PERMANENT',
              `HTTP ${status}`,
              retryMs,
            ),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > config.maxResponseBytes) {
            res.destroy();
            reject(new ExecutionError('PERMANENT', 'Response too large'));
          } else chunks.push(chunk);
        });
        res.on('error', () =>
          reject(
            new ExecutionError(
              safe ? 'RETRYABLE' : 'UNCERTAIN',
              'Response connection failed',
            ),
          ),
        );
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            const data: unknown = res.headers['content-type']?.includes('json')
              ? JSON.parse(text)
              : text;
            const output = boundedJson(data);
            if (
              bearer &&
              (text.includes(bearer) || JSON.stringify(output).includes(bearer))
            )
              throw new Error('Secret in response');
            resolve({ output, metadata: { status } });
          } catch {
            reject(
              new ExecutionError('PERMANENT', 'Invalid or oversized response'),
            );
          }
        });
      },
    );
    req.setTimeout(config.timeoutMs, () =>
      req.destroy(new Error('HTTP timeout')),
    );
    req.on('error', (error) =>
      reject(
        new ExecutionError(
          safe ? 'RETRYABLE' : received ? 'UNCERTAIN' : 'UNCERTAIN',
          bearer ? 'HTTP connection failed' : error.message,
        ),
      ),
    );
    if (body) req.write(body);
    req.end();
  });
}

export function credentialedHttpGet(
  config: z.output<typeof httpConfig>,
  context: ExecutionContext,
  hosts: string[],
  bearer: string,
) {
  return request(
    config,
    {
      ...context,
      signal: AbortSignal.any([
        context.signal,
        AbortSignal.timeout(config.timeoutMs),
      ]),
    },
    hosts,
    new URL(config.url),
    0,
    bearer,
  );
}
export function httpExecutor(
  hosts: string[],
): NodeExecutor<z.infer<typeof httpConfig>> {
  return {
    type: 'http_request',
    metadata: {
      description: 'Allowlisted HTTPS request; no inline credentials',
      ports: ['default'],
      config: boundedJson(
        z.toJSONSchema(httpConfig, { io: 'input' }),
        262144,
      ) as Record<string, Json>,
    },
    validate: (c) => httpConfig.parse(c),
    safeToRetry: (c) => c.method === 'GET' || c.idempotencySupported,
    execute: (_i, c, ctx) =>
      request(
        c,
        {
          ...ctx,
          signal: AbortSignal.any([
            ctx.signal,
            AbortSignal.timeout(c.timeoutMs),
          ]),
        },
        hosts,
      ),
  };
}
