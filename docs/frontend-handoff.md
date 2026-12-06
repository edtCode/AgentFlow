# Frontend handoff

AgentFlow exposes Express REST and SSE over a custom PostgreSQL-backed DAG
engine. The frontend should consume these interfaces without duplicating the
scheduler, graph validation, approval policy or provider authorization.

## Local setup (PowerShell)

Use a current Node.js 22 LTS patch (22.15 or newer), pnpm 10.24.0 and Docker.
For an existing Part 1 volume, follow the upgrade instructions in
[database design](database-design.md) before switching PostgreSQL images.

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Fill JWT_SECRET, WEBHOOK_SECRET and SEED_PASSWORD in .env.
docker compose up -d --wait postgres
pnpm db:generate
pnpm db:migrate
pnpm db:seed
# Separate terminals, stop each with Ctrl+C:
pnpm dev:api
pnpm dev:worker
```

The mock examples need no provider credentials. `DATABASE_URL`, `JWT_SECRET`
and `WEBHOOK_SECRET` are required; `PORT`, `CORS_ORIGIN`, worker/lease settings
and payload limits are documented in `.env.example`. Allow the actual frontend
origin via `CORS_ORIGIN`. Credential CRUD requires the server-side encryption
keyring; real models require a configured tariff and a workspace budget. The
frontend must never receive environment secrets.

## API and identity

- Base URL `http://localhost:3000/api/v1`; Swagger `/docs`; OpenAPI
  `/openapi.json`. Use `docs/openapi.json` for route/type generation and
  [`api-reference.md`](api-reference.md) for behavior and role details.
- `POST /auth/register` and `/auth/login` take `{email,password}`. Keep the
  short-lived access token in memory; send `Authorization: Bearer …`.
  `POST /auth/refresh` takes `{refreshToken}` and rotates both tokens;
  serialize refresh requests across tabs to avoid refresh-token reuse.
  `POST /auth/logout` revokes the account's sessions. The API currently
  issues tokens in JSON, with no browser cookie/CSRF flow.
- `VIEWER` reads workspace and ordinary execution data. `MEMBER` edits,
  publishes, starts and cancels workflows. `ADMIN` manages credentials, bases,
  documents and approval decisions. `OWNER` additionally manages budget,
  capacity and privileged membership changes.
- Errors: `{error:{code,requestId,details?}}`. Use request ID to correlate
  errors; do not depend on message text. 404 can mean a foreign or absent
  object. Treat 409 as a stale action/version, reload affected records, and
  never blindly replay an external action.
- List routes generally use `limit`, `offset` and `order`; execution events use
  a monotonic string cursor. Older execution rows use `snake_case`; Prisma
  metadata endpoints typically use `camelCase`. Bigint analytics fields use
  decimal strings, costs are integer USD millionths, timestamps are ISO-8601.

## Workflow editor

Query `GET /node-types` and `GET /node-types/:type` for the registry's actual
available executor config JSON Schemas and ports. Do not derive a second node
catalog from examples. `GET /ai/providers` lists adapters and server-configured
models. Model-specific capability availability can still fail at execution.

```json
{
  "name": "Example",
  "schemaVersion": 1,
  "nodes": [
    { "id": "start", "type": "manual_trigger", "config": {} },
    { "id": "pause", "type": "delay", "config": { "durationMs": 500 } }
  ],
  "edges": [{ "source": "start", "target": "pause", "sourcePort": "default" }]
}
```

Store editor coordinates in `position: {x,y}`. Settings and retry policy are
documented in the graph schema and [execution model](execution-model.md).
References replace a whole config value, preserving the original JSON type:
`{{trigger.input.number}}`, `{{nodes.extract.output.data.vendor}}`. Missing
values resolve to `null`. Save to `PUT /workflows/:workflowId`; validate and
publish through the respective POST endpoints. A publish returns a new immutable
version; executions reference that version. Exactly one root trigger; the outer
graph is acyclic. Conditions expose `true` and `false`; other nodes use `default`.

Use `Idempotency-Key` for execute and explicit manual retry. The latter creates
a new run and requires acknowledgement of side effects. Poll `GET /runs/:runId`,
`/nodes` and `/nodes/:nodeId/attempts` or subscribe to SSE. Render
`REQUIRES_RECONCILIATION` as a distinct terminal outcome requiring operator
investigation. A suspended run still counts toward the active-run limit, but
its waiting node has no lease or running-task slot. See
[node/run states](state-machine.md) and [recovery](failure-recovery.md).

