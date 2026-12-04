import { z } from 'zod';
import { limits } from './limits.js';
export const json: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(json).max(10000),
    z.record(z.string(), json).superRefine((v, c) => {
      if (
        Object.keys(v).some((k) =>
          ['__proto__', 'constructor', 'prototype'].includes(k),
        )
      )
        c.addIssue({ code: 'custom', message: 'Unsafe object key' });
    }),
  ]),
);
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export const retrySchema = z
  .object({
    maxAttempts: z.number().int().min(1).max(10).default(3),
    initialDelayMs: z.number().int().min(100).max(60000).default(1000),
    multiplier: z.number().min(1).max(10).default(2),
    maxDelayMs: z.number().int().min(100).max(86400000).default(60000),
    jitter: z.number().min(0).max(1).default(0.2),
  })
  .prefault({});
export const nodeSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    type: z.string().min(1).max(80),
    config: z.record(z.string(), json).default({}),
    retry: retrySchema,
    timeoutMs: z.number().int().min(100).max(300000).default(30000),
    position: z
      .object({ x: z.number().finite(), y: z.number().finite() })
      .optional(),
  })
  .strict();
export const workflowSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(2000).default(''),
    schemaVersion: z.literal(1),
    nodes: z.array(nodeSchema).min(1).max(500),
    edges: z
      .array(
        z
          .object({
            source: z.string(),
            target: z.string(),
            sourcePort: z.enum(['default', 'true', 'false']).default('default'),
          })
          .strict(),
      )
      .max(2000),
    settings: z
      .object({
        maxConcurrency: z.number().int().min(1).max(50).default(5),
        timeoutMs: z.number().int().min(1000).max(86400000).default(60000),
        failurePolicy: z
          .enum(['fail_fast', 'continue_independent'])
          .default('fail_fast'),
      })
      .prefault({}),
  })
  .strict();
export type Workflow = z.infer<typeof workflowSchema>;
export type WorkflowNode = Workflow['nodes'][number];
export const uuid = z.string().uuid();
export function boundedJson(
  value: unknown,
  max = limits().MAX_PAYLOAD_BYTES,
): Json {
  assertJsonDepth(value);
  const result = json.parse(value);
  if (Buffer.byteLength(JSON.stringify(result)) > max)
    throw new Error('JSON payload too large');
  return result;
}
export function assertJsonDepth(value: unknown) {
  const pending: [unknown, number][] = [[value, 0]];
  let count = 0;
  while (pending.length) {
    const [v, depth] = pending.pop()!;
    if (depth > 32 || ++count > 20000)
      throw new Error('JSON complexity limit exceeded');
    if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        if (['__proto__', 'prototype', 'constructor'].includes(k))
          throw new Error('Unsafe object key');
        pending.push([child, depth + 1]);
      }
    }
  }
}
