# REST API reference

Base: `/api/v1`. Swagger UI: `/docs`; machine-readable:
`docs/openapi.json` or GET `/openapi.json`. Import
`docs/agentflow.postman_collection.json` for every route with request examples,
token capture and webhook signing. Regenerate with `pnpm docs:generate`.

Unless noted otherwise, send `Authorization: Bearer <accessToken>` and JSON.
All resource routes enforce membership based on the resource's stored workspace.
404 may mean either nonexistent or inaccessible. Request validation returns 400;
insufficient roles 403; conflicts 409; rate/capacity limits 429.

Errors:

```json
{ "error": { "code": "IDEMPOTENCY_CONFLICT", "requestId": "uuid" } }
```

Validation errors also include safe field paths/messages. Bodies never contain
stack traces, SQL text or password hashes. `X-Request-ID` is generated server-side.

## Identity

| Method/path         | Body/result                                                          |
| ------------------- | -------------------------------------------------------------------- |
| POST /auth/register | `{email,password}` → 201 `{user,accessToken,refreshToken,expiresIn}` |
| POST /auth/login    | `{email,password}` → token pair                                      |
| POST /auth/refresh  | `{refreshToken}` → rotated pair; reuse revokes family                |
| POST /auth/logout   | Authenticated; revoke all user sessions; 204                         |
| GET /auth/me        | Safe user profile                                                    |

Public auth commands are rate-limited. Tokens are returned only for issuance/
rotation. Refresh expiration is 30 days; access expiration is 900 seconds.

```bash
curl -X POST http://localhost:3000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"developer@example.com","password":"YOUR_SEED_PASSWORD"}'
```

## Workspace and definitions

| Method/path                                     | Minimum role / behavior                                   |
| ----------------------------------------------- | --------------------------------------------------------- |
| POST /workspaces                                | Any authenticated user; creator becomes OWNER             |
| GET /workspaces                                 | Accessible memberships only                               |
| GET /workspaces/:workspaceId                    | VIEWER                                                    |
| PATCH /workspaces/:workspaceId                  | ADMIN name; OWNER capacity (`concurrency`, `maxRuns`)     |
| POST /workspaces/:workspaceId/members           | ADMIN; `{userId,role}` existing account                   |
| GET /workspaces/:workspaceId/members            | VIEWER; safe ID/email/role                                |
| PATCH /workspaces/:workspaceId/members/:userId  | ADMIN; `{role}`; privileged roles OWNER-only              |
| DELETE /workspaces/:workspaceId/members/:userId | ADMIN; last owner protected                               |
| POST /workspaces/:workspaceId/workflows         | MEMBER; workflow JSON → 201                               |
| GET /workspaces/:workspaceId/workflows          | VIEWER; optional `search` name filter                     |
| GET /workflows/:workflowId                      | VIEWER; includes draft                                    |
| PUT /workflows/:workflowId                      | MEMBER; full draft replacement                            |
| DELETE /workflows/:workflowId                   | MEMBER; archive, disable triggers, retain history         |
| POST /workflows/:workflowId/validate            | VIEWER; validate stored draft                             |
| POST /workflows/:workflowId/publish             | MEMBER; validate and create immutable version             |
| GET /workflows/:workflowId/versions             | VIEWER                                                    |
| GET /workflows/:workflowId/versions/:version    | VIEWER; numeric version                                   |
| POST /workflows/:workflowId/execute             | MEMBER; `{input,version?}`, manual-trigger workflows only |

Drafts may be structurally valid but semantically invalid DAGs, permitting
editing. Validate/publish rejects unsupported configurations, cycles and
references. Runs always use a published version; execute defaults to latest.

## Execution

Execution POST returns **202 after commit**, `{id,duplicate}`. Supply a stable
`Idempotency-Key` header to deduplicate client retries. Scope is workspace-wide;
the fingerprint includes version, input and optional parent-run ID. Different
payload/version using the same key returns 409. If omitted, the server generates
a fresh key and each request is a new run.

```bash
curl -X POST http://localhost:3000/api/v1/workflows/WORKFLOW_UUID/execute \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: customer-import-42' \
  -d '{"input":{"enabled":true,"recordKey":"customer-42"}}'
```

| Method/path                             | Minimum role / behavior                                 |
| --------------------------------------- | ------------------------------------------------------- |
| GET /workspaces/:workspaceId/runs       | VIEWER; optional `status`                               |
| GET /workflows/:workflowId/runs         | VIEWER; optional `status`                               |
| GET /runs/:runId                        | VIEWER; persisted run state                             |
| GET /runs/:runId/nodes                  | VIEWER; bounded graph-sized node history                |
| GET /runs/:runId/events                 | VIEWER; `{items,nextCursor}`                            |
| GET /runs/:runId/nodes/:nodeId/attempts | VIEWER; logical graph node ID, not UUID                 |
| POST /runs/:runId/cancel                | MEMBER; cancellation intent, 202                        |
| POST /runs/:runId/retry                 | MEMBER; `{acknowledgeSideEffects:true}`, new linked run |

Cancellation does not reverse external effects. An active run stays nonterminal
until its operations settle or are reconciled. Manual retry is allowed only for
failed/cancelled/reconciliation runs; it reuses the original immutable version
but creates new logical idempotency keys.

## Triggers

| Method/path                          | Role / behavior                             |
| ------------------------------------ | ------------------------------------------- |
| POST /workflows/:workflowId/triggers | MEMBER; `{kind,version?,config}`            |
| GET /workflows/:workflowId/triggers  | VIEWER                                      |
| PATCH /triggers/:triggerId           | MEMBER; `{enabled,config?}`                 |
| DELETE /triggers/:triggerId          | MEMBER; deactivate, retain receipts/history |
| POST /webhooks/:webhookId            | Public route; HMAC authentication required  |

