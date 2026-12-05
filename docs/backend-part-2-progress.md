# Backend Part 2 checkpoint

Baseline: clean working tree at `424c8e7` (Backend Part 1); no tag or separate
project specification found. No existing migration will be edited.

Implementation order: encrypted credentials and reservations → provider nodes →
pgvector ingestion and retrieval → fenced agents and approvals → integrations,
streaming and analytics → flagship workflows, regression and frontend handoff.
Reuse the existing registry, workspace/run/node lock order, audit log and queue.
The existing `resumeAt` contract completes timers and cannot represent approval.

Environment at start: Node 26.8.1, pnpm 10.24.0. Docker Desktop Linux daemon was
unreachable. No development database or real `.env` values were accessed.

## Milestone 1 — foundation

- Migration `202612050001_credentials_usage` adds workspace credentials, budgets
  and attempt-scoped usage. No dependencies added.
- Credential mutations and billable dispatch reservations serialize on the
  workspace lock. Exact version and workflow grant are required; revocation and
  deletion stop new authorizations. Previously authorized requests can finish.
- Credentials bind workspace, credential, kind, version and grants as AES-GCM
  associated data. API selects safe metadata and audits writes.
- Usage reserves integer USD millionths and tokens before dispatch. Abandoned or
  unreported usage retains its estimate; zero-cost mocks remain available under
  the default paid-spending limit of zero.
- Prisma Client generation, credential unit/API tests, and the paid-reservation
  race with credential revocation passed. Resume targeted work with
  `pnpm exec vitest run tests/unit/credentials-usage.test.ts` or
  `pnpm exec vitest run tests/integration/ai.test.ts` using a disposable database.

## Milestones 2–4 — AI, knowledge, agents and approvals

- Provider nodes use fixed OpenAI/Gemini endpoints, a deterministic mock, exact
  configured model pricing, bounded parsing and one optional schema repair.
  Three focused provider tests and two credential/mock queue integration tests
  passed against isolated pgvector PostgreSQL; no paid requests.
- Migration `202612050002_knowledge` adds vector-backed knowledge storage. An
  administrator binds each base to a dedicated published ingestion workflow;
  uploads enqueue a normal run in the same transaction.
- Migration `202612050003_agents_approvals` adds fenced agent checkpoints and
  distinct approval suspension to the existing queue. Tool writes to workspace
  records commit in the same transaction as their checkpoint.
- Disposable PostgreSQL checks passed for structured generation, vector search
  and deletion, credential revocation, reservations, durable approval decisions,
  SSE replay, stale completion fencing and uncertain external tool dispatch.
  The first flagship run surfaced a mock similarity threshold issue; the
  fixture threshold and graph data-passing were corrected for regression.

## Milestones 5–6 — integrations, platform and examples

- Added real GitHub, Slack, Resend, external PostgreSQL and credentialed HTTPS
  adapters, and a native GitHub signature route using existing webhook receipts.
- Added paged workspace analytics, authenticated durable SSE, OpenTelemetry
  tracing, and optional Prometheus/Grafana. Migration
  `202612050004_observability` adds trace context and metrics indexes.
- Dependencies: PDF.js for text-based PDFs, `pg` for the external PostgreSQL
  connector, OpenTelemetry SDK/resources/propagator and OTLP exporter.
- All three examples are in `examples/part2/`; `pnpm demo:part2` drives them.
  Backend/UX contract is in `docs/frontend-handoff.md`. Generated OpenAPI and
  Postman reflect the full application registry. The original registry factory
  and its nine-node Part 1 contract are preserved.
- Mock evaluation: 58 labeled cases, scripted 12/12 intent and 10/10 extraction,
  10/10 Recall@3, 6/6 tool contracts, 10/10 invalid arguments rejected and
  10/10 pricing results. No real model ran.
- `pnpm db:generate`, `pnpm test` (60 tests), `pnpm typecheck`, `pnpm lint`,
  `pnpm build`, `pnpm docs:generate`, `pnpm audit --prod` (no known
  vulnerabilities), and the monitoring Compose config check passed.
- Verified all seven clean migrations and an upgrade from the three Part 1
  migrations on separate disposable databases; an existing workspace survived.
  The verified vector extension was 0.8.7.
- The built API was ready on Node 22.23.5, and an independent built worker ran
  all three flagship CLI demos to `SUCCEEDED` using synthetic data. The seed
  preserved and installed the four original workflows. The 100-task smoke
  benchmark and its hardware/method are recorded in `docs/testing.md`.
- Live external providers, full monitoring deployment and GitHub Actions have
  not been verified. Follow-up tests should include real provider contract
  checks and additional OS-process crash timing before production use.

## Final verification — 2026-12-05

| Scope                              | Current result                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Full Vitest coverage run           | 98 passed (77 original, 21 new); 60 unit and 38 database-dependent                        |
| Workflow engine coverage           | 98.84% lines, 90.93% branches                                                             |
| AI engine coverage                 | 88.52% lines, 73.03% branches                                                             |
| Regression and additive migrations | Clean installation and upgrade; all existing test assertions and migration files retained |
| Live Node 22 smoke                 | Ready API and independent worker; support, GitHub and invoice succeeded                   |
| Small benchmark                    | 100/100 logical completions; 144.37 ms initiation p95; 0 extra attempts                   |

