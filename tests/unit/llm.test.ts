import { afterEach, expect, it, vi } from 'vitest';
import {
  providers,
  httpProviderError,
} from '../../packages/ai-engine/src/providers/index.js';
import {
  parseStructured,
  structuredSchema,
} from '../../packages/ai-engine/src/llm/schema.js';

afterEach(() => vi.unstubAllGlobals());
const schema = structuredSchema({
  type: 'object',
  properties: { intent: { type: 'string', enum: ['shipping', 'other'] } },
  required: ['intent'],
  additionalProperties: false,
});
it('rejects malformed, extra, invalid-enum and unsafe result fields', () => {
  expect(parseStructured('{"intent":"shipping"}', schema)).toEqual({
    intent: 'shipping',
  });
  for (const text of [
    'not JSON',
    '{"intent":"unknown"}',
    '{"intent":"shipping","extra":true}',
    '{"__proto__":{}}',
  ])
    expect(() => parseStructured(text, schema)).toThrow(
      'AI_MALFORMED_STRUCTURED_OUTPUT',
    );
  expect(() =>
    structuredSchema({ $ref: 'https://example.test/unsafe' }),
  ).toThrow('AI_UNSUPPORTED_OUTPUT_SCHEMA');
});
it('normalizes errors and bounds retry guidance', () => {
  expect(httpProviderError(429, '4')).toMatchObject({
    kind: 'RETRYABLE',
    rejected: true,
    retryAfterMs: 4000,
  });
  expect(httpProviderError(503, null)).toMatchObject({
    kind: 'RETRYABLE',
    rejected: false,
  });
  expect(httpProviderError(401, null)).toMatchObject({
    kind: 'PERMANENT',
    rejected: true,
  });
});
it('normalizes OpenAI usage and does not forward it into messages', async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        choices: [
          { message: { content: '{"intent":"other"}' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 42, completion_tokens: 8, total_tokens: 50 },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  const result = await providers.openai({
    model: 'contract-test',
    instructions: 'Classify',
    data: 'question',
    maxOutputTokens: 100,
    schema,
    signal: new AbortController().signal,
  });
  expect(result.usage).toEqual({ input: 42, output: 8, total: 50 });
  expect(parseStructured(result.text, schema)).toEqual({ intent: 'other' });
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
});
