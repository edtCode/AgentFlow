# AgentFlow — AI workflow automation

A visual workflow editor and execution console backed by a custom DAG engine,
an Express API, and independent workers. PostgreSQL owns execution state, task
availability, leases, approvals, knowledge and AI usage. There is no separate
broker or vector database.

## Quick start

Requirements: current Node **22 LTS** patch (22.15+), pnpm **10.24.0**,
Docker with Compose. Upgrading Part 1? See the
[pgvector migration notes](docs/database-design.md) before touching an
existing database volume.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Set independent random JWT_SECRET and WEBHOOK_SECRET (32+ characters).
# Optional: set SEED_PASSWORD if you want the seed account and sample workflows.
pnpm install --frozen-lockfile
docker compose up -d --wait postgres
pnpm db:migrate
# Optional, with SEED_PASSWORD configured: pnpm db:seed
pnpm dev:api
# Another terminal:
pnpm dev:worker
# Another terminal:
pnpm dev:web
```

Open **http://localhost:5173** and register or sign in. The Vite dev server proxies
`/api` to port 3000; reuse a compatible API already running there. Browser
sessions are memory-only, so refreshing the page requires sign-in. If pnpm is
absent, prefix commands with `npx --yes pnpm@10.24.0`.

Start with **Templates → Conditional routing** for a run with no external
dependencies, or import and publish **Knowledge ingestion** to try mock retrieval.
See the [full-stack handoff](docs/full-stack-handoff.md) for the flagship templates,
public API configuration, browser tests and deployment.

Containerized:

```bash
docker compose up --build --scale worker=3
```

Compose starts a single migration job after PostgreSQL becomes healthy, then
starts the API and workers. Prisma migration advisory locking also protects
concurrent migration invocations. Seed explicitly; production startup never
creates a default account. Local PostgreSQL credentials in Compose are
**development defaults**, not production secrets.

API: `http://localhost:3000/api/v1`; Swagger: `/docs`; specification:
`/openapi.json`. Health: `/health/live`, `/health/ready`.

## What is implemented

- Argon2id passwords, short-lived access JWTs, hashed rotating refresh tokens,
  replay-family revocation, session-aware access validation and logout.
- Workspaces and OWNER/ADMIN/MEMBER/VIEWER authorization, last-owner protection.
- Editable drafts, graph validation and database-protected immutable versions.
- Nine registry-based node types: manual, webhook and schedule triggers; HTTP,
  transform, condition, merge, durable delay and restricted database operations.
- PostgreSQL queue, transactional downstream release, parallel branches,
  skip propagation, retry budgets, heartbeats, fencing, recovery and cancellation.
- Manual/HMAC webhook/persisted cron initiation, idempotency and event history.
- Test suites, SQL migrations, examples, seed, Docker, CI, OpenAPI and Postman.
- OpenAI and Gemini generation, schema validation, mock runs, workspace
  encrypted credentials and transactional AI budget reservations.
- Durable ingestion and pgvector retrieval, resumable agents, exact-action
  approvals, GitHub/Slack/Resend/external PostgreSQL adapters.
- Event replay and live SSE, analytics, optional Prometheus/Grafana and traces.

This is a working foundation, **not a claim of production certification**.
Read [verification and limitations](docs/testing.md) before deployment.

## Run an example

Log in with the seed email/password using `POST /api/v1/auth/login`, set
`ACCESS_TOKEN` and `WORKSPACE_ID` in your shell, then:

```bash
pnpm demo examples/workflows/03-conditional.json
```

The conditional example needs no external network. The other examples use
`mock.agentflow.example`, an intentionally non-resolving fixture hostname.
Deploy `scripts/mock-https.ts` on a controlled **public HTTPS** destination with a
valid certificate, replace the fixture host, and add that exact host to
`OUTBOUND_HOSTS`. It returns deterministic data and two 503 responses per
`X-Demo-Key` for `/flaky`. Do not disable TLS or private-address protection to run
a demo. Mock credentials: `MOCK_TLS_KEY`, `MOCK_TLS_CERT`, optional `MOCK_PORT`;
start with `pnpm exec tsx scripts/mock-https.ts`.

