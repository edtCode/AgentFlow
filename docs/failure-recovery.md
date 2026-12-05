# Failure handling and recovery

## Retry safety

An `ExecutionError` classifies PERMANENT, RETRYABLE, UNCERTAIN or CANCELLED.
Invalid configuration and credentials are permanent. Safe HTTP 429/5xx and
network failures are retryable; Retry-After seconds or HTTP dates are respected
(capped at one day). The HTTP implementation conservatively retries only GET
or a method explicitly configured with an external idempotency guarantee.
An assertion of `idempotencySupported` must match the provider's real behavior.

Backoff:

```
base = min(maxDelay, initialDelay * multiplier ** (attempt - 1))
delay = min(maxDelay, base * Uniform(1-jitter, 1+jitter))
```

Availability timestamps and attempt records are durable. Exhausted budgets fail
permanently. The stable key hashes `[runId,nodeId,"0"]`; attempt number is not
part of it. Manual re-execution deliberately has a new run and new keys.

## Recovery transaction

Discovery finds expired leases, due WAITING/RETRY_SCHEDULED nodes, deadlines or
cancellation requests in nonterminal runs. For each run:

1. Lock workspace/run and node rows in consistent order.
2. Recheck expiration against PostgreSQL time.
3. Close abandoned attempts with WORKER_LEASE_EXPIRED.
4. Safe operation: retry within budget; unsafe operation: require reconciliation.
5. Resume due timers/retries and invoke the persisted dependency scheduler.
6. Commit all events, outputs and readiness decisions atomically.

Competing recovery processes recheck after locking; the second process sees the
first process's decisions and cannot create an extra attempt or release.

Previously successful nodes are never reset. If A/B succeeded and C was
abandoned, only C is eligible to retry; D waits for C's acknowledged success.
Internal record effects and their operation receipts commit together, so a crash
before node-result acknowledgement reuses the recorded result.

## Unknown external outcome

If POST succeeds remotely and the worker dies before acknowledgement, a newer
worker cannot infer whether the effect happened. With provider idempotency,
replay the original logical key. Without it, mark reconciliation rather than
repeat a possible payment/message.

Fences prohibit old workers from overwriting new results, but cannot undo or
prevent an already submitted external effect. No exactly-once guarantee is made.
Reconciliation resolution tooling is not implemented; an operator investigates
and may explicitly create a new run acknowledging duplicate-side-effect risk.

## Cancellation and shutdown

Cancellation prevents claims and cancels pending/ready/timer/retry work. Active
workers see heartbeat rejection and receive AbortSignal cancellation. HTTP
requests honor cancellation. Database operations verify current ownership under
locks. Arbitrary future executors must cooperate; AbortSignal is not a process
sandbox.

API shutdown stops new connections and waits up to 15 seconds. Workers stop
claiming, abort active requests and await settlement. Forced termination is safe
for durable state: leases expire and recovery classifies side effects. External
effects are never claimed to have been reversed.

Clock assumptions: leases use database time for ownership. Local clocks compute
retry/wake timestamps and deadline checks; deploy with synchronized clocks.
Persistent timers do not depend on process uptime.

## AI checkpoints and uncertain tools

Agent state writes hold the workspace, run and node locks and verify a live
owner/fence. Local writes commit with their tool result. For non-idempotent
GitHub tool writes, an intent is committed before dispatch; an expired lease
with no receipt requires reconciliation even when the agent can normally retry.
Completed model decisions or final results are reused after a restart.
Unreported provider dispatches retain their usage estimate.
