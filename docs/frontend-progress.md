# Frontend progress

Baseline: clean `feat/frontend` at `d1abe60`, following backend tag `v0.2.1`.

| Milestone     | Next deliverable                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1. Foundation | Web package, generated REST types, memory-only rotation, role-aware workspace shell and settings implemented         |
| 2. Workflows  | Registry-backed draft editor, history, immutable versions, template import and trigger management implemented        |
| 3. Executions | Run pages, authenticated SSE replay, snapshot reconciliation and supported actions implemented                       |
| 4. Operations | Approval inbox, credential vault, agent configuration, document ingestion/search and integration catalog implemented |
| 5. Product    | Overview, analytics, budgets, public landing, responsive themes and CI implemented and verified                      |

## Implementation notes

- `apps/web/src/lib/api.ts` derives operations from generated OpenAPI types. The
  draft adapter widens the historical Part 1 node enum to the live registry.
- `apps/web/src/features/graph.ts` keeps a bounded editor history and projects
  canvas changes into schema-version-1 JSON. Save checks for a changed draft
  before issuing PUT; the API does not provide an atomic compare-and-swap.
- `apps/web/src/lib/sse.ts` parses authenticated fetch frames, keeps decimal IDs
  as strings and reconciles run and node queries with stored snapshots.
- Agent tool lists, approval digests, policy, credential authorization and
  ingestion are read or changed through the existing backend. The frontend
  displays UTC daily committed-or-reserved cost as a combined amount because
  the policy endpoint does not split it.
- Added React, Vite, Tailwind and shadcn-style primitives, React Router,
  TanStack Query, Zustand, React Flow, React Hook Form, Zod, Recharts, Lucide,
  OpenAPI generation, Vitest, React Testing Library and Playwright.

## Verification

- Frontend TypeScript, ESLint, production build and OpenAPI regeneration passed.
  Repository formatting, lint, TypeScript compilation and 60 backend unit
  tests passed. Backend runtime and migration sources did not change.
- 11 frontend unit/component checks passed.
- Windows locked the existing API's Prisma engine during root postinstall.
  A frozen-lockfile install with `--ignore-scripts` passed using the existing
  generated Prisma client. The running API and development database were kept.
- All three Playwright scenarios passed against a production preview using Edge
  and a disposable pgvector database, API and worker. The browser tests cover
  registration, publication, bearer SSE, approval, mock retrieval,
  analytics/budget, credential masking, workspace switching, viewer permission
  and responsive layouts. No browser API responses were mocked.
- Support, GitHub code review and invoice processing all completed with
  `SUCCEEDED` in separate isolated CLI demo runs with synthetic data and mocks.
- Checked representative dark/light surface text and primary-button contrast;
  measured ratios were at least 5.84:1. Inspected desktop/mobile landing,
  the dark editor and the light overview.
- Confirmed the test API, worker, preview and disposable database containers
  stopped. The existing API process and development PostgreSQL service remain.

## Contract limits and next verification

- An archived workflow's version endpoint returns 404. Its persisted runs,
  nodes, attempts and events remain inspectable without the original canvas.
- Ownership is checked by the API; editor stale-draft detection is a preflight,
  without server compare-and-swap. UTC budget use is combined per the API.
- Next: verify production TLS/proxy setup, real embeddings/RAG and external
  integrations, crash and restart scenarios, load, and deployed monitoring.
