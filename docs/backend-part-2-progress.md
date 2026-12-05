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
