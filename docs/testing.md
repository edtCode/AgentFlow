# Verification and test operations

## Commands

```bash
pnpm test                      # pure algorithm/config/HTTP-boundary unit tests
pnpm test:integration          # API, real PostgreSQL locking/recovery, child workers
pnpm test:coverage             # combined suite, 80% core thresholds
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm audit --prod
```

By default the database harness starts PostgreSQL 16 with pgvector using Testcontainers.
Alternatively set `TEST_DATABASE_URL` to a **dedicated disposable** database.
The harness migrates that database, then truncates application tables between
tests. Files are deliberately not parallelized because they share one database.
Concurrency tests themselves issue genuinely concurrent transactions and spawn
independent processes. They never mock PostgreSQL locks or queue state.

The harness configures the Prisma client after container port allocation.
Recovery tests move persisted timestamps to deterministic past instants;
they do not wait 30 seconds or replace locking with fake in-memory behavior.
HTTP unit tests inject mocked DNS/HTTPS responses to test classification and
pinning without public API dependencies. Those tests are not a TLS penetration
test or proof of live DNS-rebinding protection against every network stack.

## Coverage

Core coverage is scoped to `packages/workflow-engine/src/**/*.ts`; AI engine
coverage is measured separately. Combined unit and
real-database tests are required for meaningful scheduler/queue coverage.
Enforced thresholds: 80% lines, statements, branches and functions. Integration
executors, authentication, worker process code and REST routes are **not**
included in that core percentage.

Assertions cover graph errors, reachability, conditional paths/merge policies,
transition guards, backoff, stable keys, variable safety, SSRF policy, refresh
rotation/reuse, role limits, tenant isolation, version immutability, real queue
claims/capacity, concurrent joins, fenced results, recovery, durable delays,
retry budgets, uncertain side effects, cron deduplication and webhook replay.
Fault injection also fails downstream event insertion during actual completion
to check result/readiness rollback together.

## Actual verification record

Initial local results are recorded in `docs/progress.md`. Subsequent
Docker-enabled verification on 2026-12-04 is recorded there as well: the README
local startup path was exercised, and all 25 integration, concurrency and
recovery tests passed against a separate disposable PostgreSQL 16 container
using `TEST_DATABASE_URL`. The live API and worker also completed the shipped
conditional example through REST.

The separate test database is never the Compose application database; the
integration harness truncates its configured database between tests. Full
containerized API/worker Compose startup, Testcontainers auto-allocation and CI
remain unverified. The intended production/container runtime remains Node 22
LTS; the host used for these checks runs Node 26.8.1.

## Performance

```bash
docker compose up --build --scale worker=5
# Set ACCESS_TOKEN, WORKSPACE_ID, WORKER_COUNT=5 in the shell:
pnpm benchmark
```

The script defaults to 20 runs with 5 tasks each. It records workload,
worker count supplied by the operator, OS/CPU/memory/Node and initiation p95
client latency after checking every history page completes. Capture PostgreSQL
`SHOW ALL`, API/worker settings and deployment hardware separately. The client
cannot verify the actual number of worker replicas from an environment label.
Active concurrency depends on service rate; merely initiating 1,000 runs does
not prove 1,000 were simultaneously active.

### Measured Part 2 smoke benchmark — 2026-12-05

Windows, AMD Ryzen 5 5500H (8 logical cores, 6,287,331,328 bytes reported
RAM), Node 22.23.5, PostgreSQL 16 in a disposable pgvector container. One
separate worker, concurrency 2, 50 ms polling, 20 runs × 5 nodes and four
concurrent initiation requests. Stopwatch starts immediately before initiating
the 20 runs; completion is timed at the first history polling observation
where all runs are terminal.

| Metric                               | Result    |
| ------------------------------------ | --------- |
| HTTP initiation p95                  | 144.37 ms |
| Observed total completion time       | 4.79 s    |
| Logical task completions per second  | 20.86     |
| Verified logical task completions    | 100/100   |
| Extra attempts / unsuccessful runs   | 0 / 0     |
| Active runs sampled after initiation | 20        |

The smoke does not extrapolate to 10,000 tasks or 1,000 simultaneous runs.
Five workers were exercised in the regression suite, separately from this
benchmark. Database lock contention and large-workload latency remain unmeasured.

## Part 2 evaluation

`pnpm evaluate:ai` runs 58 labeled cases: 12 intent, 10 invoice extraction,
10 retrieval, 6 tool contracts, 10 invalid/unauthorized argument cases and 10
pricing cases. Classification and extraction responses are scripted under the
mock; their scores measure schema/contract behavior, not model quality. The
database tests exercise agent completion, approval and citation integrity
separately. See [Part 2 progress](backend-part-2-progress.md) for measured results.

Optional real evaluation runs the classification and extraction cases through
an explicitly dedicated, credential-granted workflow in a budgeted workspace.
It replaces that workflow's draft and publishes a new version. For example,
after setting `ACCESS_TOKEN` and `WORKSPACE_ID`:

```powershell
$env:AI_EVAL_WORKFLOW_ID = '<dedicated evaluation workflow UUID>'
$env:AI_EVAL_CREDENTIAL_ID = '<credential UUID granted to that workflow>'
$env:AI_EVAL_CREDENTIAL_VERSION = '1'
$env:AI_EVAL_PROVIDER = 'openai'
$env:AI_EVAL_MODEL = '<configured supported model>'
$env:AI_EVAL_MAX_CASES = '4'
$env:AI_EVAL_BUDGET_MICROS = '100000'
pnpm evaluate:ai --real
```

Set the dedicated workspace's daily cap at or below the evaluation cap and a
nonzero per-run cap first. The runner refuses to start without the explicit
budget and model settings. It sends no real requests without `--real`.

## Known verification gaps

Not all route permutations, adversarial nested graphs, TLS behavior, repeated
hard process kills, real database restarts, transactional-network failures,
clock skew and third-party idempotency guarantees are exhaustively tested.
The provided external-HTTPS examples need a controlled public mock deployment;
the shipped network-free conditional example is exercised through REST and a
separate worker. High coverage does not remove these limitations.
