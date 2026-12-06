import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isDemo } from '../../../shared/src/deployment.js';
import {
  resolveCredential,
  credentialReference,
} from '../../../database/src/credentials.js';
import { ExecutionError } from '../../../shared/src/errors.js';
import type { ExecutionContext } from '../../../workflow-engine/src/registry/index.js';
import { configuredPrices } from '../llm/index.js';
import { modelSchema, ProviderError, requestJson } from '../providers/index.js';
import { costMicros, reserveUsage, settleUsage } from '../usage.js';

export const dimension = 256;
export const embeddingConfig = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.literal('mock'),
    model: z.literal('hash-words-v1'),
  }),
  z.strictObject({
    provider: z.literal('openai'),
    model: modelSchema,
    credential: credentialReference,
  }),
]);
export type EmbeddingConfig = z.output<typeof embeddingConfig>;

export function mockEmbedding(text: string) {
  const vector = Array<number>(dimension).fill(0);
  const words =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const word of words) {
    const hash = createHash('sha256').update(word).digest();
    const index = hash[0]!;
    vector[index] = vector[index]! + (hash[1]! % 2 ? 1 : -1);
  }
  if (!vector.some(Boolean)) vector[0] = 1;
  return vector;
}

const vectorSchema = z
  .array(z.number().finite().min(-1000000).max(1000000))
  .length(dimension)
  .refine((v) => v.some((x) => Math.abs(x) >= 1e-8));
export function vectorParameter(value: unknown) {
  const v = vectorSchema.safeParse(value);
  if (!v.success)
    throw new ExecutionError('PERMANENT', 'EMBEDDING_INVALID_VECTOR');
  return JSON.stringify(v.data);
}

export async function embed(
  ctx: ExecutionContext,
  config: EmbeddingConfig,
  input: string[],
  invocation: string,
  document?: { id: string; version: number },
) {
  if (isDemo() && config.provider !== 'mock')
    throw new ExecutionError('PERMANENT', 'DEMO_POLICY');
  if (
    !input.length ||
    input.length > 32 ||
    input.some((t) => !t.trim() || Buffer.byteLength(t) > 8192)
  )
    throw new ExecutionError('PERMANENT', 'EMBEDDING_INVALID_INPUT');
  const tariff =
    config.provider === 'mock'
      ? 0
      : configuredPrices().find(
          (p) => p.provider === 'embedding' && p.model === config.model,
        )?.input;
  if (tariff === undefined)
    throw new ExecutionError('PERMANENT', 'AI_MODEL_NOT_CONFIGURED');
  const price = { input: BigInt(tariff), output: 0n };
  const estimated = input.reduce(
    (sum, text) => sum + Buffer.byteLength(text),
    0,
  );
  const { id, authorization } = await reserveUsage(
    ctx,
    {
      invocation,
      provider: `${config.provider}-embedding`,
      model: config.model,
      tokens: estimated,
      micros: costMicros(
        { input: estimated, total: estimated, output: 0 },
        price,
      ),
    },
    async (tx) => {
      if (
        document &&
        !(await tx.knowledgeDocument.findFirst({
          where: {
            ...document,
            runId: ctx.runId,
            workspaceId: ctx.workspaceId,
          },
          select: { id: true },
        }))
      )
        throw new ExecutionError('CANCELLED', 'DOCUMENT_INGESTION_SUPERSEDED');
      return config.provider === 'mock'
        ? undefined
        : resolveCredential(tx, ctx, config.credential, 'embedding');
    },
  );
  const start = performance.now();
  const latency = () => Math.round(performance.now() - start);
  let vectors: number[][];
  let reported;
  try {
    const remaining = ctx.deadline.getTime() - Date.now();
    if (remaining <= 0 || ctx.signal.aborted)
      throw new ProviderError('AI_ABORTED_BEFORE_DISPATCH', 'RETRYABLE', true);
    const signal = AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(Math.min(60000, remaining)),
    ]);
    if (config.provider === 'mock') {
      vectors = input.map(mockEmbedding);
      reported = { input: estimated, total: estimated, output: 0 };
    } else {
      const response = z
        .object({
          data: z
            .array(
              z.object({
                index: z.number().int().min(0).max(31),
                embedding: vectorSchema,
              }),
            )
            .length(input.length),
          usage: z
            .object({
              prompt_tokens: z.number().int().min(0).max(10000000),
              total_tokens: z.number().int().min(0).max(10000000),
            })
            .optional(),
        })
        .safeParse(
          await requestJson(
            'https://api.openai.com/v1/embeddings',
            { authorization: `Bearer ${authorization!.apiKey}` },
            {
              model: config.model,
              input,
              dimensions: dimension,
              encoding_format: 'float',
            },
            signal,
          ),
        );
      if (!response.success)
        throw new ExecutionError(
          'PERMANENT',
          'EMBEDDING_INVALID_PROVIDER_RESPONSE',
        );
      const ordered = response.data.data.sort((a, b) => a.index - b.index);
      if (ordered.some((v, index) => v.index !== index))
        throw new ExecutionError(
          'PERMANENT',
          'EMBEDDING_INVALID_PROVIDER_RESPONSE',
        );
      vectors = ordered.map((v) => v.embedding);
      const usage = response.data.usage;
      reported = usage && {
        input: usage.prompt_tokens,
        total: usage.total_tokens,
        output: 0,
      };
    }
  } catch (error) {
    await settleUsage(
      id,
      error instanceof ProviderError && error.rejected ? 'REJECTED' : 'UNKNOWN',
      latency(),
      price,
    );
    throw error;
  }
  await settleUsage(id, 'SUCCEEDED', latency(), price, reported);
  return vectors;
}
