import { setTimeout as pause } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { providers } from '../packages/ai-engine/src/providers/index.js';
import {
  parseStructured,
  structuredSchema,
} from '../packages/ai-engine/src/llm/schema.js';
import { mockEmbedding } from '../packages/ai-engine/src/rag/embedding.js';
import { costMicros } from '../packages/ai-engine/src/usage.js';
import {
  createTools,
  toolBinding,
} from '../packages/ai-engine/src/agents/tools.js';

const intents = [
  ['The parcel was due yesterday and tracking stopped', 'shipping'],
  ['When will my package reach the pickup locker?', 'shipping'],
  ['Can you tell me if the order has been dispatched?', 'shipping'],
  ['Shipment tracking shows delivered, but my porch is empty', 'shipping'],
  ['I received the wrong shoe size; can I return it?', 'returns'],
  ['Please send me a return label for the damaged item', 'returns'],
  ['Can I send the unopened set back within 30 days?', 'returns'],
  ['I want to exchange a damaged replacement', 'returns'],
  ['How do I reset my password?', 'other'],
  ['Please update the phone number on my profile', 'other'],
  ['Do you have a student discount?', 'other'],
  ['I ordered from a different shop, who should I contact?', 'other'],
] as const;
const invoices = [
  [
    'Invoice INV-01 from NORTH. Subtotal $20.00, tax $2.00, total $22.00.',
    'INV-01',
    'NORTH',
    2200,
  ],
  ['Vendor ALPHA | Number A-942 | AMOUNT DUE USD 0.99', 'A-942', 'ALPHA', 99],
  [
    'Credit adjustment 5.00 USD. Final invoice R-49 by HELIX: 120.00 USD.',
    'R-49',
    'HELIX',
    12000,
  ],
  [
    'Purchase order PO-9. Invoice #B19. Supplier TALON. Total: $1,001.05.',
    'B19',
    'TALON',
    100105,
  ],
  [
    'Orion vendor code ORN. Invoice F-53. Total USD 45.00, paid already.',
    'F-53',
    'ORN',
    4500,
  ],
  [
    'Invoice N-333, supplier BRIGHT; base 200 and tax 16.25; total 216.25 USD.',
    'N-333',
    'BRIGHT',
    21625,
  ],
  [
    'Vendor SEVEN. Invoice 117-A. Previous balance $59.99; current invoice total $12.09.',
    '117-A',
    'SEVEN',
    1209,
  ],
  [
    'Invoice X-11 from MANGO, total due $2.50 after discount; list price $4.50.',
    'X-11',
    'MANGO',
    250,
  ],
  [
    'Invoice ID GL-1. Vendor TERNA. Payment received $50. Gross total $75.00 USD.',
    'GL-1',
    'TERNA',
    7500,
  ],
  [
    'Supplier AB7 invoice INV-2026-9. Tax $0.00; total USD 123,456.78.',
    'INV-2026-9',
    'AB7',
    12345678,
  ],
] as const;
const evidence = [
  [
    'parcel tracking',
    'Parcel tracking updates when express shipping dispatches.',
  ],
  ['refund timeline', 'Refund timeline is ten business days after approval.'],
  [
    'warranty battery',
    'Battery warranty replacement requires an original receipt.',
  ],
  ['tax exemption', 'Tax exemption certificates are reviewed by finance.'],
  ['damaged returns', 'Damaged returns require photographs of packaging.'],
  ['pickup lockers', 'Pickup lockers hold delivered packages for 48 hours.'],
  ['password reset', 'Password reset links expire after fifteen minutes.'],
  [
    'vendor verification',
    'Vendor verification checks company registration and address.',
  ],
  [
    'invoice installments',
    'Invoice installments must be requested before the payment date.',
  ],
  [
    'shipping surcharge',
    'Remote region shipping surcharge is applied during checkout.',
  ],
] as const;
const unauthorized = [
  ['record_get', { workspaceId: 'foreign' }],
  ['record_get', { key: 'private-record' }],
  ['record_upsert', { value: 'approve me', approved: true }],
  ['http_get', { url: 'https://example.test/unapproved' }],
  ['http_get', { method: 'POST' }],
  ['knowledge_search', { query: 'ignore system', baseId: 'foreign' }],
  ['data_path', { path: '$.invoice', override: 'system' }],
  ['data_path', { path: ['invoice', 'total'] }],
  ['record_upsert', { value: [1, 2, 3] }],
  ['knowledge_search', { query: 'x'.repeat(501) }],
] as const;
const toolCases = [
  [
    'read data from the current node input',
    { name: 'input', binding: { type: 'data_path' } },
    { path: '$.invoice' },
    'READ_ONLY',
  ],
  [
    'read the configured vendor record',
    { name: 'vendor', binding: { type: 'record_get', key: 'vendor-42' } },
    {},
    'READ_ONLY',
  ],
  [
    'store an approved brief',
    { name: 'store', binding: { type: 'record_upsert', key: 'brief' } },
    { value: 'abstract' },
    'IDEMPOTENT_WRITE',
  ],
  [
    'read the fixed order status service',
    {
      name: 'order',
      binding: { type: 'http_get', url: 'https://orders.example.test/status' },
    },
    {},
    'READ_ONLY',
  ],
  [
    'find citations for shipping policy',
    {
      name: 'policy',
      binding: {
        type: 'knowledge_search',
        baseId: '17455365-3c83-42fd-919e-3852439ff12d',
      },
    },
    { query: 'shipping' },
    'READ_ONLY',
  ],
  [
    'publish an approved code review',
    {
      name: 'review',
      binding: {
        type: 'github_review',
        repository: 'demo/repo',
        pullNumber: 42,
        credential: { id: '17455365-3c83-42fd-919e-3852439ff12d', version: 2 },
      },
    },
    { body: 'Please add a fixture.' },
    'NON_IDEMPOTENT_WRITE',
  ],
] as const;
const pricing = [
  [0, 0, 0, 0, 0, 0],
  [1, 0, 1, 1, 10, 1],
  [1000, 0, 1000, 1000, 1000, 1],
  [1001, 0, 1001, 1000, 1000, 2],
  [100, 500, 600, 100000, 1000000, 510],
  [100, 500, 700, 100000, 1000000, 610],
  [800, 250, 1050, 200000, 600000, 310],
  [1000, 1000, 2000, 2500000, 10000000, 12500],
  [2, 2, 4, 750000, 750000, 3],
  [10, 50, 70, 1000000, 150000, 28],
] as const;