## Live execution view

`GET /runs/:runId/events/stream` requires the normal bearer header. Browser
`EventSource` cannot set the header; use a streaming `fetch` reader or an SSE
client that can send one. Set `Accept: text/event-stream`; do not put JWTs in
URLs. Frames are `event: execution`, `id: <decimal string>`, and `data:`
containing `{id,run_id,workspace_id,node_id,type,metadata,created_at}`. Named
event types appear in `data.type`; heartbeat comments have no ID.

After fully handling each frame, checkpoint its ID per run. Reconnect with
`Last-Event-ID` or `?after=<cursor>`; tolerate duplicate IDs. Streams rotate
after at most one minute and close on an expired session or lost membership.
On 401 refresh once; on 404 stop; on 429 back off. A run-specific history
request (`/events?after=…`) uses the same cursor and can fill an offline gap.
Do not assume one connection per node: use one per open run.

## Workspace features

- **Credentials:** `/workspaces/:workspaceId/credentials[/:credentialId]`
  returns metadata only, including `version` and `workflowIds`. Creation
  accepts `{name,kind,workflowIds,secret}`; replacement also supplies the
  current version (kind cannot change). Never put raw secrets into workflow
  JSON, clipboard exports, analytics or telemetry. Render references as
  `{id,version}`. Replacement invalidates older references; revoked/deleted
  references fail future authorization.
- **Agents:** select allowed named tool bindings from
  `/workspaces/:workspaceId/tools` and the `ai_agent` node schema. The model
  cannot expand the binding or choose another tenant's resources. Get agent ID
  from execution events or the agent final output;
  `/workspaces/:workspaceId/agents/:agentId` exposes a summary, decisions and
  usage, without raw prompts and tool results. `github_review` is a real
  approval-required agent tool; fixtures also exercise approval-safe workspace
  record writes.
- **Approvals:** fetch `/approvals?status=PENDING` or `status=ALL`, optionally
  filtered by `runId`. Show the immutable `action`, deadline, digest and
  credential reference if present. Submit `{digest,reason?}` to `/:id/approve`
  or `/:id/reject`; reload on 409. Decisions cannot change afterward. Reject
  and expire fail the node. A standalone approval is a data gate; on publish,
  use verified gate outputs to configure the downstream operation.
- **Knowledge:** create a base pinned to a published two-node ingestion version
  (`examples/part2/knowledge-ingestion.json`). Upload bounded base64 via
  `/knowledge-bases/:baseId/documents`; display `run.status` and `indexedAt`.
  Browse, inspect, retry and delete documents. Use `/search` with text for the
  mock base, or with a compatible model-tagged vector for real embeddings.
  For server-side real query embedding run a `knowledge_search` node. Show
  retrieved chunk IDs, filenames, versions, page indices (one-based) and text
  offsets. `INSUFFICIENT_EVIDENCE` is a valid result.
- **Analytics:** `/analytics?from=…&to=…&workflowId=…` bounds queries to 31
  days; it returns execution rollups, pending approvals and node, model and
  workflow aggregates. `/ai-budget` exposes current policy and UTC daily
  committed/reserved amount. Display estimated, unknown and not applicable
  costs distinctly from zero. `PUT /ai-budget` is owner-only.

Suggested frontend pages: account/sign-in, workspace switcher with role-aware
settings, workflow list and versioned graph editor, run history and run
timeline, approval inbox, credentials, knowledge bases/documents, and AI
usage/budget dashboards.

## Examples and verification

`examples/part2/` contains three mock-enabled workflow graphs and a reusable
ingestion graph. Use `pnpm demo:part2 support|github|invoice` (one argument)
with `ACCESS_TOKEN` and `WORKSPACE_ID` set. The demo waits up to 90 seconds and
prints approval routes; set `DEMO_APPROVE=true` only for synthetic data when
you want decisions automated. The support demo fills its knowledge-base
reference; the GitHub demo uses the local HMAC ingestion route, while the
native GitHub route is covered with signed fixtures.

Code locations: `apps/api/src/` (routes), `apps/worker/src/index.ts` (worker),
`packages/workflow-engine/src/` (durable orchestration), `packages/ai-engine/`
(generation, retrieval and agents), `packages/integrations/src/` (nodes and
transport), `packages/database/prisma/` (persistence). Verification and
remaining work are tracked in [Backend Part 2 progress](backend-part-2-progress.md).
The web implementation is described in the [full-stack handoff](full-stack-handoff.md).
