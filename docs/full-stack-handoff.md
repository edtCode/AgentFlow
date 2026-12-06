# AgentFlow full-stack handoff

## Architecture and local setup

The React SPA in `apps/web` talks to the Express API over REST and authenticated
SSE. The API owns authorization, publication and run initiation. Independent
workers claim durable PostgreSQL tasks and commit results and events. Browser
state never drives scheduling or final execution status.

Use Node 22 LTS (22.15+), pnpm 10.24.0 and Docker Desktop in Linux-container
mode. From the repository root:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Configure DATABASE_URL, JWT_SECRET and WEBHOOK_SECRET for your local API.
pnpm install --frozen-lockfile
docker compose up -d --wait postgres
pnpm db:migrate
# Optional: set SEED_PASSWORD in .env, then run pnpm db:seed.
pnpm dev:api
# In separate terminals:
pnpm dev:worker
pnpm dev:web
```

Open `http://localhost:5173`. Reuse an already-running compatible API rather
than starting a second process on port 3000. To use another development API,
set `$env:AGENTFLOW_API_TARGET='http://localhost:3001'` before starting Vite.
The vault additionally requires the same server-side keyring on the API and
worker; see [AI operations](ai-operations.md). Mock runs do not need paid API
keys. For an existing Part 1 database, see the [upgrade notes](database-design.md).

## Web code map

| Area                                          | Owning code                                     |
| --------------------------------------------- | ----------------------------------------------- |
| Router, query client and protected layout     | `apps/web/src/main.tsx`, `app/`                 |
| REST, auth, API types and SSE                 | `apps/web/src/lib/`                             |
| Shared controls, dialogs and status           | `apps/web/src/components/`, `styles.css`        |
| Graph conversion, editor history and forms    | `features/graph.ts`, `editor.tsx`, `schema.tsx` |
| Workflows, runs, resources and administration | `apps/web/src/features/`                        |
| Frontend tests and disposable infrastructure  | `apps/web/tests/`, `scripts/web-e2e.ts`         |

React Router provides URL navigation, route errors and unsaved editor blocking.
TanStack Query owns snapshots; keys include workspace and resource identity.
Zustand is limited to each open editor's graph and history. React Hook Form and
Zod cover account and form validation; Tailwind, shadcn-style Radix primitives
and semantic CSS variables provide shared controls and two themes. React Flow
and Recharts are imported in route chunks. Fontsource self-hosts Inter and
JetBrains Mono.

The landing page uses a labelled illustrative workflow to explain the product.
The app uses compact navigation, flat panels, and monospace only for technical
data. Statuses use text and icons, and the editor offers click-to-add and
form-based connections alongside drag-and-drop. Dark is the default;
light theme retains the same hierarchy and status meanings.

### Routes

- Public: `/`, `/login`, `/register`.
- `/app` selects or creates a workspace.
- Under `/w/:workspaceId`: overview, `workflows`, `workflows/:workflowId`,
  `runs`, `runs/:runId`, `approvals`, `credentials`, `knowledge`,
  `knowledge/:baseId`, `integrations`, `templates`, `analytics` and `settings`.
- Approvals and credential metadata are administrator-only. Owner-only
  controls include capacity and AI budget replacement.

### API and session

`pnpm generate:web-api` produces `apps/web/src/lib/openapi.ts` from
`docs/openapi.json`. The fetch wrapper infers request and success response
types from route and method, URL-encodes path values, handles empty success
responses and displays safe error codes/IDs. Execution rows retain wire keys;
workspace list and detail naming variants are normalized for the shell. Cursor
IDs and monetary totals retain decimal-string precision.

Access and refresh tokens are kept in tab memory. One rotation promise serves
concurrent 401s and a stale response cannot replace a later session. A retried
authorized request can refresh only once. Logout clears queries and aborts
session requests; backend logout also revokes the account's other sessions.
The user's theme preference is the only value the frontend saves to browser storage.

### Editing and running

The live node registry controls library entries, configuration schemas and
ports. Schema controls handle common fields, arrays, objects, alternatives and
local references; Advanced JSON provides a structural object editor for the
remaining shapes. The server validates the saved draft, including graph-level
constraints. Configuration updates preserve unrendered keys. Whole-value
references use `{{trigger.input.path}}` and `{{nodes.node_id.output.path}}`;
missing values become `null`.

