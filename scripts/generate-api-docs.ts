import { readFileSync, writeFileSync } from 'node:fs';
import { openapi } from '../apps/api/src/openapi.js';
import type { Json } from '../packages/shared/src/schemas.js';
import { format } from 'prettier';
const sample: Json = JSON.parse(
  readFileSync('examples/workflows/03-conditional.json', 'utf8'),
) as Json;
function body(path: string, method: string): Json | undefined {
  if (path.endsWith('/register') || path.endsWith('/login'))
    return { email: '{{email}}', password: '{{password}}' };
  if (path.endsWith('/refresh')) return { refreshToken: '{{refreshToken}}' };
  if (method === 'post' && path.endsWith('/workspaces'))
    return { name: 'Postman workspace' };
  if (method === 'patch' && /\/workspaces\/\{workspaceId\}$/.test(path))
    return { name: 'Updated workspace' };
  if (method === 'post' && path.endsWith('/members'))
    return { userId: '{{userId}}', role: 'MEMBER' };
  if (method === 'patch' && path.includes('/members/'))
    return { role: 'VIEWER' };
  if (
    (method === 'post' && path.endsWith('/workflows')) ||
    (method === 'put' && path.endsWith('/{workflowId}'))
  )
    return sample;
  if (path.endsWith('/execute'))
    return { input: { enabled: true, recordKey: 'postman-record' } };
  if (path.endsWith('/retry')) return { acknowledgeSideEffects: true };
  if (method === 'post' && path.endsWith('/triggers'))
    return { kind: 'webhook', config: {} };
  if (method === 'patch' && path.includes('/triggers/'))
    return { enabled: false };
  if (path.includes('/github/webhooks/'))
    return {
      action: 'opened',
      number: 42,
      repository: { full_name: 'agentflow-fixtures/invoices' },
      pull_request: { head: { sha: '0'.repeat(40) } },
    };
  if (path.includes('/webhooks/')) return { customerId: 42 };
  if (method === 'post' && path.endsWith('/credentials'))
    return {
      kind: 'openai',
      name: 'AI provider',
      workflowIds: ['{{workflowId}}'],
      secret: { apiKey: '{{providerToken}}' },
    };
  if (method === 'put' && path.endsWith('/{credentialId}'))
    return {
      version: 1,
      name: 'AI provider',
      workflowIds: ['{{workflowId}}'],
      secret: { apiKey: '{{providerToken}}' },
    };
  if (method === 'put' && path.endsWith('/ai-budget'))
    return {
      requestTokens: 32768,
      nodeTokens: 131072,
      workflowMicros: 0,
      dailyMicros: 0,
      concurrent: 4,
    };
  if (method === 'post' && path.endsWith('/knowledge-bases'))
    return {
      name: 'Shipping policies',
      ingestionVersionId: '{{ingestionVersionId}}',
      embedding: { provider: 'mock', model: 'hash-words-v1' },
    };
  if (method === 'patch' && path.endsWith('/{baseId}'))
    return { name: 'Updated policy name' };
  if (method === 'post' && path.endsWith('/documents'))
    return {
      filename: 'shipping.txt',
      mediaType: 'text/plain',
      contentBase64: 'RXhwcmVzcyBzaGlwcGluZyB0cmFja2luZw==',
      metadata: { topic: 'shipping' },
    };
  if (path.endsWith('/search')) return { query: 'Express tracking', topK: 3 };
  if (path.endsWith('/approve') || path.endsWith('/reject'))
    return { digest: '{{approvalDigest}}', reason: 'Reviewed exact action' };
}
const items = Object.entries(openapi.paths).flatMap(([path, methods]) =>
  Object.keys(methods).map((method) => {
    const payload = body(path, method),
      github = path.includes('/github/webhooks/'),
      webhook = path.includes('/webhooks/') && !github;
    const noauth =
      webhook ||
      github ||
      path.startsWith('/health') ||
      /\/auth\/(register|login|refresh)$/.test(path);
    return {
      name: `${method.toUpperCase()} ${path}`,
      request: {
        method: method.toUpperCase(),
        header: [
          { key: 'Content-Type', value: 'application/json' },
          ...(github
            ? [{ key: 'X-Hub-Signature-256', value: '{{githubSignature}}' }]
            : []),
          ...(path.endsWith('/events/stream')
            ? [{ key: 'Accept', value: 'text/event-stream' }]
            : []),
          ...(path.endsWith('/execute') || path.endsWith('/retry')
            ? [{ key: 'Idempotency-Key', value: '{{$guid}}' }]
            : []),
          ...(webhook
            ? [
                { key: 'X-AgentFlow-Timestamp', value: '{{webhookTimestamp}}' },
                { key: 'X-AgentFlow-Event', value: '{{webhookEvent}}' },
                { key: 'X-AgentFlow-Signature', value: '{{webhookSignature}}' },
              ]
            : []),
        ],
        auth: noauth
          ? { type: 'noauth' }
          : {
              type: 'bearer',
              bearer: [
                {
                  key: 'token',
                  value:
                    path === '/metrics'
                      ? '{{metricsToken}}'
                      : '{{accessToken}}',
                  type: 'string',
                },
              ],
            },
        url: {
          raw: `{{baseUrl}}${path.replace(/\{(\w+)\}/g, '{{$1}}')}`,
          host: ['{{baseUrl}}'],
          path: path
            .split('/')
            .filter(Boolean)
            .map((v) => v.replace(/\{(\w+)\}/g, '{{$1}}')),
        },
        ...(payload === undefined
          ? {}
          : {
              body: {
                mode: 'raw',
                raw: JSON.stringify(payload, null, 2),
                options: { raw: { language: 'json' } },
              },
            }),
        description: webhook
          ? 'Set webhookId and provision webhookKey with the administrator CLI. This request is signed over exact substituted raw bytes.'
          : 'See OpenAPI for schema and permissions. Configure collection variables before sending.',
      },
      event: [
        ...(github
          ? [
              {
                listen: 'prerequest',
                script: {
                  type: 'text/javascript',
                  exec: [
                    'const crypto = require("crypto-js");',
                    'const raw = pm.variables.replaceIn(pm.request.body.raw);',
                    'const signature = crypto.HmacSHA256(raw, pm.variables.get("githubWebhookSecret")).toString();',
                    'pm.variables.set("githubSignature", "sha256=" + signature);',
                  ],
                },
              },
            ]
          : []),
        {
          listen: 'test',
          script: {
            type: 'text/javascript',
            exec: [
              'if ((pm.response.headers.get("Content-Type") || "").includes("application/json")) {',
              '  const body = pm.response.json();',
              '  if (body.accessToken) pm.collectionVariables.set("accessToken", body.accessToken);',
              '  if (body.refreshToken) pm.collectionVariables.set("refreshToken", body.refreshToken);',
              '}',
            ],
          },
        },
        ...(webhook
          ? [
              {
                listen: 'prerequest',
                script: {
                  type: 'text/javascript',
                  exec: [
                    'const crypto = require("crypto-js");',
                    'const timestamp = String(Math.floor(Date.now() / 1000));',
                    'const eventId = pm.variables.replaceIn("{{$guid}}");',
                    'const raw = pm.variables.replaceIn(pm.request.body.raw);',
                    'const signature = crypto.HmacSHA256(timestamp + "." + eventId + "." + raw, pm.collectionVariables.get("webhookKey")).toString();',
                    'pm.variables.set("webhookTimestamp", timestamp);',
                    'pm.variables.set("webhookEvent", eventId);',
                    'pm.variables.set("webhookSignature", signature);',
                  ],
                },
              },
            ]
          : []),
      ],
    };
  }),
);
const collection = {
  info: {
    name: 'AgentFlow Backend',
    schema:
      'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  variable: [
    { key: 'baseUrl', value: 'http://localhost:3000' },
    ...[
      'accessToken',
      'refreshToken',
      'email',
      'password',
      'workspaceId',
      'workflowId',
      'version',
      'runId',
      'nodeId',
      'triggerId',
      'webhookId',
      'webhookKey',
      'userId',
      'type',
      'baseId',
      'documentId',
      'ingestionVersionId',
      'credentialId',
      'providerToken',
      'agentId',
      'approvalId',
      'approvalDigest',
      'githubWebhookSecret',
      'metricsToken',
    ].map((key) => ({ key, value: '' })),
  ],
  item: items,
};
async function main() {
  const documents: [string, unknown][] = [
    ['docs/openapi.json', openapi],
    ['docs/agentflow.postman_collection.json', collection],
  ];
  for (const [path, document] of documents)
    writeFileSync(
      path,
      await format(JSON.stringify(document), { parser: 'json' }),
    );
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
