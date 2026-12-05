# State machines

Canonical guards: `packages/workflow-engine/src/state-machine/index.ts`.
Every orchestration status change uses the guard and writes an event in the
same transaction. SQL CHECK constraints prevent unknown status values.
The application database role remains trusted; SQL constraints do not reproduce
the entire transition matrix.

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> READY
  PENDING --> SKIPPED
  READY --> RUNNING
  RUNNING --> SUCCEEDED
  RUNNING --> RETRY_SCHEDULED
  RETRY_SCHEDULED --> READY
  RUNNING --> WAITING
  WAITING --> SUCCEEDED
  WAITING --> READY
  RUNNING --> FAILED
  RUNNING --> REQUIRES_RECONCILIATION
```

Additional transitions:

- WAITING → READY only for an authorized, approved continuation; delay timers
  retain WAITING → SUCCEEDED. Rejection and expiration fail an approval wait.
- PENDING/READY/WAITING/RETRY_SCHEDULED → CANCELLED or FAILED.
- RUNNING → CANCELLED only after the active attempt settles.
- RUNNING → FAILED when permanent or retry budget exhausted.
- RUNNING → REQUIRES_RECONCILIATION when the external outcome is uncertain.

Terminal node states: SUCCEEDED, FAILED, SKIPPED, CANCELLED,
REQUIRES_RECONCILIATION. Terminal states cannot return to execution.

Run states begin QUEUED and may become RUNNING or WAITING. Any nonterminal run
can transition to SUCCEEDED, FAILED, CANCELLED or REQUIRES_RECONCILIATION.
RUNNING and WAITING may alternate. Final precedence:

1. Any uncertain node → REQUIRES_RECONCILIATION.
2. Otherwise any failed node → FAILED.
3. Otherwise requested cancellation or any cancelled node → CANCELLED.
4. Otherwise all decisions terminal → SUCCEEDED.

Cancellation is first recorded as intent, not immediately reported as terminal.
Active operations must settle or be recovered. Automatic retry stays in the
same run. Manual retry creates a new linked run and requires explicit
`acknowledgeSideEffects: true`.
