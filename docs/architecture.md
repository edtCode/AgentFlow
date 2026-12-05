# Architecture

```mermaid
flowchart LR
  Client --> API[Express API]
  Webhook --> API
  API --> PG[(PostgreSQL)]
  W1[Worker process 1] <--> PG
  W2[Worker process 2..N] <--> PG
  W1 --> Registry[Executor registry]
  Registry --> HTTPS[Allowlisted HTTPS]
  Registry --> Records[Workspace records]
```

## Boundaries

`apps/api` authenticates and authorizes resources, validates requests and commits
commands. `workflow-engine` owns graph correctness, persistent states, queue
claiming, scheduling, retries and recovery. `integrations` registers strategies;
the engine never invokes HTTP or SQL-record business logic directly.
`database` supplies a Prisma client and explicit transaction helper. `shared`
holds Zod contracts, limits, errors and structured logging.

Applications are independent processes, not independently owned microservices.
They deploy from one image and communicate only through PostgreSQL. Source
imports are relative across pnpm workspaces; the root build emits one coherent
`dist` tree. Packages are private source boundaries, not separately published
npm libraries. This deliberately avoids a package bundling layer for Part 1.

## Command sequence

```mermaid
sequenceDiagram
 participant C as Client
 participant A as API
 participant P as PostgreSQL
 participant W as Worker
 C->>A: Execute published version + Idempotency-Key
 A->>P: Lock workspace; create run/nodes/events
 P-->>A: Commit
 A-->>C: 202 + run ID
 W->>P: Claim + attempt + lease + fence (transaction)
 P-->>W: Immutable definition and task
 W->>W: Execute strategy outside transaction
 W->>P: Verify live ownership; output + downstream decisions
 P-->>W: Atomic commit
```

## Design decisions

- A relational queue lets output acknowledgement and dependency release commit
  atomically. No broker/database dual-write or outbox relay is necessary.
- Each logical node has one persistent queue row; attempts have separate rows.
  Queue uniqueness is enforced by `(run_id,node_id)`.
- Tenant-composite foreign keys prevent accidental cross-workspace run/version/
  node/event associations even if an application query is wrong.
- Workspace capacity is serialized with row locks. Long operations never hold
  those locks. This trades per-tenant scheduling throughput for straightforward
  correctness. Workspaces are selected with `SKIP LOCKED`.
- Definitions are immutable snapshots. A run cannot observe draft edits.
- Delivery is at least once. External side effects need service-level
  idempotency or reconciliation, not a marketing promise of exactly once.

## Algorithm complexity

Graph construction, degree computation, Kahn ordering and reachability are
O(V+E) time and O(V+E) space. Array indices are used instead of `shift`.
Publication computes ancestors for each node to validate references; worst-case
O(V(V+E)). The bounded initial scheduler also rebuilds dependency maps for
eligibility checks, giving O(V(V+E)) worst-case per settlement. Persisted states
are authoritative; topological order only propagates decisions in one pass.
Optimize these bounded scans only after profiling; do not replace transactional
state with an in-memory traversal.

## Future broker integration

If measured queue contention justifies Redis/BullMQ or another broker, retain
PostgreSQL as the execution authority. Add a transactional outbox, publish task
notifications, and treat duplicate broker delivery as a hint to claim/fence the
database row. Never acknowledge external queue delivery as proof of a committed
node result. Benchmark transaction latency, workspace fairness and database
capacity before adding infrastructure.

## Part 2 extensions

`packages/ai-engine` contains provider adapters, usage reservations, retrieval
and bounded agent execution; `integrations` composes these into the same node
registry as Part 1. Agents authorize fixed tool capabilities and persist
checkpoints. PostgreSQL still owns scheduling. A knowledge upload starts a
normal run; SSE replays persisted events with a cursor. See
[AI operations](ai-operations.md) for credentials, pricing and deployment.
