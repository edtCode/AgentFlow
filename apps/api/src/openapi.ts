import type { Json } from '../../../packages/shared/src/schemas.js';
import { createRegistry } from '../../../packages/integrations/src/index.js';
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
  if (path === '/node-types') return array('NodeType');
  if (path.startsWith('/node-types/')) return ref('NodeType');
  if (
    method === 'post' &&
    (path.endsWith('/execute') ||
      path.endsWith('/retry') ||
      path.startsWith('/webhooks/'))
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
];
const paths: Record<string, Record<string, Json>> = {};
for (const [method, path, body] of definitions) {
  const health = path.startsWith('/health');
  const publicRoute =
    health ||
    ['/auth/register', '/auth/login', '/auth/refresh'].includes(path) ||
    path.startsWith('/webhooks');
  const parameters: Json[] = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1]!,
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  if (method === 'get')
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
  if (path.endsWith('/events'))
    parameters.push({
      name: 'after',
      in: 'query',
      schema: { type: 'string', pattern: '^[0-9]+$' },
    });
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
          path.startsWith('/webhooks')
        ? '202'
        : method === 'post' &&
            [
              '/workspaces',
              '/auth/register',
              '/members',
              '/workflows',
              '/publish',
              '/triggers',
            ].some((s) => path.endsWith(s))
          ? '201'
          : '200';
  const full = health ? path : `/api/v1${path}`;
  paths[full] ??= {};
  paths[full][method] = {
    operationId: `${method}_${path.replace(/\W+/g, '_')}`,
    summary: `${method.toUpperCase()} ${path}`,
    tags: [path.split('/')[1]!],
    security: publicRoute ? [] : [{ bearerAuth: [] }],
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
                'application/json': { schema: responseSchema(path, method) },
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
export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'AgentFlow Backend Part 1',
    version: '0.1.0',
    description:
      'Persisted DAG execution API. See docs/api-reference.md for data flow and webhook signing.',
  },
  paths,
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: {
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
      createRegistry()
        .list()
        .map((n) => [n.type, n.config]),
    ),
  },
};
