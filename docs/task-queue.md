# PostgreSQL task queue

`node_runs` combines logical state, task availability and lease ownership.
Every consumer polls only when a local concurrency slot is free.

## Claim transaction

1. Select a workspace with eligible tasks and apparent capacity using
   `FOR UPDATE OF w SKIP LOCKED`.
2. **Recheck running-task count in a new statement after acquiring its lock.**
   Under READ COMMITTED, a predicate evaluated before locking may be stale.
3. Select the highest priority available node whose run has capacity and has
   neither cancellation nor an expired deadline.
4. Lock workspace → run → node (node uses `FOR UPDATE SKIP LOCKED`).
5. Transition READY → RUNNING, assign worker UUID, increment attempt and fence,
   set lease expiration using PostgreSQL time, and create the attempt row.
6. Commit. Only then execute external work.

All capacity-changing paths serialize on the workspace row. Running tasks count
against capacity even when their leases expired until recovery settles them:
conservative accounting avoids oversubscription. A workspace lock protects only
short database changes, never an HTTP request or delay.

Claims can return no task under contention even with spare capacity. Bounded
polling retries later. Selection uses workspace UUID order, not strict fairness;
one hot tenant can limit fairness under heavy load. Priority is stored on queue
rows (default zero); Part 1 does not expose a user priority-edit endpoint.

## Completion transaction

Lock workspace/run/node, then verify RUNNING, exact worker UUID/fence and
`lease_until > clock_timestamp()`. The live clock is checked after lock waits,
not the transaction's potentially older start time. If any mismatch occurs,
reject the stale result.
Store bounded output, selected ports, attempt result and state event. Evaluate
persisted dependency decisions and overall status before committing.

Consequently an acknowledged parent result cannot exist without its downstream
decisions. Transaction failure rolls both back. The worker does not reinterpret
a database acknowledgement failure as a permanent executor failure: it leaves
the lease to expire for side-effect-aware recovery.

## Heartbeat

Default lease: 30 seconds; heartbeat: 10 seconds. Renewal is a short conditional
UPDATE requiring matching owner/fence, RUNNING and a still-live lease. It cannot
resurrect an already expired lease. Cancellation, deadlines and fail-fast failure
stop renewal and abort the worker's local signal.

Fencing protects durable database results. It cannot fence a third-party API
which neither accepts the token nor honors the logical idempotency key.

## Capacity and backpressure

Workspace `concurrency` defaults to 20, `maxRuns` to 1,000; owners can change
them through the workspace PATCH endpoint. Graph maxConcurrency defaults to 5
and is bounded at 50. Worker concurrency defaults to 5. The effective limit is
the intersection, enforced across processes under database locks.

Only the worker's polling/heartbeat uses in-memory timers. No task, retry or
workflow delay depends on them for durability. Idle polling defaults to 250 ms.
Recovery/schedules default to a 5-second interval, so due work is eventually,
not precisely-to-the-millisecond, dispatched.

Approval waits count at the active-run level; the node's worker and lease are
cleared. The decision transaction updates the existing unique row to READY.
Recovery observes expiry via `available_at` and uses a separate expiration
transition. Knowledge ingestion claims the same queue and obeys capacity limits.
Same-run events are appended while holding the workspace/run locks, so SSE's
`id > cursor` query cannot miss an earlier event from a concurrent commit
within that run.
