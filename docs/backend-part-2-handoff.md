# Backend Part 2 handoff

## Preserve these contracts

1. Graph schema version 1 is frontend-neutral JSON: node IDs/types/config/position,
   labelled edges and execution settings. Add schema migrations explicitly;
   never reinterpret a historical published graph with new semantics.
2. `NodeExecutor<C>` validates configuration, executes bounded JSON with an
   `ExecutionContext`, returns `NodeResult`, declares retry safety and metadata.
   Register a new strategy in the composition root, not scheduler switch cases.
3. Context carries tenant/workflow/version/run/node IDs, attempt/fence/worker,
   stable logical key, cancellation signal, deadline, scoped logger, immediate
   successful dependency outputs and trigger input. Authorized upstream
   references are constructed by the engine.
4. PostgreSQL is authoritative. Claims/results/leases are conditional and
   downstream scheduling is part of result acknowledgement.
5. Automatic retries reuse logical node identity. Manual workflow re-execution
   creates a new run and new external keys, explicitly acknowledging risks.
6. Terminal rows are not reset. Schema evolution must preserve events, outputs,
   version references and tenant-composite foreign keys.

## Add an integration

Implement `NodeExecutor<Config>` with a bounded Zod schema. Validate configuration
at publication and runtime. Return JSON only, optional selected ports, metadata
and timer `resumeAt`. Implement conservative `safeToRetry` based on real provider
guarantees. Register the strategy in `createRegistry` (or extract an application
composition root when multiple provider adapters justify it). Add configuration,
data-flow, cancellation, retry and cross-tenant tests.

The current metadata includes config JSON Schema, ports and generic JSON I/O.
Add versioned input/output schemas and credential-field descriptors for the
visual editor rather than coupling execution to React Flow.

## Proposed extension boundaries (not implemented)

| Capability            | Integration point and required work                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| LLM adapters          | Provider interface outside core, injected into llm executor; deadline, usage, cancellation and provider-specific retry   |
| AI agents/tools       | Tool registry authorizes tenant-scoped capabilities; never give arbitrary database/network/client access through context |
| Credential resolution | Scoped opaque credential reference; encryption with key versioning; resolve just-in-time, redact completely              |
| Usage tracking        | Attempt-correlated cost/token records; transactional finalization and duplicate accounting rules                         |
| Agent state/memory    | Tenant/version/run scoped durable agent checkpoints; explicit schema and retention                                       |
| Approval              | Generic persistent suspension/resumption with authenticated actor, single-use resume token and event                     |
| SSE                   | Read existing event cursor history and publish after commit; reconnect by cursor, tenant auth, bounded buffers           |
| External DB           | Capability-scoped connector replacing restricted-record adapter, outbound network policy, no arbitrary platform SQL      |
| RAG/vector            | New ingestion/document/chunk/vector migrations; pgvector extension only when actually used                               |
| Sub-workflows         | New explicit invocation identity and version pinning, recursion/depth limits, cancellation propagation                   |

## Suspension migration expectations

`NodeResult.resumeAt` currently means a durable **timer**, automatically completed
when due. Do not use it to simulate approval. Add explicit suspension kind,
opaque continuation payload schema/version, authorized resume command and
deduplicated resume receipt. Separate resource WAITING from lease ownership:
no worker lease remains active while suspended. Update transition guards,
recovery discovery, cancellation and dependency eligibility tests together.

Human decisions and agent continuations must preserve the logical invocation
key or deliberately introduce a documented `logicalInvocationId` for multiple
tool invocations. Current keys use logical invocation `"0"` because DAG nodes run
once per workflow run. Loops/dynamic expansion require a genuine identity-model
extension, not removal of `(run_id,node_id)` uniqueness.

## Database migration rules

Use additive Prisma + reviewed SQL migrations. Keep composite tenant FKs and
partial queue indexes, immutable-version trigger and CHECK constraints. Deploy
new schema before workers depending on it; mixed worker versions need compatible
graph/executor versions. Retain old executors while their published graphs exist.
Do not run `db push` or update published definitions in place.

Use one lock order: workspace → run → node (and workspace before trigger).
Fresh capacity checks must happen **after** acquiring workspace locks. Ownership
checks use a matching live lease/fence; prefer PostgreSQL `clock_timestamp()`
after lock waits, not transaction-start time. Never do an external provider call
inside a database transaction.

## Remaining production engineering

- Global/gateway rate limiting, TLS/proxy deployment policy and narrowed DB roles.
- Credential vault, sensitive-data policy, retention/cleanup and backup drills.
- Explicit reconciliation decision APIs and operator audit trails.
- Versioned typed REST DTOs (current raw storage rows use snake_case), stronger
  business output schemas and exhaustive generated response documentation.
- Additional HTTP/TLS/DNS adversarial tests and independent security review.
- Strict tenant fairness, indexed/cached capacity accounting if profiling warrants.
- Broader process-kill fault injection, network partitions, database restart and
  backup/restore tests; Testcontainers/Docker build verification on Docker host.
- Full performance study: 10k tasks/1k simultaneous runs, initiation p95,
  connection pool sizing, five-plus processes and database resource saturation.
- Part 2 AI features listed above; none are represented by fake routes or tables.

See [testing](testing.md) for actual verification and unverified targets.
