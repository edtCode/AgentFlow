# Implementation ledger

The repository started empty. Local tooling: Node 26.8.1, Git 2.56; no Docker
or globally installed pnpm. Use `npx pnpm@10.24.0` where pnpm is unavailable.

## Plan

1. Foundation: workspace tooling, SQL migration, identity and tenant boundaries.
2. Definitions: validated DAGs, drafts and immutable versions.
3. Vertical slice: strategy registry, durable execution and REST initiation.
4. Distribution: persisted dependency decisions, SKIP LOCKED, concurrency.
5. Reliability: fencing, leases, retries, recovery, cancellation.
6. Triggers: HMAC webhooks and persisted cron.
7. Verification: unit/database tests, deployment, API and handoff documentation.

Verification results and limitations are recorded at the end of implementation.

## Delivered milestones

| Milestone        | Implemented                                                                                                     | Verification                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1 Foundation     | Seven-workspace pnpm layout, strict TypeScript, Prisma/SQL schema, Argon2/JWT/refresh rotation, workspace roles | API authentication, reuse/revocation, tenant and role tests; real migrations; final static checks                                |
| 2 Definitions    | Draft CRUD/archive, O(V+E) graph algorithms, config/reference validation, locked immutable publishing           | 17 graph unit cases, concurrent publication and SQL immutability tests                                                           |
| 3 Vertical slice | Strategy registry, manual/HTTP/transform/condition/database strategies, persistent execution, REST initiation   | Restricted-record execution; shipped conditional JSON executed through REST plus a separate worker                               |
| 4 Distribution   | SKIP LOCKED claims, dependency decisions, fan-out/fan-in, merge, durable delay, distributed capacity            | Concurrent claims/joins/capacity tests; five independent worker processes                                                        |
| 5 Reliability    | Attempts, leases, heartbeats, fences, retries, internal effect receipts, cancellation, recovery                 | Stale completion rejection, expired leases, unsafe outcomes, delay/retry persistence, actual completion rollback fault injection |
| 6 Triggers       | HMAC webhooks, signed timestamps/event IDs, persisted timezone cron, coalescing                                 | Invalid signatures, stale timestamps, replay/conflicts, trigger management and concurrent scheduler tests                        |
| 7 Verification   | Tests, fixtures/seed, Docker/Compose, CI, OpenAPI/Postman, architecture/security/handoff documentation          | Results below; Docker/CI limitations explicitly retained                                                                         |

Checks were expanded incrementally and rerun together at the final gate; the
table does not imply that Docker or every production scenario was exercised.

## Bugs caught and fixed during implementation

- Prisma's initial connection captured an absent DATABASE_URL before container
  setup. The harness now explicitly selects its allocated database.
- A real READ COMMITTED capacity race allowed stale pre-lock predicate results.
  Claims now recheck capacity in a fresh statement after acquiring its lock.
- A successful operation followed by a failed acknowledgement was initially at
  risk of being classified as an executor failure. Persistence failure now
  leaves recovery to apply side-effect safety.
- Refresh generations now serialize by a transaction-scoped family advisory
  lock. The lock's PostgreSQL `void` result is cast to text for Prisma decoding.
- Ownership checks use live database time after lock waits. DNS connections set
  the pinned address family explicitly; HTTP deadlines also cover DNS waits.
- Capacity-limited cron dispatch retains its occurrence without blocking other
  tenants' due schedules. Fingerprints and merged inputs use locale-independent
  ordering.

## Final local verification — 2026-12-04