The React Flow adapter serializes only persisted inputs: node IDs and types,
configuration, positions, retries, settings and source-port edges. A serialized
save prechecks the last observed server draft. The API has no conditional PUT,
so simultaneous edits between the check and write can still race. Historical
versions and narrow-screen canvases are read-only. Execute uses an explicit
published version and retains its action's idempotency key across retry.

The run viewer subscribes with bearer streaming fetch, recovers gaps with
`/events`, and resumes with `Last-Event-ID` through stream rotation. It dedupes
with decimal-string cursors, backs off on disconnect/capacity, stops on an
inaccessible run, and reconciles against run/node/attempt snapshots. If an
archived workflow's version route returns 404, persisted run and node details
remain available, but its immutable canvas cannot be fetched. Cancellation
requests intent; manual retry starts a new linked run and requires explicit
acknowledgement. Reconciliation is shown as an investigation outcome.

### AI and integrations

The editor reads provider/model and allowed tool catalogs and edits agent
parameters against the registry schema. The run viewer requests persisted
agent summaries and decisions. Approval decisions send the original action
digest and refetch conflicting results. Credential secrets exist only in
masked form controls and the write request; cached vault data is metadata.

For mock retrieval: import and publish **Knowledge ingestion**, create a
mock base using that version, upload a small `.txt`, `.md` or text-based PDF,
wait for ingestion, then use **Search indexed sources**. Real text queries
use a configured `knowledge_search` node; compatible model-tagged vectors can
be submitted directly. PDFs are capped at 180 KiB and OCR is unavailable.
The integration catalog links to actual workflow/credential setup and calls out
allowlists; credential presence does not establish a verified connection.

The gallery imports examples from `examples/part2` and `examples/workflows`.
Support needs a populated mock knowledge base, selected during import or
configured in the draft. The GitHub example needs a configured webhook and a
synthetic signed event; use the `pnpm demo:part2 github` operator path. The
invoice workflow accepts a synthetic text document. See
[frontend API notes](frontend-handoff.md#examples-and-verification) for the CLI
fixtures. Analytics charts show aggregate outcomes, not an invented time series.
The budget API returns a combined UTC committed-or-reserved amount.

## Tests and deployment

```powershell
pnpm generate:web-api
pnpm typecheck:web
pnpm lint:web
pnpm test:web
pnpm build:web
pnpm format:check
pnpm --filter @agentflow/web exec playwright install chromium --only-shell
pnpm test:e2e
```

The unit suite exercises graph round-trips, schemas, requests, refresh rotation,
SSE parsing/cursors, money, approval digests and credential payload shaping.
The Playwright runner builds the SPA and provisions a temporary pgvector
container and isolated API, worker and preview on separate ports. No dev
database override is accepted. In Windows PowerShell you can use installed
Edge with `$env:AGENTFLOW_E2E_BROWSER_CHANNEL='msedge'`. Live results and
environment blockers are tracked in [frontend progress](frontend-progress.md).
Set `$env:AGENTFLOW_E2E_FLAGSHIPS='1'` before the same command to run the three
existing synthetic CLI demos after Playwright, against the same isolated
infrastructure and a freshly registered fixture account.

Local verification: 11 frontend unit/component tests, 3 browser tests and 60
backend unit tests passed. Frontend build/typecheck/lint and repository
formatting passed. The three synthetic flagship CLI scenarios also reached
`SUCCEEDED`. The Windows frozen install passed with `--ignore-scripts` because
an existing API process locked the already generated Prisma engine during
postinstall. The frontend CI workflow was added; its remote result is unverified.

For deployment, publish `apps/web/dist` after `pnpm build:web`. Serve static
assets over HTTPS and fall back to `index.html` for client routes. Route
`/api/v1/*` to the deployed API before SPA fallback, or set the public build
variable `VITE_API_BASE=https://api.example.test/api/v1` and set the API's
`CORS_ORIGIN` to the exact frontend origin. Set only public browser configuration
in `VITE_*`; keep JWT, database, webhook, provider and keyring secrets on servers.

Deploy the API and workers separately with the same database and keyring.
Preserve streaming response bodies and `Last-Event-ID`; disable proxy response
buffering and set a read timeout above the API's 60-second stream window.
Do not cache authenticated REST or SSE. Test under the actual TLS proxy and
browser origin before deployment.

Remaining full-stack verification includes real embeddings and provider RAG,
external integration contracts, process and database crash timing, production
load, monitoring and deployment. See the
[backend verification record](testing.md) for the pre-existing results.
