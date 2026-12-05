# Backend Part 2 independent review

Reviewed 2026-12-05 against baseline `424c8e7`. The Part 2 implementation was
present as uncommitted worktree changes. No real provider requests were made,
and no existing development database was used or modified.

## Outcome

- No confirmed backend correctness defect, data-loss issue, or exploitable
  security vulnerability was found in the reviewed paths.
- The frontend handoff omitted the workspace prefix from the agent tools and
  agent detail routes; corrected in `frontend-handoff.md`.
- The package engine range said `>=22`, but the PDF dependency requires
  `>=22.13` and the handoff documents `22.15+`. Updated `package.json` to
  `>=22.15` so installation metadata matches the documented runtime floor.
- No backend implementation code was changed.

## Review evidence and limits

- Credential encryption uses AES-GCM with scope/version/grant associated data;
  resolution filters by workspace, workflow, kind, version and revocation.
  Reservation and revocation paths acquire the workspace lock before their
  authorization/accounting changes.
- Agent checkpoint, exact-action approval, cancellation, stale-fence,
  external-write reconciliation, RAG tenant/deletion fencing and SSE replay
  paths were inspected. Current event writers serialize through the workspace
  lock before allocating event IDs, preventing sequence-ID commit inversion
  among these writers.
- Real PostgreSQL integration tests exercise durable state. External provider
  behavior in those tests is represented by mocked `fetch` responses; tests
  do not prove live-provider idempotency, rate-limit, or request semantics.
- The selected integration suites applied the migrations to fresh, disposable
  pgvector PostgreSQL databases. The Part 1-to-Part 2 upgrade and pgvector
  `0.8.7` result are recorded in `backend-part-2-progress.md`; that upgrade
  procedure was not rerun during this review.
- Node 22.23.5 API/worker smoke verification is recorded in the progress
  document and was not repeated here; the review host runs Node 26.8.1.
- No testcontainers-labeled containers remained after the test run. Existing
  developer services were left untouched.

## Verification run for this review

| Command                                                                                                         | Result                                                      |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `pnpm exec vitest run tests/integration/ai.test.ts tests/integration/knowledge-agents.test.ts`                  | 2 files, 13 tests passed; isolated Testcontainers databases |
| `pnpm exec vitest run tests/unit/credentials-usage.test.ts tests/unit/documents.test.ts tests/unit/llm.test.ts` | 3 files, 8 tests passed                                     |
| `pnpm typecheck`                                                                                                | Passed                                                      |

These are targeted checks, not a rerun of coverage, benchmark, or full-suite
verification. The integration cases cover credentials and reservations,
approval/cancellation races, agent checkpoint recovery, uncertain external
dispatch, RAG deletion/tenant fencing, and SSE replay. The SSE test verifies
replay against history but does not independently stress concurrent event
transactions; the ordering guarantee was verified by tracing all current event
write call sites to the workspace-locked transaction paths.

## Remaining verification risks

- Live OpenAI/Gemini, GitHub, Slack, Resend, external PostgreSQL and
  credentialed-HTTP behavior still requires provider-controlled contract
  verification without production credentials.
- Provider idempotency guarantees/retention windows and ambiguous real network
  failures remain outside the mocked tests.
- Process-kill timing, database restart/network-partition recovery, SSE load and
  full monitoring deployment remain unverified here, as recorded in the
  progress and testing documents.
- Frontend integration is ready against the documented mock paths and API
  contracts; real-provider workflows should remain gated on provider
  verification.
