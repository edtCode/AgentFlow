import type { Json } from '../../../packages/shared/src/schemas.js';
import { createApplicationRegistry } from '../../../packages/integrations/src/index.js';
import { z } from 'zod';
import { credentialCreate, credentialUpdate } from './credentials.js';
import { approvalDecision } from './agents.js';
import {
  baseCreate,
  baseUpdate,
  documentUpload,
  knowledgeSearch,
} from './knowledge.js';
import { budgetSchema } from '../../../packages/ai-engine/src/usage.js';
const object = { type: 'object', additionalProperties: true };
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
function responseSchema(path: string, method: string): Json {
  const array = (name: string): Json => ({ type: 'array', items: ref(name) });
  if (path.startsWith('/health'))
    return { type: 'object', properties: { status: { type: 'string' } } };
  if (path === '/auth/register') return ref('Registration');
  if (path === '/auth/login' || path === '/auth/refresh') return ref('Tokens');
  if (path === '/auth/me') return ref('User');
  if (path.endsWith('/events')) return ref('EventPage');
  if (path.endsWith('/attempts')) return array('Attempt');
  if (path.endsWith('/nodes')) return array('NodeRun');
  if (path.endsWith('/ai/providers')) return array('Provider');
  if (path.endsWith('/tools')) return array('Tool');
  if (path.includes('/agents/')) return ref('AgentSummary');
  if (path.endsWith('/approvals')) return array('Approval');
  if (path.includes('/approvals/')) return ref('Approval');
  if (path.endsWith('/credentials') && method === 'get')
    return array('CredentialMetadata');
  if (path.includes('/credentials')) return ref('CredentialMetadata');
  if (path.endsWith('/ai-budget')) return ref('BudgetStatus');
  if (path.endsWith('/analytics')) return ref('Analytics');
  if (path.endsWith('/search') && path.includes('/knowledge-bases/'))
    return array('KnowledgeSource');
  if (path.endsWith('/documents') && method === 'post')
    return ref('DocumentAccepted');
  if (path.endsWith('/documents') && method === 'get')
    return array('KnowledgeDocument');
  if (path.includes('/documents/')) return ref('KnowledgeDocument');
  if (path.endsWith('/knowledge-bases') && method === 'get')
    return array('KnowledgeBase');
  if (path.includes('/knowledge-bases')) return ref('KnowledgeBase');
  if (path === '/node-types') return array('NodeType');
  if (path.startsWith('/node-types/')) return ref('NodeType');
  if (
    method === 'post' &&
    (path.endsWith('/execute') ||
      path.endsWith('/retry') ||
      path.includes('/webhooks/'))
  )
    return ref('Initiation');
  if (method === 'get' && path.endsWith('/runs')) return array('Run');
  if (method === 'get' && path.startsWith('/runs/')) return ref('Run');
  if (method === 'get' && path.endsWith('/members')) return array('Membership');
  if (method === 'get' && path.endsWith('/versions')) return array('Version');
  if (path.includes('/versions/') || path.endsWith('/publish'))
    return ref('Version');
  if (method === 'get' && path.endsWith('/triggers'))
    return array('TriggerEntity');
  if (method === 'post' && path.endsWith('/triggers'))
    return ref('TriggerEntity');
  if (method === 'get' && path.endsWith('/workflows'))
    return array('WorkflowEntity');
  if (
    (method === 'get' && /^\/workflows\/\{workflowId\}$/.test(path)) ||
    (method === 'post' && path.endsWith('/workflows'))
  )
    return ref('WorkflowEntity');
  if (method === 'get' && path === '/workspaces')
    return array('WorkspaceEntity');
  if (path === '/workspaces' || /^\/workspaces\/\{workspaceId\}$/.test(path))
    return ref('WorkspaceEntity');
  return {
    type: 'object',
    description: 'Operation acknowledgement',
    properties: {
      valid: { type: 'boolean' },
      updated: { type: 'boolean' },
      added: { type: 'boolean' },
      requested: { type: 'boolean' },
    },
  };
}
const definitions: [string, string, string?][] = [
  ['post', '/auth/register', 'Credentials'],
  ['post', '/auth/login', 'Credentials'],
  ['post', '/auth/refresh', 'Refresh'],
  ['post', '/auth/logout'],
  ['get', '/auth/me'],
  ['post', '/workspaces', 'Workspace'],
  ['get', '/workspaces'],
  ['get', '/workspaces/{workspaceId}'],
  ['patch', '/workspaces/{workspaceId}', 'WorkspaceUpdate'],
  ['post', '/workspaces/{workspaceId}/members', 'Member'],
  ['get', '/workspaces/{workspaceId}/members'],
  ['patch', '/workspaces/{workspaceId}/members/{userId}', 'Role'],
  ['delete', '/workspaces/{workspaceId}/members/{userId}'],
  ['post', '/workspaces/{workspaceId}/workflows', 'Workflow'],
  ['get', '/workspaces/{workspaceId}/workflows'],
  ['get', '/workflows/{workflowId}'],
  ['put', '/workflows/{workflowId}', 'Workflow'],
  ['delete', '/workflows/{workflowId}'],
  ['post', '/workflows/{workflowId}/validate'],
  ['post', '/workflows/{workflowId}/publish'],
  ['get', '/workflows/{workflowId}/versions'],
  ['get', '/workflows/{workflowId}/versions/{version}'],
  ['post', '/workflows/{workflowId}/execute', 'Execute'],
  ['get', '/workspaces/{workspaceId}/runs'],
  ['get', '/workflows/{workflowId}/runs'],
  ['get', '/runs/{runId}'],
  ['get', '/runs/{runId}/nodes'],
  ['get', '/runs/{runId}/events'],
  ['get', '/runs/{runId}/nodes/{nodeId}/attempts'],
  ['post', '/runs/{runId}/cancel'],
  ['post', '/runs/{runId}/retry', 'Retry'],
  ['post', '/workflows/{workflowId}/triggers', 'Trigger'],
  ['get', '/workflows/{workflowId}/triggers'],
  ['patch', '/triggers/{triggerId}', 'TriggerUpdate'],
  ['delete', '/triggers/{triggerId}'],
  ['post', '/webhooks/{webhookId}', 'Json'],
  ['get', '/node-types'],
  ['get', '/node-types/{type}'],
  ['get', '/health/live'],
  ['get', '/health/ready'],
  ['get', '/metrics'],
  ['get', '/ai/providers'],
  ['get', '/workspaces/{workspaceId}/credentials'],
  ['post', '/workspaces/{workspaceId}/credentials', 'CredentialCreate'],
  ['get', '/workspaces/{workspaceId}/credentials/{credentialId}'],
  [
    'put',
    '/workspaces/{workspaceId}/credentials/{credentialId}',
    'CredentialUpdate',
  ],
  ['post', '/workspaces/{workspaceId}/credentials/{credentialId}/revoke'],
  ['delete', '/workspaces/{workspaceId}/credentials/{credentialId}'],
  ['get', '/workspaces/{workspaceId}/ai-budget'],
  ['put', '/workspaces/{workspaceId}/ai-budget', 'Budget'],
  ['get', '/workspaces/{workspaceId}/knowledge-bases'],
  ['post', '/workspaces/{workspaceId}/knowledge-bases', 'KnowledgeBaseCreate'],
  ['get', '/workspaces/{workspaceId}/knowledge-bases/{baseId}'],
  [
    'patch',
    '/workspaces/{workspaceId}/knowledge-bases/{baseId}',
    'KnowledgeBaseUpdate',
  ],
  ['delete', '/workspaces/{workspaceId}/knowledge-bases/{baseId}'],
  [
    'post',
    '/workspaces/{workspaceId}/knowledge-bases/{baseId}/search',
    'KnowledgeSearch',
  ],
  ['get', '/workspaces/{workspaceId}/knowledge-bases/{baseId}/documents'],
  [
    'post',
    '/workspaces/{workspaceId}/knowledge-bases/{baseId}/documents',
    'DocumentUpload',
  ],
  [
    'get',
    '/workspaces/{workspaceId}/knowledge-bases/{baseId}/documents/{documentId}',
  ],
  [
    'delete',
    '/workspaces/{workspaceId}/knowledge-bases/{baseId}/documents/{documentId}',
  ],
  [
    'post',
    '/workspaces/{workspaceId}/knowledge-bases/{baseId}/documents/{documentId}/retry',
  ],
  ['get', '/workspaces/{workspaceId}/tools'],
  ['get', '/workspaces/{workspaceId}/agents/{agentId}'],
  ['get', '/workspaces/{workspaceId}/approvals'],
  ['get', '/workspaces/{workspaceId}/approvals/{approvalId}'],
  [
    'post',
    '/workspaces/{workspaceId}/approvals/{approvalId}/approve',
    'ApprovalDecision',
  ],
  [
    'post',
    '/workspaces/{workspaceId}/approvals/{approvalId}/reject',
    'ApprovalDecision',
  ],
  ['get', '/runs/{runId}/events/stream'],
  ['get', '/workspaces/{workspaceId}/analytics'],
  ['post', '/github/webhooks/{webhookId}', 'GitHubWebhook'],
];
const paths: Record<string, Record<string, Json>> = {};
for (const [method, path, body] of definitions) {
  const health = path.startsWith('/health');
  const metrics = path === '/metrics';
  const stream = path.endsWith('/events/stream');
  const github = path.startsWith('/github/webhooks');
  const publicRoute =
    health ||
    ['/auth/register', '/auth/login', '/auth/refresh'].includes(path) ||
    path.startsWith('/webhooks') ||
    github;
  const parameters: Json[] = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1]!,
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  if (method === 'get' && !stream && !metrics)
    parameters.push(
      {
        name: 'limit',
        in: 'query',
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      },
      {
        name: 'offset',
        in: 'query',
        schema: { type: 'integer', minimum: 0, default: 0 },
      },
      {
        name: 'order',
        in: 'query',
        schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
      },
    );
  if (path.endsWith('/events') || stream)
    parameters.push({
      name: 'after',
      in: 'query',
      schema: { type: 'string', pattern: '^[0-9]+$' },
    });
  if (stream || github)
    parameters.push({
      name: stream ? 'Last-Event-ID' : 'X-Hub-Signature-256',
      in: 'header',
      required: github,
      schema: { type: 'string' },
    });
  if (path.endsWith('/analytics'))
    for (const name of ['from', 'to', 'workflowId'])
      parameters.push({
        name,
        in: 'query',
        schema: {
          type: 'string',
          format: name === 'workflowId' ? 'uuid' : 'date-time',
        },
      });
  if (path.endsWith('/approvals'))
    for (const name of ['status', 'runId'])
      parameters.push({ name, in: 'query', schema: { type: 'string' } });
  if (path.endsWith('/runs'))
    parameters.push({
      name: 'status',
      in: 'query',
      schema: { type: 'string' },
    });
  if (path.endsWith('/execute') || path.endsWith('/retry'))
    parameters.push({
      name: 'Idempotency-Key',
      in: 'header',
      schema: { type: 'string', maxLength: 200 },
    });
  if (path.startsWith('/webhooks'))
    for (const name of [
      'X-AgentFlow-Timestamp',
      'X-AgentFlow-Event',
      'X-AgentFlow-Signature',
    ])
      parameters.push({
        name,
        in: 'header',
        required: true,
        schema: { type: 'string' },
      });
  const success =
    method === 'delete' || path === '/auth/logout'
      ? '204'
      : ['/execute', '/cancel', '/retry'].some((s) => path.endsWith(s)) ||
          path.includes('/webhooks') ||
          (method === 'post' && path.endsWith('/documents'))
        ? '202'
        : method === 'post' &&
            [
              '/workspaces',
              '/auth/register',
              '/members',
              '/workflows',
              '/publish',
              '/triggers',
              '/credentials',
              '/knowledge-bases',
            ].some((s) => path.endsWith(s))
          ? '201'
          : '200';
  const full = health || metrics ? path : `/api/v1${path}`;
  paths[full] ??= {};
  paths[full][method] = {
    operationId: `${method}_${path.replace(/\W+/g, '_')}`,
    summary: `${method.toUpperCase()} ${path}`,
    tags: [path.split('/')[1]!],
    security: publicRoute
      ? []
      : metrics
        ? [{ metricsToken: [] }]
        : [{ bearerAuth: [] }],
    parameters,
    ...(body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref(body) } },
          },
        }
      : {}),
    responses: {
      [success]: {
        description: success === '202' ? 'Durably accepted' : 'Success',
        ...(success === '204'
          ? {}
          : {
              content: {
                [stream
                  ? 'text/event-stream'
                  : metrics
                    ? 'text/plain'
                    : 'application/json']: {
                  schema:
                    stream || metrics
                      ? { type: 'string' }
                      : responseSchema(path, method),
                },
              },
            }),
      },
      '400': {
        description: 'Invalid input',
        content: { 'application/json': { schema: ref('Error') } },
      },
      '401': { description: 'Authentication failed' },
      '403': { description: 'Role not permitted' },
      '404': { description: 'Resource absent or inaccessible' },
      '409': { description: 'State or idempotency conflict' },
      '429': { description: 'Rate or resource limit' },
      ...(github && {
        '204': { description: 'Ignored signed event type or action' },
      }),
    },
  };
}
const properties = (
  p: Record<string, Json>,
  required: string[] = [],
): Json => ({
  type: 'object',
  properties: p,
  required,
  additionalProperties: false,
});
const id: Json = { type: 'string', format: 'uuid' };
const timestamp: Json = { type: 'string', format: 'date-time' };
const nullableTimestamp: Json = { ...timestamp, nullable: true };
const entity = (p: Record<string, Json>): Json => ({
  type: 'object',
  properties: p,
  additionalProperties: true,
});
const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io: 'input' }) as Json;
const text = { type: 'string' };
const integer = { type: 'integer' };
export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'AgentFlow Backend',
    version: '0.1.0',
    description:
      'Persisted DAG execution API. See docs/api-reference.md for data flow and webhook signing.',
  },
  paths,
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      metricsToken: {
        type: 'http',
        scheme: 'bearer',
        description: 'Operator METRICS_TOKEN',
      },
    },
    schemas: {
      CredentialCreate: schema(credentialCreate),
      CredentialUpdate: schema(credentialUpdate),
      CredentialMetadata: entity({
        id,
        workspaceId: id,
        name: text,
        kind: text,
        workflowIds: { type: 'array', items: id },
        version: integer,
        keyVersion: text,
        revokedAt: nullableTimestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
      Budget: schema(budgetSchema),
      BudgetStatus: {
        allOf: [
          ref('Budget'),
          entity({ workspaceId: id, todayCommittedOrReservedMicros: text }),
        ],
      },
      KnowledgeBaseCreate: schema(baseCreate),
      KnowledgeBaseUpdate: schema(baseUpdate),
      KnowledgeBase: entity({
        id,
        workspaceId: id,
        versionId: id,
        workflowId: id,
        name: text,
        provider: text,
        model: text,
        dimension: integer,
        chunkSize: integer,
        overlap: integer,
        createdAt: timestamp,
      }),
      KnowledgeSearch: schema(knowledgeSearch),
      DocumentUpload: schema(documentUpload),
      KnowledgeDocument: entity({
        id,
        workspaceId: id,
        baseId: id,
        runId: id,
        filename: text,
        mediaType: text,
        metadata: object,
        version: integer,
        indexedAt: nullableTimestamp,
        run: entity({ status: text }),
      }),
      DocumentAccepted: entity({
        document: ref('KnowledgeDocument'),
        duplicate: { type: 'boolean' },
      }),
      KnowledgeSource: entity({
        chunkId: id,
        documentId: id,
        version: integer,
        filename: text,
        page: { ...integer, nullable: true },
        offset: integer,
        text,
        similarity: { type: 'number' },
      }),
      Provider: entity({
        id: text,
        models: { type: 'array', items: text },
        text: { type: 'boolean' },
        structured: { type: 'boolean' },
        tools: text,
      }),
      Tool: entity({
        id: text,
        version: integer,
        description: text,
        effect: text,
        approval: { type: 'boolean' },
        timeoutMs: integer,
        permission: text,
        input: object,
      }),
      AgentSummary: entity({
        id,
        nodeRunId: id,
        runId: id,
        workspaceId: id,
        iteration: integer,
        activeMs: integer,
        decisions: { type: 'array', items: object },
        node: object,
        usage: object,
      }),
      ApprovalDecision: schema(approvalDecision),
      Approval: entity({
        id,
        workspaceId: id,
        runId: id,
        nodeRunId: id,
        agentRunId: { ...id, nullable: true },
        actionKey: text,
        action: object,
        digest: text,
        status: text,
        expiresAt: timestamp,
        createdAt: timestamp,
        decidedAt: nullableTimestamp,
        decidedBy: { ...id, nullable: true },
        reason: { ...text, nullable: true },
      }),
      Analytics: entity(
        Object.fromEntries(
          [
            'execution',
            'pending',
            'nodes',
            'usage',
            'byModel',
            'byWorkflow',
          ].map((v) => [v, { type: 'array', items: object }]),
        ),
      ),
      GitHubWebhook: entity({
        action: text,
        number: integer,
        repository: entity({ full_name: text }),
        pull_request: entity({ head: entity({ sha: text }) }),
      }),
      Tokens: entity({
        accessToken: { type: 'string' },
        refreshToken: { type: 'string' },
        expiresIn: { type: 'integer', example: 900 },
      }),
      Registration: {
        allOf: [
          ref('Tokens'),
          { type: 'object', properties: { user: ref('User') } },
        ],
      },
      User: entity({
        id,
        email: { type: 'string', format: 'email' },
        createdAt: timestamp,
      }),
      WorkspaceEntity: entity({
        id,
        name: { type: 'string' },
        concurrency: { type: 'integer' },
        maxRuns: { type: 'integer' },
        max_runs: { type: 'integer' },
        createdAt: timestamp,
        created_at: timestamp,
      }),
      Membership: entity({
        user_id: id,
        email: { type: 'string', format: 'email' },
        role: { type: 'string', enum: ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] },
      }),
      WorkflowEntity: entity({
        id,
        workspace_id: id,
        name: { type: 'string' },
        draft: ref('Workflow'),
        latest_version: { type: 'integer' },
        archived_at: nullableTimestamp,
        created_at: timestamp,
      }),
      Version: entity({
        id,
        workspace_id: id,
        workflow_id: id,
        version: { type: 'integer' },
        definition: ref('Workflow'),
        created_at: timestamp,
      }),
      Initiation: properties({ id, duplicate: { type: 'boolean' } }, [
        'id',
        'duplicate',
      ]),
      Run: entity({
        id,
        workspace_id: id,
        workflow_id: id,
        version_id: id,
        parent_run_id: { ...id, nullable: true },
        status: {
          type: 'string',
          enum: [
            'QUEUED',
            'RUNNING',
            'WAITING',
            'SUCCEEDED',
            'FAILED',
            'CANCELLED',
            'REQUIRES_RECONCILIATION',
          ],
        },
        input: ref('Json'),
        cancel_requested: { type: 'boolean' },
        deadline: timestamp,
        created_at: timestamp,
        finished_at: nullableTimestamp,
      }),
      NodeRun: entity({
        id,
        run_id: id,
        workspace_id: id,
        node_id: { type: 'string' },
        status: {
          type: 'string',
          enum: [
            'PENDING',
            'READY',
            'RUNNING',
            'RETRY_SCHEDULED',
            'WAITING',
            'SUCCEEDED',
            'FAILED',
            'SKIPPED',
            'CANCELLED',
            'REQUIRES_RECONCILIATION',
          ],
        },
        output: ref('Json'),
        result_metadata: object,
        ports: { type: 'array', items: { type: 'string' } },
        available_at: timestamp,
        priority: { type: 'integer' },
        worker_id: { ...id, nullable: true },
        lease_until: nullableTimestamp,
        fence: { type: 'integer' },
        attempt: { type: 'integer' },
        error: ref('Json'),
      }),
      Attempt: entity({
        id,
        node_run_id: id,
        attempt: { type: 'integer' },
        worker_id: id,
        fence: { type: 'integer' },
        started_at: timestamp,
        completed_at: nullableTimestamp,
        duration_ms: { type: 'integer', nullable: true },
        error_class: { type: 'string', nullable: true },
        failure_reason: { type: 'string', nullable: true },
        retry_at: nullableTimestamp,
      }),
      Event: entity({
        id: { type: 'string', pattern: '^[0-9]+$' },
        run_id: id,
        workspace_id: id,
        node_id: { type: 'string', nullable: true },
        type: { type: 'string' },
        metadata: object,
        created_at: timestamp,
      }),
      EventPage: properties(
        {
          items: { type: 'array', items: ref('Event') },
          nextCursor: { type: 'string', nullable: true },
        },
        ['items', 'nextCursor'],
      ),
      TriggerEntity: entity({
        id,
        workspace_id: id,
        workflow_id: id,
        version_id: id,
        kind: { type: 'string', enum: ['webhook', 'schedule'] },
        enabled: { type: 'boolean' },
        config: object,
        next_at: nullableTimestamp,
        last_at: nullableTimestamp,
        created_at: timestamp,
      }),
      NodeType: entity({
        type: { type: 'string' },
        description: { type: 'string' },
        ports: { type: 'array', items: { type: 'string' } },
        config: object,
        input: { type: 'string' },
        output: { type: 'string' },
      }),
      Json: { description: 'Bounded JSON, maximum 256 KiB and depth 32' },
      Credentials: properties(
        {
          email: { type: 'string', format: 'email' },
          password: { type: 'string', minLength: 12, maxLength: 128 },
        },
        ['email', 'password'],
      ),
      Refresh: properties(
        { refreshToken: { type: 'string', minLength: 32, maxLength: 256 } },
        ['refreshToken'],
      ),
      Workspace: properties(
        { name: { type: 'string', minLength: 1, maxLength: 200 } },
        ['name'],
      ),
      WorkspaceUpdate: properties({
        name: { type: 'string', minLength: 1, maxLength: 200 },
        concurrency: { type: 'integer', minimum: 1, maximum: 100 },
        maxRuns: { type: 'integer', minimum: 1, maximum: 10000 },
      }),
      Role: properties(
        {
          role: {
            type: 'string',
            enum: ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'],
          },
        },
        ['role'],
      ),
      Member: properties(
        {
          userId: { type: 'string', format: 'uuid' },
          role: {
            type: 'string',
            enum: ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'],
          },
        },
        ['userId', 'role'],
      ),
      Execute: properties({
        input: ref('Json'),
        version: { type: 'integer', minimum: 1 },
      }),
      Retry: properties(
        { acknowledgeSideEffects: { type: 'boolean', enum: [true] } },
        ['acknowledgeSideEffects'],
      ),
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              requestId: { type: 'string' },
              details: { type: 'array', items: object },
            },
          },
        },
      },
      Workflow: properties(
        {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 2000 },
          schemaVersion: { type: 'integer', enum: [1] },
          nodes: {
            type: 'array',
            minItems: 1,
            maxItems: 500,
            items: ref('Node'),
          },
          edges: {
            type: 'array',
            maxItems: 2000,
            items: properties(
              {
                source: { type: 'string' },
                target: { type: 'string' },
                sourcePort: {
                  type: 'string',
                  enum: ['default', 'true', 'false'],
                  default: 'default',
                },
              },
              ['source', 'target'],
            ),
          },
          settings: properties({
            maxConcurrency: {
              type: 'integer',
              minimum: 1,
              maximum: 50,
              default: 5,
            },
            timeoutMs: {
              type: 'integer',
              minimum: 1000,
              maximum: 86400000,
              default: 60000,
            },
            failurePolicy: {
              type: 'string',
              enum: ['fail_fast', 'continue_independent'],
              default: 'fail_fast',
            },
          }),
        },
        ['name', 'schemaVersion', 'nodes', 'edges'],
      ),
      Node: properties(
        {
          id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,80}$' },
          type: {
            type: 'string',
            enum: [
              'manual_trigger',
              'webhook_trigger',
              'schedule_trigger',
              'http_request',
              'json_transform',
              'condition',
              'merge',
              'delay',
              'database_operation',
            ],
          },
          config: {
            description:
              'Executor-specific JSON Schema is available from GET /node-types and components.x-node-configs',
            ...object,
          },
          position: properties(
            { x: { type: 'number' }, y: { type: 'number' } },
            ['x', 'y'],
          ),
          timeoutMs: {
            type: 'integer',
            minimum: 100,
            maximum: 300000,
            default: 30000,
          },
          retry: properties({
            maxAttempts: {
              type: 'integer',
              minimum: 1,
              maximum: 10,
              default: 3,
            },
            initialDelayMs: {
              type: 'integer',
              minimum: 100,
              maximum: 60000,
              default: 1000,
            },
            multiplier: { type: 'number', minimum: 1, maximum: 10, default: 2 },
            maxDelayMs: {
              type: 'integer',
              minimum: 100,
              maximum: 86400000,
              default: 60000,
            },
            jitter: { type: 'number', minimum: 0, maximum: 1, default: 0.2 },
          }),
        },
        ['id', 'type'],
      ),
      Trigger: properties(
        {
          kind: { type: 'string', enum: ['webhook', 'schedule'] },
          version: { type: 'integer', minimum: 1 },
          config: object,
        },
        ['kind'],
      ),
      TriggerUpdate: properties(
        { enabled: { type: 'boolean' }, config: object },
        ['enabled'],
      ),
    },
    'x-node-configs': Object.fromEntries(
      createApplicationRegistry()
        .list()
        .map((n) => [n.type, n.config]),
    ),
  },
};
