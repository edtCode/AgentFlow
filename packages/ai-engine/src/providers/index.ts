import { z } from 'zod';
import { ExecutionError } from '../../../shared/src/errors.js';
import type { Json } from '../../../shared/src/schemas.js';
import type { TokenUsage } from '../usage.js';

export const providerSchema = z.enum(['mock', 'openai', 'gemini']);
export type Provider = z.output<typeof providerSchema>;
export const modelSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);

export const capabilities = [
  {
    id: 'mock',
    models: ['deterministic'],
    text: true,
    structured: true,
    temperature: true,
    tools: 'structured-decisions',
  },
  {
    id: 'openai',
    models: 'configure AI_MODEL_PRICES',
    text: true,
    structured: true,
    temperature: 'model-dependent',
    tools: 'structured-decisions',
  },
  {
    id: 'gemini',
    models: 'configure AI_MODEL_PRICES',
    text: true,
    structured: true,
    temperature: 'model-dependent',
    tools: 'structured-decisions',
  },
] as const;

type Generate = {
  model: string;
  instructions: string;
  data: string;
  maxOutputTokens: number;
  temperature?: number;
  schema?: Json;
  mockResponse?: string;
  signal: AbortSignal;
  apiKey?: string;
};
type Generation = { text: string; usage?: TokenUsage };
type LlmAdapter = (request: Generate) => Promise<Generation>;

const tokenCount = z.number().int().min(0).max(10_000_000);
const openaiResponse = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable(),
          refusal: z.string().nullable().optional(),
        }),
        finish_reason: z.string(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: tokenCount,
      completion_tokens: tokenCount,
      total_tokens: tokenCount,
    })
    .optional(),
});
const geminiResponse = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(
              z.object({
                text: z.string().optional(),
                thought: z.boolean().optional(),
              }),
            ),
          })
          .optional(),
        finishReason: z.string(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: tokenCount.optional(),
      candidatesTokenCount: tokenCount.optional(),
      totalTokenCount: tokenCount,
    })
    .optional(),
});

export class ProviderError extends ExecutionError {
  constructor(
    code: string,
    kind: 'PERMANENT' | 'RETRYABLE' | 'CANCELLED',
    readonly rejected = false,
    retryAfterMs?: number,
  ) {
    super(kind, code, retryAfterMs);
  }
}

export function httpProviderError(status: number, retryAfter: string | null) {
  if (status === 401 || status === 403)
    return new ProviderError('AI_INVALID_CREDENTIALS', 'PERMANENT', true);
  if (status === 429) {
    const ms =
      retryAfter && /^\d{1,8}$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : retryAfter
          ? Date.parse(retryAfter) - Date.now()
          : NaN;
    return new ProviderError(
      'AI_RATE_LIMITED',
      'RETRYABLE',
      true,
      Number.isFinite(ms) ? Math.min(86400000, Math.max(0, ms)) : undefined,
    );
  }
  if (status === 408 || status >= 500)
    return new ProviderError('AI_PROVIDER_UNAVAILABLE', 'RETRYABLE');
  return new ProviderError(
    'AI_PROVIDER_REJECTED_CONFIGURATION',
    'PERMANENT',
    status === 400 || status === 404 || status === 422,
  );
}

export async function requestJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    signal.throwIfAborted();
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
      redirect: 'error',
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw httpProviderError(res.status, res.headers.get('retry-after'));
    }
    const parts: Uint8Array[] = [];
    let bytes = 0;
    if (!res.body)
      throw new ProviderError('AI_INVALID_PROVIDER_RESPONSE', 'PERMANENT');
    const reader = res.body.getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 262144) {
          await reader.cancel();
          throw new ProviderError('AI_RESPONSE_TOO_LARGE', 'PERMANENT');
        }
        parts.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
    try {
      return JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch {
      throw new ProviderError('AI_INVALID_PROVIDER_RESPONSE', 'PERMANENT');
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal.aborted) {
      const reason: unknown = signal.reason;
      if (reason instanceof Error && reason.name === 'TimeoutError')
        throw new ProviderError('AI_TIMEOUT', 'RETRYABLE');
      throw new ProviderError('AI_CANCELLED', 'CANCELLED');
    }
    throw new ProviderError('AI_NETWORK_ERROR', 'RETRYABLE');
  }
}

const openai: LlmAdapter = async (r) => {
  const result = openaiResponse.safeParse(
    await requestJson(
      'https://api.openai.com/v1/chat/completions',
      { authorization: `Bearer ${r.apiKey}` },
      {
        model: r.model,
        max_completion_tokens: r.maxOutputTokens,
        temperature: r.temperature,
        messages: [
          { role: 'system', content: r.instructions },
          { role: 'user', content: r.data },
        ],
        ...(r.schema && {
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'agentflow_output',
              strict: true,
              schema: r.schema,
            },
          },
        }),
      },
      r.signal,
    ),
  );
  if (!result.success)
    throw new ProviderError('AI_INVALID_PROVIDER_RESPONSE', 'PERMANENT');
  const choice = result.data.choices[0]!;
  const usage = result.data.usage;
  return {
    text:
      choice.finish_reason === 'stop' && !choice.message.refusal
        ? (choice.message.content ?? '')
        : '',
    usage: usage && {
      input: usage.prompt_tokens,
      output: usage.completion_tokens,
      total: usage.total_tokens,
    },
  };
};
const gemini: LlmAdapter = async (r) => {
  const result = geminiResponse.safeParse(
    await requestJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${r.model}:generateContent`,
      { 'x-goog-api-key': r.apiKey! },
      {
        systemInstruction: { parts: [{ text: r.instructions }] },
        contents: [{ role: 'user', parts: [{ text: r.data }] }],
        generationConfig: {
          maxOutputTokens: r.maxOutputTokens,
          temperature: r.temperature,
          ...(r.schema && {
            responseMimeType: 'application/json',
            responseJsonSchema: r.schema,
          }),
        },
      },
      r.signal,
    ),
  );
  if (!result.success)
    throw new ProviderError('AI_INVALID_PROVIDER_RESPONSE', 'PERMANENT');
  const choice = result.data.candidates?.[0],
    usage = result.data.usageMetadata;
  return {
    text:
      choice?.finishReason === 'STOP'
        ? (choice.content?.parts
            .filter((p) => !p.thought)
            .map((p) => p.text ?? '')
            .join('') ?? '')
        : '',
    usage:
      usage?.promptTokenCount === undefined ||
      usage.candidatesTokenCount === undefined
        ? undefined
        : {
            input: usage.promptTokenCount,
            output: usage.candidatesTokenCount,
            total: usage.totalTokenCount,
          },
  };
};
const mock: LlmAdapter = async (r) => {
  if (r.signal.aborted)
    throw new ProviderError('AI_CANCELLED', 'CANCELLED', true);
  const text = r.mockResponse ?? r.data.slice(0, r.maxOutputTokens);
  const input = Buffer.byteLength(r.instructions) + Buffer.byteLength(r.data);
  const output = Math.min(r.maxOutputTokens, Buffer.byteLength(text));
  return {
    text: Buffer.byteLength(text) > r.maxOutputTokens ? '' : text,
    usage: { input, output, total: input + output },
  };
};
export const providers: Readonly<Record<Provider, LlmAdapter>> = {
  openai,
  gemini,
  mock,
};
