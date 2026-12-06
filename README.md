# AgentFlow

**A durable, human-aware workflow engine for AI and ordinary business automation.**

AgentFlow lets a team build workflows as directed graphs, publish immutable versions, and execute them through independent workers. PostgreSQL is both the system of record and durable task queue: it stores workflow runs, task leases, retries, approvals, knowledge documents, and events. The React application provides a visual editor and execution console; an Express API handles authorization and commands.

> Portfolio project, version 0.3.0. The restricted demo is hosted and has been live-tested; it is not a production certification.

**Live demo:** [AgentFlow](https://agentflowfrontend.vercel.app/).

> The hosted demo uses restricted access and mock AI providers.
> Demo access is available upon request.
> Initial loading may be slow due to free-tier cold starts.

## The problem

Automation often becomes a collection of fragile scripts: progress disappears on restart, parallel work is hard to coordinate, retries can repeat side effects, and AI output can take consequential actions without a clear review point. AgentFlow explores how to make those concerns explicit in one inspectable system: durable execution, bounded AI agents, workspace authorization, and human approval of an exact proposed action.

## Highlights

- **Visual workflow authoring:** edit node graphs, validate drafts, and publish immutable versions.
- **Durable distributed execution:** independent workers claim PostgreSQL-backed tasks with leases and fencing; dependency decisions and downstream release commit atomically.
- **Failure handling:** persisted retries and delays, heartbeats, cancellation, lease recovery, and reconciliation for uncertain external side effects.
- **Safe data flow:** typed whole-value references, bounded JSON, graph validation, workspace-scoped records, and allowlisted HTTPS with DNS/TLS checks.
- **AI workflows:** structured generation and extraction, deterministic mock providers, pgvector retrieval with source citations, and bounded resumable agents.
- **Human oversight:** durable approvals suspend a run without holding a worker. Approval is bound to a digest of the exact action and scope.
- **Operational visibility:** persisted run history and events, authenticated resumable SSE, analytics, optional Prometheus metrics and OpenTelemetry traces.
- **Security foundations:** Argon2id passwords, rotating refresh tokens, workspace roles, encrypted credentials, provider budget reservations, and audit events.

## Technology

| Layer               | Technologies                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Web                 | React 19, TypeScript, Vite, React Flow, TanStack Query, Zustand, Tailwind CSS, Radix UI              |
| API                 | Node.js 22 LTS, Express 5, TypeScript, Zod, OpenAPI                                                  |
| Workflow runtime    | TypeScript DAG validation, registry-based executors, independent Node.js workers                     |
| Persistence         | PostgreSQL 16, Prisma 6, SQL migrations, pgvector                                                    |
| AI and integrations | OpenAI and Gemini adapters, deterministic mock provider, GitHub/Slack/Resend and PostgreSQL adapters |
| Verification        | Vitest, Supertest, Testcontainers, React Testing Library, Playwright, GitHub Actions                 |

## Architecture

The deployed portfolio uses Vercel Hobby for the SPA, a Render Free Docker web service for the API and one supervised worker process, and Neon PostgreSQL with pgvector for durable state. The diagram below shows the underlying execution architecture, which also supports separate workers.

```mermaid
flowchart LR
  User[User] --> Web[React SPA<br/>visual editor and run console]
  Web -->|REST + authenticated SSE| API[Express API]
  Hook[Signed webhook] --> API
  API -->|authorize, publish, initiate| PG[(PostgreSQL 16<br/>pgvector + durable queue)]
  W1[Worker process] <-->|claim, lease, commit| PG
  WN[Worker process N] <-->|claim, lease, commit| PG
  W1 --> Registry[Executor registry]
  WN --> Registry
  Registry --> AI[AI adapters<br/>mock / OpenAI / Gemini]
  Registry --> Ext[Allowlisted integrations]
  API -->|events and snapshots| Web
```

The API and workers are separate processes in the same application architecture. They coordinate through PostgreSQL; the project does not require a separate broker or vector database. PostgreSQL remains authoritative for execution state.

### Workflow execution lifecycle

```mermaid
sequenceDiagram
  actor User
  participant API
  participant DB as PostgreSQL
  participant Worker
  participant Executor
  User->>API: Execute published version + idempotency key
  API->>DB: Lock workspace; create run, nodes, events
  DB-->>API: Commit
  API-->>User: Accepted + run ID
  Worker->>DB: Claim ready task; create attempt and lease
  DB-->>Worker: Immutable workflow version + task
  Worker->>Executor: Execute outside transaction
  Executor-->>Worker: Result, delay, approval, or failure
  Worker->>DB: Verify lease/fence; commit result and dependency decisions
  DB-->>Worker: Commit
  Note over DB,Worker: Recovery reclaims expired leases; retries and timers are persisted
```

### AI agents and human approval

```mermaid
flowchart LR
  Input[Workflow input] --> Agent[Bounded AI agent]
  Agent -->|structured decision| Gate{Authorized tool?}
  Gate -->|read or transactional record write| Tool[Scoped tool executor]
  Tool --> Checkpoint[(Persist checkpoint)]
  Checkpoint --> Agent
  Gate -->|proposes action configured for review| Action[Immutable action + digest]
  Action --> Wait[(Persist approval; release worker)]
  Wait --> Reviewer[Human reviews exact action]
  Reviewer -->|approve| Recheck[Recheck scope, digest and grant]
  Reviewer -->|reject / expire| Stop[Settle run]
  Recheck --> Resume[Resume durable run]
  Resume --> External[Integration executor]
  External -->|uncertain outcome| Reconcile[Reconciliation state]
```

Agents have bounded steps and persist decisions/checkpoints, not hidden model reasoning. Approval resumption checks the immutable action; a worker is not held while a person reviews it. External writes can still have uncertain outcomes, so the system exposes reconciliation instead of claiming exactly-once delivery.

## Screenshots

Replace these placeholders with screenshots captured from the application. Use synthetic data and redact credentials, tokens, email addresses, and other personal information.

| View                               | Screenshot placeholder                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Workflow editor                    | Capture the visual workflow editor (`docs/images/workflow-editor.png`).                      |
| Run history and live execution     | Capture a run with persisted status and events (`docs/images/run-history.png`).              |
| Approval detail                    | Capture the exact action shown for review (`docs/images/approval-detail.png`).               |
| Knowledge retrieval with citations | Capture mock retrieval results and source citations (`docs/images/knowledge-citations.png`). |

## Three flagship demonstrations

The shipped scenarios use deterministic mock providers and synthetic input; they do not require paid AI calls or write to external services in their mock form.

1. **Customer support** — classify a request, look up a sample order, ground a reply in a selected knowledge base, prepare an email action, pause for approval, and continue through the mock email node. Populate a mock knowledge base before running; see [frontend handoff](docs/full-stack-handoff.md).
2. **GitHub code review** — consume a synthetic signed webhook event, gather mock pull request/check data, draft review text, require approval, and use the mock review adapter.
3. **Invoice processing** — extract structured fields from synthetic invoice text, check a mock vendor record, route inconsistent totals through human approval, and persist the result in workspace records.

The repository also includes a knowledge-ingestion workflow. It processes bounded text/Markdown or text-based PDF uploads into pgvector-backed chunks. PDF OCR is not implemented.

## Engineering challenges and solutions

| Challenge                                                                   | Implemented approach                                                                                                                      |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Multiple workers must not execute the same logical task concurrently        | PostgreSQL transactions, `SKIP LOCKED` claims, leases, heartbeats, and fencing tokens reject stale completions.                           |
| A node result and its downstream readiness must not disagree                | Persist output, events, and dependency decisions in one transaction; integration tests inject a downstream-event failure.                 |
| Parallel branches, joins, and conditional paths need deterministic outcomes | Persisted dependency states and explicit merge policies; graph validation rejects cycles, unreachable nodes, and invalid references.      |
| Restart-safe waits and retries                                              | Delays, retry times, attempts, and leases are stored in PostgreSQL and recovered by workers.                                              |
| AI-generated action needs human control                                     | Agent decisions are bounded and checkpointed; approval binds scope and exact action to a digest, then rechecks before resuming.           |
| Untrusted workflow inputs could target internal services                    | Bounded values, hostname allowlists, DNS/TLS checks, redirect rejection, and restricted operation catalogs.                               |
| AI usage and secrets need controls                                          | Encrypted workspace credentials and transactional budget reservations guard provider dispatch; mock mode supports repeatable local demos. |

More detail: [architecture](docs/architecture.md), [execution model](docs/execution-model.md), [failure recovery](docs/failure-recovery.md), [security](docs/security.md), and [AI operations](docs/ai-operations.md).

## Automated verification and CI

The latest repository verification records report:

- **Backend:** 98 Vitest tests passed (60 unit, 38 database-dependent); workflow-engine coverage was 98.84% lines and 90.93% branches, and AI-engine coverage was 88.52% lines and 73.03% branches.
- **Frontend:** 11 unit/component checks and all six Playwright scenarios passed in the full-stack acceptance review against isolated infrastructure; support, GitHub review, and invoice synthetic CLI demos each reached `SUCCEEDED`.
- **Static/build checks:** TypeScript, ESLint, formatting, backend build, frontend build, API documentation generation, and the recorded production dependency audit passed.
- **Workflow evaluation:** 58 scripted/mock cases passed their documented schema, retrieval, tool-contract, authorization-input, and pricing checks. These evaluate deterministic contracts, not model quality.
- **Database:** migration installation/upgrade, PostgreSQL locking/concurrency, worker process, and recovery tests used disposable databases/containers.

GitHub Actions runs backend and frontend verification on pushes and pull requests. A prior deployment-branch run passed both workflows; the latest frontend run passed, while the latest backend run failed on supervisor lint. This change fixes that lint issue locally; its next remote run has not yet occurred. See [full-stack acceptance](docs/full-stack-acceptance-review.md), [backend verification](docs/backend-part-2-progress.md), and [frontend verification](docs/frontend-progress.md) for scope and limitations. The owner reports the hosted deployment was live-tested. A separate local 512 MiB container smoke verified a mock run, login and SSE against disposable PostgreSQL.

## Run locally

### Requirements

- Node.js 22 LTS (22.15 or later)
- pnpm 10.24.0
- Docker with Compose, for PostgreSQL 16 with pgvector

From the repository root (PowerShell):

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Set distinct random JWT_SECRET and WEBHOOK_SECRET values (at least 32 characters).
# Optional: set SEED_PASSWORD to create the development seed user and examples.
pnpm install --frozen-lockfile
docker compose up -d --wait postgres
pnpm db:migrate
# Optional, after configuring SEED_PASSWORD:
pnpm db:seed
```

In three terminals, start the API, worker, and web app:

```powershell
pnpm dev:api
```

```powershell
pnpm dev:worker
```

```powershell
pnpm dev:web
```

Open [http://localhost:5173](http://localhost:5173) and register or sign in. The Vite server proxies `/api` to the API on port 3000. Registration works in local development mode. Start with **Templates → Conditional routing** for a complete workflow without external dependencies. To explore AI paths, use mock mode; support also needs a populated mock knowledge base. API docs are at `http://localhost:3000/docs`; readiness is `http://localhost:3000/health/ready`.

The Compose alternative starts PostgreSQL, one controlled migration job, API, and worker:

```bash
docker compose up --build --scale worker=3
```

Compose's local database credentials are development defaults, not production secrets. See the [deployment guide](docs/deployment-guide.md) before adapting this setup for a hosted environment.

### Useful checks

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:coverage
pnpm build
pnpm typecheck:web
pnpm lint:web
pnpm test:web
pnpm build:web
pnpm test:e2e
```

Integration and browser tests use disposable PostgreSQL/Testcontainers resources and may truncate their configured **test** database. Never point `TEST_DATABASE_URL` at development or production data. See [testing](docs/testing.md) for actual evidence and limits.

## Project structure

```text
apps/
  api/              Express REST/SSE API and authorization
  worker/           Independent durable task worker
  web/              React/Vite editor and execution console
packages/
  workflow-engine/  DAG validation, queue, scheduler, recovery
  integrations/     Registry executors and external adapters
  ai-engine/        Providers, usage, retrieval, agents
  database/         Prisma schema, SQL migrations, seed
  shared/           Shared validation, config, contracts
examples/           Workflow JSON examples
docs/               Architecture, operations, verification, deployment
tests/              Unit, integration, concurrency, recovery tests
```

## Known limitations

- This restricted portfolio demo is not certified for unrestricted production use; see the [deployment guide](docs/deployment-guide.md) and [production security](docs/production-security.md).
- Render Free spins down after 15 minutes without inbound traffic and may take about a minute to restart. The worker stops with the web service, so scheduled and queued work can be delayed. Its filesystem is ephemeral. Neon Free has usage limits and can scale compute to zero; Vercel Hobby is for personal, non-commercial use and has usage limits. See [Render](https://render.com/docs/free), [Neon](https://neon.com/blog/new-usage-based-pricing), and [Vercel](https://vercel.com/docs/plans/hobby).
- Delivery is at least once. External systems may complete an action even when AgentFlow cannot confirm it; reconciliation and provider-specific idempotency are required.
- Real provider pricing is locally estimated from configured tariffs, not an invoice; remote work may continue after local cancellation. No live provider call is required for the demos.
- PDF handling extracts existing text only; OCR and full parser isolation are absent. RAG citations identify retrieved sources but do not prove every generated claim.
- There is no automatic retention purge or operator reconciliation-resolution flow. Production monitoring deployment, broad load testing, real external-provider contracts, and exhaustive crash/security campaigns remain unverified.
- Analytics and queue fairness have documented limits; benchmark results are a small synthetic workload and must not be extrapolated to larger targets.
- Browser session tokens live in tab memory, so refreshing requires signing in again.

## Technical documentation

- [Architecture and design decisions](docs/architecture.md)
- [Database schema and migrations](docs/database-design.md)
- [Execution lifecycle and data passing](docs/execution-model.md)
- [Queue, retries, and recovery](docs/task-queue.md) · [failure recovery](docs/failure-recovery.md) · [state machine](docs/state-machine.md)
- [API reference](docs/api-reference.md) · [OpenAPI specification](docs/openapi.json)
- [Security model](docs/security.md) · [AI operations and integrations](docs/ai-operations.md)
- [Verification methods and limitations](docs/testing.md)
- [Backend results](docs/backend-part-2-progress.md) · [frontend results](docs/frontend-progress.md)
- [Full-stack handoff](docs/full-stack-handoff.md) · [deployment preparation](docs/deployment-guide.md)