For a crash demonstration, stop a worker while a task owns a lease, restart it
and inspect attempts/events. Delays are persisted: no worker stays occupied for
the 15-second example delay. Automated recovery tests move database timestamps
instead of waiting for wall-clock lease expiration.

With `ACCESS_TOKEN` and `WORKSPACE_ID` set, run the synthetic Part 2 examples:

```powershell
pnpm demo:part2 support
pnpm demo:part2 github
pnpm demo:part2 invoice
pnpm evaluate:ai
```

The GitHub demo uses the local `WEBHOOK_SECRET` to sign its synthetic event.
Approve each printed exact action via REST, or set `DEMO_APPROVE=true` for
synthetic runs. The examples do not invoke paid providers or modify external
accounts. See [AI operations](docs/ai-operations.md) and the
[frontend handoff](docs/frontend-handoff.md).

## Verify

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration       # Docker/Testcontainers; destructive ONLY to test DB
pnpm exec vitest run --coverage
pnpm build
pnpm docs:generate
pnpm typecheck:web
pnpm lint:web
pnpm test:web
pnpm build:web
pnpm --filter @agentflow/web exec playwright install chromium --only-shell
pnpm test:e2e
```

`TEST_DATABASE_URL` may point at a **disposable PostgreSQL database with pgvector** instead of
Testcontainers. Tests truncate their database. Never point it at development or
production data. See [testing](docs/testing.md) for actual results.
The web browser runner always provisions a fresh pgvector container and starts
its own API and worker; it does not use `TEST_DATABASE_URL` or the dev database.

## Code map

| Concern                                       | Location                                              |
| --------------------------------------------- | ----------------------------------------------------- |
| Graph algorithms and publishing validation    | `packages/workflow-engine/src/graph/index.ts`         |
| Queue claiming, completion, retries, recovery | `packages/workflow-engine/src/index.ts`               |
| Persisted dependency and run-status decisions | `packages/workflow-engine/src/scheduler/index.ts`     |
| Transition rules                              | `packages/workflow-engine/src/state-machine/index.ts` |
| Registry/context contract                     | `packages/workflow-engine/src/registry/index.ts`      |
| Node executors and safe HTTPS                 | `packages/integrations/src/`                          |
| Persisted cron scheduler                      | `packages/workflow-engine/src/triggers/index.ts`      |
| Worker concurrency/heartbeat/shutdown         | `apps/worker/src/index.ts`                            |
| REST routes and authorization                 | `apps/api/src/`                                       |
| Web editor, execution console and settings    | `apps/web/src/`                                       |
| Schema, constraints and partial indexes       | `packages/database/prisma/`                           |

## Documentation

[Architecture](docs/architecture.md) · [Database/ERD](docs/database-design.md) ·
[API](docs/api-reference.md) · [Execution](docs/execution-model.md) ·
[Queue](docs/task-queue.md) · [States](docs/state-machine.md) ·
[Recovery](docs/failure-recovery.md) · [Security](docs/security.md) ·
[Testing](docs/testing.md) · [Part 2 handoff](docs/backend-part-2-handoff.md)

The synthetic workload command is `pnpm benchmark` with `API_URL`, `ACCESS_TOKEN`,
`WORKSPACE_ID`, and `WORKER_COUNT`. Defaults: 20 runs × 5 tasks, initiation
parallelism 4. Opt into larger workloads with `RUNS`, `TASKS_PER_RUN`,
`INITIATION_CONCURRENCY` and `BENCHMARK_TIMEOUT_MS`. It reports measured client latency and host details, not invented
targets. Five workers, 10,000 tasks, 1,000 simultaneously active runs and p95
under 200 ms remain engineering targets unless explicitly measured.
