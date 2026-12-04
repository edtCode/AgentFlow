# Database design

Prisma models describe every application table. SQL migrations additionally own
CHECK constraints, partial indexes, composite foreign keys and immutable-version
triggers. Use `prisma migrate deploy`; **do not use `db push`** as a substitute:
it does not represent all SQL-only invariants.

```mermaid
erDiagram
  users ||--o{ refresh_sessions : owns
  users ||--o{ workspace_members : joins
  workspaces ||--o{ workspace_members : contains
  workspaces ||--o{ workflows : contains
  workflows ||--o{ workflow_versions : publishes
  workflow_versions ||--o{ workflow_runs : snapshots
  workflow_versions ||--o{ triggers : starts
  workflow_runs ||--o{ node_runs : contains
  node_runs ||--o{ task_attempts : attempts
  node_runs ||--o| record_operations : deduplicates
  workflow_runs ||--o{ execution_events : emits
  workflow_runs ||--o{ idempotency_records : identifies
  triggers ||--o{ webhook_receipts : deduplicates
  workflow_runs ||--o{ webhook_receipts : initiates
  workspaces ||--o{ workflow_records : stores
  workspaces ||--o{ audit_logs : audits
```

| Table               | Purpose / invariant                                                           |
| ------------------- | ----------------------------------------------------------------------------- |
| users               | Normalized unique email and Argon2id password hash                            |
| refresh_sessions    | SHA-256 opaque-token digest, family, expiration, revocation                   |
| workspaces          | Tenant capacity row; active-run and running-task limits                       |
| workspace_members   | Unique workspace/user pair, constrained role                                  |
| workflows           | Mutable draft, archival time, latest published number                         |
| workflow_versions   | Immutable JSONB graph, unique workflow/version                                |
| triggers            | Version-pinned enabled webhook or timezone-aware cron                         |
| workflow_runs       | Version/input snapshot, deadline, cancellation, parent re-execution           |
| node_runs           | Logical invocation and durable queue row; unique run/node                     |
| task_attempts       | Worker, attempt, fence, start/end/duration, classified error/retry time       |
| execution_events    | Append-only application event history, bigint ordered cursor                  |
| idempotency_records | Tenant/key uniqueness and canonical request fingerprint                       |
| webhook_receipts    | Trigger/event uniqueness and payload fingerprint                              |
| audit_logs          | Membership changes and workflow publications; not a complete compliance audit |
| workflow_records    | Restricted tenant/key JSONB record store                                      |
| record_operations   | Additional internal-effect receipt keyed by logical node run                  |

UUIDs identify business entities; event/audit bigint IDs are sequence cursors.
Timestamps are `timestamptz` (UTC instants), JSON data uses JSONB. Parent-run
references retain explicit manual re-execution lineage.

## Indexes

| Index                            | Query                                                           |
| -------------------------------- | --------------------------------------------------------------- |
| refresh_family                   | Revoke all descendants on refresh-token reuse                   |
| member_user                      | List a user's accessible tenants                                |
| workflow_listing                 | Tenant workflow history ordered by creation/id                  |
| run_history / run_workflow       | Workspace or workflow run history                               |
| node_runs(run_id,node_id) unique | Logical lookup; duplicate scheduling prevention                 |
| queue_ready partial              | READY priority descending, availability ascending, ID tie-break |
| queue_expired partial            | RUNNING lease expiration and recovery                           |
| queue_timers partial             | WAITING/RETRY_SCHEDULED availability                            |
| event_cursor                     | Per-run `id > cursor` history                                   |
| trigger_due partial              | Enabled schedule occurrence processing                          |
| audit_workspace                  | Workspace audit history                                         |

Composite foreign keys enforce workspace consistency along workflow → version →
run → node/event. Attempts and internal-effect receipts inherit workspace via
their node run; receipts also include a tenant-composite FK. Webhook receipts
inherit tenant through trigger/run creation in one authorized transaction.
The database role itself is trusted: no PostgreSQL RLS policy is installed.

Draft archival preserves all historical versions and executions. Published
versions reject UPDATE/DELETE at database level, including direct SQL.
Executions and receipts are not currently garbage-collected. Plan a documented,
tenant-aware retention policy before high-volume deployment.

Capacity counters are derived under workspace locks rather than cached counters
that can drift after a crash. Status-filtered capacity scans may need additional
partial indexes and counters after workload profiling.
