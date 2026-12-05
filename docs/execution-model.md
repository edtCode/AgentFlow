# Execution model

## Definition and validation

Schema version 1 contains nodes, port-labelled edges and settings. Position
metadata is stored but never executed. Exactly one trigger must be the unique
root; every node must be reachable. Kahn's algorithm rejects cycles. Node
configurations are validated through the registry on publication and again
after runtime reference resolution.

Publishing locks the workspace then workflow, validates the locked draft,
inserts version N+1 and updates the pointer atomically. A database trigger
prevents mutation of published JSON. Execution references the version ID, not a
mutable workflow draft.

## Data passing

- Trigger nodes output the original bounded JSON input.
- One active immediate parent: input is that parent's output.
- Multiple active immediate parents: input is an object keyed by parent node ID.
- Merge orders inputs lexicographically by node ID, independent of completion.
- `{{trigger.input.customerId}}` and `{{nodes.http_1.output.title}}` are **whole
  value** references, not string interpolation. Their JSON type is preserved.
- Node references must be upstream at publication. Runtime scope contains only
  successful ancestors. Missing fields resolve to `null`; transform mappings
  can supply defaults. Configurations are validated again after resolution.
- Paths are dot-separated own-property paths (`$.field`, `$.items.0.id`).
  Prototype keys, excessive nesting, arbitrary expressions and JavaScript code
  are rejected. JSON paths do not support wildcards or scripts.

Input/output defaults: 256 KiB, depth 32, at most 20,000 inspected JSON entries.
HTTP response parsing has an additional byte cap. Request bodies are capped
at 256 KiB independently of lower configured output limits.

## Branch decisions

A parent must have a terminal decision before its dependent can be released.
SUCCEEDED parent edges are active only when their source port is selected.
SKIPPED parent paths are inactive. FAILED, CANCELLED and reconciliation parents
are unsuccessful dependencies, not inactive edges.

Normal nodes wait for all decisions, require all active dependencies to succeed,
and skip when there is no active path. Skipping propagates topologically in the
same transaction as the parent result.

`ALL_SUCCESS` merges require every declared incoming edge to have succeeded on
its selected port; otherwise they skip. `ALL_ACTIVE_SUCCESS` waits for every
decision, ignores inactive paths, requires all active dependencies to succeed,
and skips when none remain. A skipped merge does not turn a failed workflow
into success: overall status still considers failed nodes.

## Policies

`fail_fast`: after failure/reconciliation, cancel all not-running nodes and stop
new claims; active nodes receive cooperative abort through heartbeat rejection.
They must settle or expire before the run becomes terminal.

`continue_independent`: independent branches continue; dependent nodes whose
active prerequisites failed are skipped. The final run is FAILED if any node
failed, or REQUIRES_RECONCILIATION if any outcome remains uncertain.

## Time and suspension

Delay executors return `NodeResult.resumeAt`. Completion stores output and
WAITING plus the wake time, releases the worker, and commits. Recovery turns
due timers into success and releases dependents atomically. Approval suspensions
use `waiting_kind=APPROVAL` and a durable action instead. Approving an eligible
action transitions its node to READY; the replacement worker revalidates and
resumes. Rejection/expiration fails the waiting node.

Retries use RETRY_SCHEDULED with a persisted timestamp, then READY on recovery.
They are new attempts of the same logical invocation, not new node runs.

Overall workflow status is derived in the scheduler after every completion or
recovery. WAITING indicates no runnable/active task but unfinished timers or
dependencies. Run deadlines stop scheduling and settle remaining tasks; active
external work may remain uncertain until its lease expires.

An AI agent runs a bounded series of steps inside the node. Its decisions,
tool results and remaining limits live in PostgreSQL. Approvals break execution
between steps, leaving no active promise or worker lease. Human waiting uses
the overall workflow deadline but does not accrue agent active time.
