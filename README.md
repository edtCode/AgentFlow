# AgentFlow — Backend Part 1

A custom PostgreSQL-backed DAG workflow engine, Express API and independently
runnable distributed worker. No orchestration framework, broker, frontend or AI
provider is used. PostgreSQL owns execution state, task availability and leases.

## Quick start

Requirements: Node **22 LTS**, pnpm **10.24.0**, Docker with Compose.

```bash
cp .env.example .env
# Set independent random JWT_SECRET and WEBHOOK_SECRET (32+ characters).
# Set SEED_PASSWORD to a development-only password (12+ characters).
pnpm install --frozen-lockfile
docker compose up -d postgres
pnpm db:migrate
pnpm db:seed
pnpm dev:api
# Another terminal:
pnpm dev:worker
```

On Windows PowerShell use `Copy-Item .env.example .env`. If pnpm is absent,
prefix commands with `npx --yes pnpm@10.24.0`.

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
```

`TEST_DATABASE_URL` may point at a **disposable PostgreSQL database** instead of
Testcontainers. Tests truncate their database. Never point it at development or
production data. See [testing](docs/testing.md) for actual results.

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
| Schema, constraints and partial indexes       | `packages/database/prisma/`                           |

## Documentation

[Architecture](docs/architecture.md) · [Database/ERD](docs/database-design.md) ·
[API](docs/api-reference.md) · [Execution](docs/execution-model.md) ·
[Queue](docs/task-queue.md) · [States](docs/state-machine.md) ·
[Recovery](docs/failure-recovery.md) · [Security](docs/security.md) ·
[Testing](docs/testing.md) · [Part 2 handoff](docs/backend-part-2-handoff.md)

The synthetic workload command is `pnpm benchmark` with `API_URL`, `ACCESS_TOKEN`,
`WORKSPACE_ID`, and `WORKER_COUNT`. Defaults: 1,000 runs × 10 tasks, initiation
parallelism 10. It reports measured client latency and host details, not invented
targets. Five workers, 10,000 tasks, 1,000 simultaneously active runs and p95
under 200 ms remain engineering targets unless explicitly measured.
