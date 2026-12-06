# AgentFlow frontend polish

## Design system

The landing page opens with an interactive support-routing graph. Its synthetic
request starts at a trigger, passes through classification and a conditional
branch, retrieves policy context, and pauses for approval before a mock send.
The demonstration is user-started, replayable, and runs entirely in the browser.

The authenticated app uses a quieter version of the same system. The design
tokens in `apps/web/src/styles.css` define dark and light surfaces, indigo actions
and focus, semantic statuses, and separate colors for trigger, AI, logic,
knowledge, integration, approval, and data nodes. The existing Inter and
JetBrains Mono fonts remain self-hosted. Shared controls and empty states are in
`apps/web/src/components/ui.tsx`; graph categories are in
`apps/web/src/components/node-style.ts`.

Motion uses 150 ms control feedback, 180 ms menus, 270 ms page and dialog
entrances, and a 450 ms landing reveal. Reduced motion suppresses decorative
CSS movement and Motion entrances. The workflow editor and live graph retain
React Flow. A run edge animates only when the persisted source succeeded on that
edge's port and the persisted target is running. Landing and authentication
load independently, so opening a workspace does not load the landing animation
library. React Flow and Recharts remain in route-specific chunks.

## Product changes

- Workspace, theme, account, and workflow action menus use Radix keyboard
  navigation. Desktop navigation collapses to icons; mobile navigation has a
  dedicated toggle, Escape handling, and focus restoration.
- Empty workspaces get a short onboarding checklist and a direct link to
  **Conditional routing**. Import it, publish a version, select **Execute**,
  and choose **Use synthetic example input**. The user starts the run
  explicitly. Populated workspaces show recent runs, outcomes, approvals, and
  today's committed or reserved AI budget.
- Workflow rows expose draft and published states, published versions, name
  search, creation-date sort, and a contextual route to execution history.
  The editor adds categorized nodes, branch styling, a searchable library,
  node actions, a draft indicator, and validation near the canvas.
- Run details show an execution timeline, node outputs and errors, attempt
  durations, and the existing live connection and run controls. Analytics
  displays a distribution of terminal outcomes and the existing duration,
  node, model, token, cost, and workflow aggregates. No time series is inferred
  from aggregate counts.
- Templates show thumbnails of their actual graph topology. Approvals put the
  action, deadline, and decision consequences together. Knowledge, documents,
  integrations, credential management, authentication, and settings share the
  updated forms, statuses, menus, and panel styles.

## Dependencies

| Package                                | Purpose                                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `motion@12.23.26`                      | Reduced-motion-aware landing viewport reveals using `LazyMotion` and `domAnimation`. CSS covers control, status, and editor motion. |
| `@radix-ui/react-dropdown-menu@2.1.16` | Accessible menu and radio-item patterns, including focus and keyboard behavior, alongside the existing Radix dialogs.               |

## Screenshots and verification

Public before/after captures are in
`%LOCALAPPDATA%\Temp\opencode\agentflow-polish`:

- `before-landing-{desktop,mobile}.png` and `before-login-{desktop,mobile}.png`
- `after-landing-{desktop,mobile}-{dark,light}.png` and
  `after-login-{desktop,mobile}-{dark,light}.png`

Playwright saves captures under `apps/web/test-results/` per scenario. Copies
from the verification runs are in
`%LOCALAPPDATA%\Temp\opencode\agentflow-polish\playwright`, so reruns do not
overwrite the complete set. Screens reviewed include empty and populated
Overview, Workflows, the editor, run details, Analytics, Templates, Approvals,
Knowledge bases, documents, and Credentials.

The browser suite uses Edge and a disposable PostgreSQL database, API, and
worker. It covers approval over authenticated SSE, knowledge ingestion,
credential masking, viewer access, theme and workspace menus, and the on-demand
conditional branch. The landing demo test verifies that running and approving
the simulation issues no API requests. The fixtures use no real AI providers
or external write operations.

- `pnpm test:web`: 11 tests passed.
- `pnpm test:e2e` with Edge: all four scenarios passed across the final targeted
  runs (three scenarios, then the full-stack editor and approval scenario).
  A prior combined pass hit a Prisma 500 during isolated workspace setup; the
  affected scenario passed on rerun.
- `pnpm typecheck:web`, `pnpm lint:web`, and `pnpm format:check`: passed.
- `pnpm build:web`: production build passed. Rollup reported non-blocking
  annotation warnings in the existing Zod dependency.

Representative text and primary-button contrast measured **5.74:1 or higher**
across both themes. The public landing and sign-in screens fit 1440 × 960 and
390 × 844. The design detector flagged the existing Inter typeface; it was
retained for continuity with the authenticated app.

## Limits

- The graph remains read-only below 900 px, and archived runs can lack their
  immutable workflow canvas. Persisted node details and events remain usable.
- Run animation reflects snapshots; a very short task can finish between
  snapshots and never appear animated. Analytics depends on existing aggregate
  fields, and a zero daily limit has no calculable utilization percentage.
- Approval decisions show the concrete proposed action and its consequences.
  The backend does not expose a standardized risk rating.
- Public before images are available; no authenticated before images were
  captured. Verification covers representative themes and viewports, rather
  than every page and state at every size.

The task-owned API, worker, preview and disposable database were removed after
verification. The development database and user-started services were preserved.