| Check                                                    | Actual outcome                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pnpm test:coverage` with disposable `TEST_DATABASE_URL` | **77 passed**, 11 test files                                                  |
| Unit / real-database and process cases                   | 52 / 25                                                                       |
| Core engine line / statement coverage                    | **98.84% / 98.84%**                                                           |
| Core engine branch / function coverage                   | **91.77% / 100%**                                                             |
| `pnpm typecheck`                                         | Passed                                                                        |
| `pnpm lint`                                              | Passed                                                                        |
| `pnpm format:check`                                      | Passed                                                                        |
| `pnpm build`                                             | Passed                                                                        |
| `pnpm audit --prod`                                      | No known vulnerabilities reported                                             |
| Prisma generation and SQL migration deployment           | Passed against PostgreSQL 16.11                                               |
| Seed script                                              | Created development workspace and all four validated published example graphs |
| OpenAPI/Postman generation                               | Passed; generated JSON included                                               |

## Follow-up verification — 2026-12-04

Using `npx --yes pnpm@10.24.0` on Node v26.8.1:

| Check                              | Outcome                                      |
| ---------------------------------- | -------------------------------------------- |
| `pnpm format:check`                | Passed                                       |
| `pnpm lint`                        | Passed                                       |
| `pnpm typecheck`                   | Passed                                       |
| `pnpm test`                        | 52 passed across 3 unit test files           |
| `pnpm build`                       | Passed                                       |
| `pnpm audit --prod`                | No known vulnerabilities found               |
| `pnpm docs:generate`               | Passed; generated OpenAPI and Postman output |
| Docker/Compose and Testcontainers  | Not runnable: Docker is unavailable          |
| `TEST_DATABASE_URL`                | Not configured                               |
| Native `pg_isready`/`psql` tooling | Not available on the host PATH               |

The worker-process test launches **five processes**, each with concurrency 2,
against 25 two-node runs (50 tasks). It asserts successful completion, more than
one distinct worker owner, and one attempt per logical node. It does not assert
that every individual process won a claim, and it is not a performance benchmark.

Host: Windows 10.0.26300, Node v26.8.1, AMD Ryzen 5 5500H, 8 logical CPUs,
6,287,331,328 bytes reported system memory. PostgreSQL 16.11 ran as a temporary,
loopback-only native process outside the repository, with no performance tuning.
The project/container target remains Node 22 LTS and PostgreSQL 16.
Native-cluster defaults were max_connections 100, shared_buffers 128 MB,
WIN1252 encoding and Asia/Calcutta server timezone. The intended container test
environment uses PostgreSQL's UTF-8 initialization; multilingual behavior was
not validated on this native cluster. All persisted execution timestamps use
`timestamptz` instants. The temporary database was shut down after verification.

The production dependency audit initially found advisories. Dependencies were
updated, including Zod 4.6.7 and express-rate-limit 8.7.5. Pinned `effect` 3.22.1
and `deepmerge-ts` 8.0.0 overrides patch Prisma 6's CLI transitive dependencies;
generation, migrations and tests passed with these overrides. Review them when
upgrading Prisma. The final audit result is time-specific, not a permanent
security guarantee.

## Docker-enabled verification — 2026-12-04

With pnpm 10.24.0 and Docker/Compose available, the README's local backend setup
was completed on this host (Node v26.8.1):

| Check                                                                                      | Actual outcome                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                                           | Passed; Prisma Client generated                                                                                                                                      |
| Application PostgreSQL 16 Compose service                                                  | Started and healthy on loopback port 5432                                                                                                                            |
| `pnpm db:migrate` / `pnpm db:seed`                                                         | Passed; all three migrations applied and four example workflows seeded                                                                                               |
| `pnpm test:integration` against a separate disposable PostgreSQL 16 container on port 5433 | **25 passed across 8 files**                                                                                                                                         |
| Integration/concurrency/recovery coverage                                                  | API/auth/trigger/engine, queue concurrency, five independent worker processes, and lease recovery/fencing all passed                                                 |
| `pnpm build`                                                                               | Passed                                                                                                                                                               |
| `pnpm dev:api` and `pnpm dev:worker`                                                       | Started; API `/health/ready` returned `{"status":"ready"}`                                                                                                           |
| Live API workflow                                                                          | `examples/workflows/03-conditional.json` completed through REST and the running worker with `SUCCEEDED`; expected `yes` branch succeeded and `no` branch was skipped |

The test command set both `TEST_DATABASE_URL` and `DATABASE_URL` to the isolated
test database; it did not use or truncate the application database. No confirmed
backend defects were found, so no implementation changes were needed. The work
remains Backend Part 1; Backend Part 2 was not started.

## Unverified and unresolved

This section records the Part 1 checkpoint. See the
[Part 2 checkpoint](backend-part-2-progress.md) for current implementation and
verification.

- Full containerized Compose build/startup of the API and worker, automatic
  Testcontainers database allocation, and GitHub Actions remain unverified. The
  local README path was exercised with the Compose PostgreSQL service, separate
  test database, and API/worker started by their pnpm development commands.
- No 10,000-task, 1,000-simultaneously-active-run or latency benchmark was run.
  `scripts/benchmark.ts` supplies a reproducible starting workload.
- Three external-HTTPS example executions require a controlled public mock
  destination and certificate. Only the network-free conditional fixture was
  executed end-to-end here; all four were validated and seeded.
- Rate limiting is per API process; no database RLS, secret vault, automated
  reconciliation resolution, retention policy or exhaustive fault/security
  campaign is claimed.
- REST storage-row naming is documented but not completely normalized. Offset
  lists and UUID-ordered workspace claiming do not provide snapshot pagination
  or strict tenant fairness.
- No AI, approval, RAG, SSE or frontend implementation was added. Part 2
  extension contracts and migration requirements are documented separately.