The largest workload targets, credentialed live provider tests, full
Prometheus/Grafana deployment, OTLP export and CI were not exercised. The
recovery suite uses controlled lease-loss injection for the new agent cases;
it is not an exhaustive real-process or database crash matrix. Native
provider tool sessions, OCR, automatic retention purge and operator
reconciliation resolution are out of scope for this implementation. The
frontend handoff is ready for integration against the verified mock paths.
The final process and Docker checks found no task-owned API, worker, test
processes or containers. Existing developer resources were preserved.

Reproduce with `pnpm install --frozen-lockfile`, `pnpm db:generate`,
`pnpm test`, `pnpm test:integration`, `pnpm test:coverage`, `pnpm typecheck`,
`pnpm lint`, `pnpm build` and `pnpm format:check`. Use Testcontainers or a
disposable pgvector database for the database suites; never use the
development database. See `docs/frontend-handoff.md` for the live setup.

## Gemini smoke-test preparation — 2026-12-05

- With prior authorization, started the existing PostgreSQL service using its
  existing volume and applied the four additive Part 2 migrations. PostgreSQL
  16.16 and pgvector 0.8.7 are ready; existing rows were not deleted. The
  temporary API passed live and readiness checks.
- Verified the local credential keyring is configured without displaying its
  key material. Added only the Gemini tariff below to the ignored `.env`. The
  user created encrypted Gemini credential
  `9e776550-9213-492d-91aa-370856d2b786` (version 1); API metadata confirms it
  is active and granted to both smoke workflows. The key was not read or
  displayed.
- Created dedicated workspace
  `387ac093-bd9e-44fa-96ed-114bba455ded`, limited to one concurrent run and
  four total runs. AI limits are 8,192 estimated tokens/request, 16,384
  estimated tokens/node, one concurrent reservation, USD 0.005/run and
  USD 0.005/day. The agent has a USD 0.0025 and 4,096-token budget.
- API-validated and published version 2 of both workflows, with all node retry
  limits set to one attempt so authentication, quota and budget failures do
  not trigger repeated provider requests:
  - Text and structured output:
    `de86c1a7-d26f-4caa-8f55-eb85cdc10af2`; version 2 contains two Gemini
    configurations, one plain-text request (48 output tokens maximum) and one
    schema-constrained JSON request (64 maximum).
  - Read-only agent:
    `a3a5cb60-87ed-4c88-a7e0-16f73813cf18`; version 2 contains one Gemini
    configuration, at most two decisions (96 output tokens each), and only
    the `data_path` read tool bound.
- Selected stable `gemini-3.5-flash-lite`. Google's current model page lists
  structured outputs and free-tier input/output as free of charge. The user
  confirmed AI Studio showed Free-tier quota remaining and no paid billing.
  The local tariff is set to the current standard paid equivalent ($0.30 input
  and $2.50 output per million tokens, represented as 300,000 and 2,500,000)
  for conservative AgentFlow estimates.
- API liveness (`status=ok`) and readiness (`status=ready`) passed; readiness
  successfully queried PostgreSQL. The PostgreSQL Compose service is running.
  No pre-existing worker process was detected. A temporary worker started and
  processed the isolated budget-guard run, then was stopped; the user-started
  API and PostgreSQL services were preserved.
- The zero-budget preflight run failed as expected with
  `AI_BUDGET_EXCEEDED` on its first node attempt. Its sibling was cancelled;
  no `ai_usage` row was written, confirming rejection before provider dispatch.
  The workspace budget was restored to USD 0.005/run and USD 0.005/day.
- After final user authorization, the text/structured workflow run
  `ebac0ad7-6ad3-4eaa-8c4c-c04d23365859` succeeded. Plain text was generated,
  and structured output passed runtime validation with `status=ok`. Two
  persistent Gemini usage rows reported 67/6 and 65/28 input/output tokens;
  estimated costs were 36 and 90 micros, respectively.
- The read-only agent run
  `66d88e74-c221-49b9-bef2-4619c863555e` selected and completed its sole
  `read_probe` tool (`data_path`) using one successful Gemini request
  (200/33 input/output tokens; 143 micros estimated cost). The next decision
  was blocked before dispatch with `AI_AGENT_BUDGET_EXCEEDED`; the agent had no
  final answer. The failure occurred on attempt 1 with no retry. In total,
  three Gemini requests were dispatched, estimated at 269 micros ($0.000269)
  by AgentFlow; reservations totalled 1,987 micros. No provider invoice was
  independently queried.
- No embedding or RAG provider call was made. Budget enforcement passed the
  zero-budget pre-dispatch test. The temporary worker was stopped; the
  user-started API and PostgreSQL services were preserved. No full regression
  suite was run; Prettier passed on this progress document.