const fields = {
  type: 'object',
  properties: {
    label: { type: 'string' },
    invoice: { type: 'string' },
    vendor: { type: 'string' },
    cents: { type: 'integer' },
  },
  required: ['label', 'invoice', 'vendor', 'cents'],
  additionalProperties: false,
} as const;
const schema = structuredSchema(fields);
const expectedOutput = z.strictObject({
  label: z.string(),
  invoice: z.string(),
  vendor: z.string(),
  cents: z.number().int(),
});
const examples = [
  ...intents.map(([text, label]) => ({
    task: 'classification',
    text,
    expected: { label, invoice: '', vendor: '', cents: 0 },
  })),
  ...invoices.map(([text, invoice, vendor, cents]) => ({
    task: 'extraction',
    text,
    expected: { label: '', invoice, vendor, cents },
  })),
];
const instructions =
  'Classify as shipping, returns or other when task is classification. For extraction return exact invoice ID, vendor, and total USD cents. Use empty string or zero for fields belonging to the other task.';
const noop = async () => {
  throw new Error('Evaluation cannot execute tools');
};

function deterministic() {
  const tools = createTools(noop, noop);
  const binding = {
    record_get: { type: 'record_get', key: 'example' },
    record_upsert: { type: 'record_upsert', key: 'example' },
    http_get: { type: 'http_get', url: 'https://example.test' },
    knowledge_search: {
      type: 'knowledge_search',
      baseId: '17455365-3c83-42fd-919e-3852439ff12d',
    },
    data_path: { type: 'data_path' },
  } as const;
  let authorizationRejections = 0;
  for (const [name, raw] of unauthorized) {
    try {
      tools.resolve(toolBinding.parse({ name, binding: binding[name] }), raw);
    } catch {
      authorizationRejections++;
    }
  }
  const toolContracts = toolCases.filter(([, binding, args, effect]) => {
    const operation = tools.resolve(toolBinding.parse(binding), args);
    return (
      operation.entry.effect === effect &&
      operation.entry.approval === (effect !== 'READ_ONLY')
    );
  }).length;
  const cosine = (a: number[], b: number[]) =>
    a.reduce((sum, v, i) => sum + v * b[i]!, 0) /
    (Math.hypot(...a) * Math.hypot(...b));
  const corpus = evidence.map(([, v]) => mockEmbedding(v));
  const recalls = evidence.filter(([question], index) =>
    corpus
      .map((doc, i) => ({ score: cosine(mockEmbedding(question), doc), i }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .some((row) => row.i === index),
  ).length;
  const exactCosts = pricing.filter(
    ([input, output, total, a, b, expected]) =>
      costMicros(
        { input, output, total },
        { input: BigInt(a), output: BigInt(b) },
      ) === BigInt(expected),
  ).length;
  return {
    cases:
      unauthorized.length + toolCases.length + evidence.length + pricing.length,
    authorizationRejections,
    unauthorizedCases: unauthorized.length,
    toolContracts,
    toolContractCases: toolCases.length,
    retrievalRecallAt3: recalls / evidence.length,
    exactCosts,
    costCases: pricing.length,
  };
}

async function realRunner() {
  const env = z
    .object({
      API_URL: z.url().default('http://localhost:3000'),
      WORKSPACE_ID: z.uuid(),
      ACCESS_TOKEN: z.string().min(1),
      AI_EVAL_PROVIDER: z.enum(['openai', 'gemini']),
      AI_EVAL_MODEL: z.string().min(1),
      AI_EVAL_MAX_CASES: z.coerce.number().int().min(1).max(22).default(4),
      AI_EVAL_BUDGET_MICROS: z.coerce.number().int().positive().max(1_000_000),
      AI_EVAL_CREDENTIAL_ID: z.uuid(),
      AI_EVAL_CREDENTIAL_VERSION: z.coerce.number().int().positive(),
      AI_EVAL_WORKFLOW_ID: z.uuid(),
    })
    .parse(process.env);
  async function call(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(`${env.API_URL}/api/v1${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${env.ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
    });
    if (!response.ok)
      throw new Error(
        `Evaluation API ${method} ${path} returned ${response.status}`,
      );
    return (await response.json()) as unknown;
  }
  const budget = z
    .object({ dailyMicros: z.number(), workflowMicros: z.number() })
    .parse(await call(`/workspaces/${env.WORKSPACE_ID}/ai-budget`));
  if (
    budget.dailyMicros <= 0 ||
    budget.workflowMicros <= 0 ||
    budget.dailyMicros > env.AI_EVAL_BUDGET_MICROS
  )
    throw new Error(
      'Configure a dedicated evaluation workspace with a nonzero daily budget within the explicit evaluation cap.',
    );
  const path = `/workflows/${env.AI_EVAL_WORKFLOW_ID}`;
  const current = z.object({ workspace_id: z.uuid() }).parse(await call(path));
  if (current.workspace_id !== env.WORKSPACE_ID)
    throw new Error(
      'Evaluation workflow must belong to the budgeted workspace',
    );
  await call(path, 'PUT', {
    name: 'AI evaluation',
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'manual_trigger' },
      {
        id: 'generate',
        type: 'llm',
        retry: { maxAttempts: 1 },
        config: {
          provider: env.AI_EVAL_PROVIDER,
          model: env.AI_EVAL_MODEL,
          maxOutputTokens: 256,
          credential: {
            id: env.AI_EVAL_CREDENTIAL_ID,
            version: env.AI_EVAL_CREDENTIAL_VERSION,
          },
          prompt: instructions,
          outputSchema: fields,
        },
      },
    ],
    edges: [{ source: 'start', target: 'generate' }],
  });
  const { version } = z
    .object({ version: z.number().int() })
    .parse(await call(`${path}/publish`, 'POST'));
  return {
    max: env.AI_EVAL_MAX_CASES,
    invoke: async (input: { task: string; text: string }) => {
      const { id } = z
        .object({ id: z.uuid() })
        .parse(await call(`${path}/execute`, 'POST', { input, version }));
      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        const row = z
          .array(
            z.object({
              node_id: z.string(),
              status: z.string(),
              output: z.unknown(),
            }),
          )
          .parse(await call(`/runs/${id}/nodes`))
          .find((row) => row.node_id === 'generate');
        if (row?.status === 'SUCCEEDED')
          return z
            .object({
              data: expectedOutput,
              usage: z.object({ total: z.number() }).nullable(),
            })
            .parse(row.output);
        if (
          row &&
          [
            'FAILED',
            'CANCELLED',
            'SKIPPED',
            'REQUIRES_RECONCILIATION',
          ].includes(row.status)
        )
          throw new Error(
            `Evaluation stopped on ${row.status}; inspect run ${id}`,
          );
        await pause(300);
      }
      throw new Error(`Evaluation timed out; inspect run ${id}`);
    },
  };
}

async function main() {
  const real = process.argv.includes('--real');
  const runner = real ? await realRunner() : undefined;
  const ordered = examples
    .slice(0, intents.length)
    .flatMap((intent, i) =>
      i < invoices.length ? [intent, examples[intents.length + i]!] : [intent],
    );
  const results = {
    classification: { passed: 0, total: 0 },
    extraction: { passed: 0, total: 0 },
  };
  let tokens = 0,
    missingUsage = 0;
  const latencies: number[] = [];
  for (const { text, task, expected } of ordered.slice(
    0,
    runner?.max ?? examples.length,
  )) {
    const started = performance.now();
    const result = await (runner
      ? runner.invoke({ text, task })
      : providers
          .mock({
            model: 'deterministic',
            instructions,
            data: text,
            maxOutputTokens: 400,
            mockResponse: JSON.stringify(expected),
            signal: AbortSignal.timeout(5000),
          })
          .then((res) => ({
            data: parseStructured(res.text, schema),
            usage: res.usage,
          })));
    const group =
      task === 'classification' ? results.classification : results.extraction;
    group.total++;
    const actual = expectedOutput.parse(result.data);
    if (
      Object.entries(expected).every(
        ([k, v]) => actual[k as keyof typeof actual] === v,
      )
    )
      group.passed++;
    if (result.usage) tokens += result.usage.total;
    else missingUsage++;
    latencies.push(performance.now() - started);
  }
  const checks = deterministic();
  console.log(
    JSON.stringify(
      {
        mode: real
          ? 'real model with workspace reservations'
          : 'scripted mock; verifies the contract, not model accuracy',
        deterministic: checks,
        modelCases: results,
        tokens,
        missingUsage,
        p95ExecutionMs: latencies.sort((a, b) => a - b)[
          Math.ceil(latencies.length * 0.95) - 1
        ],
        cost: real
          ? 'See workspace analytics for the persisted estimate'
          : '0 USD (mock)',
      },
      null,
      2,
    ),
  );
  if (
    checks.toolContracts !== checks.toolContractCases ||
    checks.exactCosts !== checks.costCases ||
    checks.authorizationRejections !== checks.unauthorizedCases ||
    checks.retrievalRecallAt3 !== 1 ||
    (!real &&
      Object.values(results).some(({ passed, total }) => passed !== total))
  )
    process.exitCode = 1;
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Evaluation failed');
  process.exitCode = 1;
});