The published graph's root trigger must match `kind`. Webhook config is `{}`.
Schedule config:

```json
{
  "cron": "*/5 * * * *",
  "timezone": "America/New_York",
  "missedPolicy": "coalesce"
}
```

Cron uses `cron-parser` with explicit IANA timezone. Missed occurrences yield
at most one catch-up execution, then next_at advances from current time. Workers
can all run schedulers; locks and occurrence keys prevent duplicate runs.

Webhook signing and out-of-band key provisioning: [security](security.md).
Webhook `input` is the validated JSON body; arbitrary request headers and
authorization secrets are deliberately not persisted as trigger input.

## Pagination and representations

Workflow/run/version/trigger/workspace/member lists accept `limit` (default 25,
1–100), `offset` (0–100,000), and `order=asc|desc` (default desc). Sort keys are
creation+ID, version number, or member ID, depending on resource. Event ordering
is always ascending sequence ID; use `after=<last ID>` and `limit`. Attempt
history is always ascending attempt number. Node listing is ordered by node ID
and bounded by the published graph ceiling. Offset listings can move under
concurrent inserts; event cursors are stable within a run.

Execution storage rows use database `snake_case` keys (for example
`workspace_id`, `version_id`, `available_at`); dates serialize to ISO 8601. Auth
profiles and Prisma workspace objects use `createdAt`/`maxRuns`. This small
legacy representation inconsistency is documented and should be normalized in
a future versioned DTO migration, not silently changed for existing clients.
Execution event sequence IDs are decimal **strings** to avoid JavaScript
integer precision loss. Other entity IDs are UUID strings.

## Nodes

GET `/node-types` and `/node-types/:type` return description, JSON Schema config,
input/output convention and ports. Schemas also appear in OpenAPI extension
`components.x-node-configs`. Part 1 output is bounded JSON; per-node response
shapes are flexible, not separately versioned typed business DTOs.

| Type                                                | Configuration                                                                                                  |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| manual_trigger / webhook_trigger / schedule_trigger | `{}`; trigger settings belong to trigger entity                                                                |
| http_request                                        | `url`, method GET/POST/PUT/PATCH/DELETE, headers/query/body, timeoutMs, maxResponseBytes, idempotencySupported |
| json_transform                                      | `mappings: { field: "$.path" or literal or {path,default?,op} }`; op identity/upper/lower/string/number        |
| condition                                           | `condition: {op,path,value?}` or `{op:"and" or "or",rules:[...]}`; eq/neq/gt/lt/contains/exists/empty          |
| merge                                               | `policy: ALL_SUCCESS or ALL_ACTIVE_SUCCESS`, `mode: array or object`                                           |
| delay                                               | `durationMs` 0–86,400,000                                                                                      |
| database_operation                                  | `operation: insert/get/update/upsert`, workspace-local `key`, optional `value`                                 |

Edges use `sourcePort=default` except condition outputs true/false. See
[execution model](execution-model.md) for whole-value references and fan-in.

Health endpoints are unversioned and public; readiness checks schema access.

## Part 2 routes

Unless noted, paths in this table are relative to
`/workspaces/:workspaceId` under `/api/v1`. Use OpenAPI for request and
response schemas.

| Methods and paths                                                                                                                      | Minimum role / behavior                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| GET/POST `/credentials`; GET/PUT/DELETE `/credentials/:credentialId`; POST `/credentials/:credentialId/revoke`                         | ADMIN; metadata only in results. PUT uses optimistic version replacement.                           |
| GET `/ai-budget`; PUT `/ai-budget`                                                                                                     | VIEWER reads policy and daily utilization; OWNER replaces policy.                                   |
| GET/POST `/knowledge-bases`; GET/PATCH/DELETE `/knowledge-bases/:baseId`                                                               | VIEWER reads; ADMIN mutates.                                                                        |
| GET/POST `/knowledge-bases/:baseId/documents`; GET/DELETE `/knowledge-bases/:baseId/documents/:documentId`; POST `…/:documentId/retry` | VIEWER reads; ADMIN uploads, retries and deletes. Upload and retry return 202.                      |
| POST `/knowledge-bases/:baseId/search`                                                                                                 | VIEWER; returns indexed source chunks, optionally filtered by metadata.                             |
| GET `/tools`; GET `/agents/:agentId`                                                                                                   | MEMBER lists tools; VIEWER reads agent summary and usage.                                           |
| GET `/approvals` and `/approvals/:approvalId`; POST `/approvals/:approvalId/approve` or `/reject`                                      | ADMIN; pass `{digest,reason?}` for a decision. Status, run ID and pagination filters are available. |
| GET `/analytics`                                                                                                                       | VIEWER; execution aggregates and estimated AI usage/cost.                                           |
| GET `/api/v1/ai/providers`                                                                                                             | Any authenticated user; capabilities and server-configured models.                                  |
| GET `/api/v1/runs/:runId/events/stream`                                                                                                | VIEWER in the run workspace; authenticated SSE. Cursor via `Last-Event-ID` or `after`.              |
| POST `/api/v1/github/webhooks/:webhookId`                                                                                              | Signed GitHub body, configured trigger and allowlisted repository.                                  |
| GET `/metrics`                                                                                                                         | Operator bearer using `METRICS_TOKEN`, not workspace JWT.                                           |

See [frontend handoff](frontend-handoff.md) for reconnect and actions and
[AI operations](ai-operations.md) for provider, credential and integration
configuration. There are no operator reconciliation-resolution APIs.
