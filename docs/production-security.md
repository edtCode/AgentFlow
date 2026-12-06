# Production security

## Decision

**NO-GO for an unrestricted public deployment.** Application restrictions below reduce risk, but a verified edge/origin boundary, distributed rate limits, global account and storage quotas, hosting controls and production-like abuse testing remain outstanding. No cloud network controls were deployed or verified.

## Threat model and modes

Untrusted clients may send requests directly, forge forwarding headers, create and retry workflows, publish old drafts, trigger webhooks and schedules, and attempt to consume compute, storage or external services. Workspace RBAC and existing tenant checks remain in force; CORS does not authenticate clients.

`AGENTFLOW_DEPLOYMENT_MODE` is server configuration, not client input. Set the same mode on API and every worker:

| Mode      | Behavior                                                                                                                                                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `local`   | Existing development behavior and open registration. Default when `NODE_ENV` is not `production`; forbidden when it is `production`. Never expose local mode to untrusted users.                                                                                                                                                                       |
| `private` | Production default. Public registration disabled. Provision accounts with the controlled command in the deployment guide. Existing workspace RBAC and integration policy continue to apply; this mode alone is not an access boundary or abuse control.                                                                                                |
| `demo`    | Registration disabled, individually provisioned accounts, fixed demo limits and mock-only node policy. No shared admin account. Existing non-demo workspace memberships are rejected at run admission unless there is exactly one owner with exactly one workspace membership. Use a fresh isolated database; do not repurpose production tenant data. |

There is no public self-signup mode or invitation workflow. Account creation is an operator action; protect the provisioning job and its database access and secrets. The API and worker must not run different modes. This is an operational requirement, not centrally enforced across processes.

## Demo limits and capabilities

- A user may create one workspace; membership changes and capacity changes are denied. Workspace creation locks the user row before checking. Existing memberships are checked again at execution admission.
- A workspace may create five workflows, including archived ones. Creation locks the workspace. Drafts, publication and execution reject graphs over 15 nodes, a one-hour workflow timeout, more than three attempts, and unsafe nodes. One hour is retained because the flagship approval workflows use it; the proposed 60 seconds is too short for human approval. Other existing `MAX_*` configuration limits still apply. Demo limits are fixed in code rather than configurable.
- A workspace admits at most 20 new runs per UTC day and one queued, running or waiting run, under the existing workspace transaction lock. For a fresh single-owner demo workspace this is also the user's run allowance. Idempotent replays do not count twice. Manual execution, new retries, webhook deliveries, scheduled runs and knowledge ingestion use the shared admission path; automatic node retries stay within the original run. A capacity-limited schedule remains due. Existing node-level concurrency limits remain separate.
- Two knowledge bases per workspace and five documents per base are checked under the workspace lock. Existing per-document source limit is 184,320 bytes, so newly created source files are bounded to 1,843,200 bytes per workspace at once. This is not a bound on derived chunks, workflow records, event history, deleted/recreated data, or database-wide storage.
- Demo only allows listed safe node types and explicitly mock AI and integrations. Configuration is checked at draft submission, publication, stored-version admission and resolved node execution. Real LLM generation and embeddings, outbound HTTP and integration credentials are additionally denied at execution boundaries. Agent HTTP and real GitHub bindings are denied. Mock GitHub, email and external PostgreSQL remain available; approval semantics are unchanged. Unknown node types fail closed. The four shipped flagship definitions pass graph validation in demo mode.
- A demo user cannot create or update credentials, but may delete/revoke them. No real-provider spending should be possible through the guarded paths; provider-side billing limits, network egress controls and adversarial testing remain necessary defense in depth. Users can still edit AI budget settings, but real LLM and embedding execution is independently blocked in demo mode.

These limits do not cap total provisioned accounts, total retained records/events, total database growth, unauthenticated request load or total CPU over time. They do not replace global, durable, server-side quotas. No public signup abuse control has been implemented because restricted modes do not offer public signup.

## Proxy, origin and hosting

Express explicitly sets `trust proxy` to false. Forwarded headers cannot select the application rate-limit key, but behind a proxy all clients can share one key and the library emits an unexpected-forwarding warning. The in-memory limiters are per process and do not provide distributed or global protection. Do not enable blanket proxy trust. Configure a verified proxy CIDR/identity scheme and distributed edge rate limits before public access; test spoofed chains and direct connections with the actual provider.

Protect the Railway origin using a verified network restriction, private origin or authenticated edge-to-origin design that cannot be bypassed by calling its public hostname. Preserve health checks using a narrow platform-compatible path and test all API, webhook and SSE routes. Keep worker and PostgreSQL private. These are hosting requirements, not controls verified by this code.

## Verification and image

- Targeted security unit tests cover mode defaults, mock-only node checks, outbound denial and validation of the shipped mock templates.
- Disposable PostgreSQL integration tests cover disabled registration, unauthenticated and cross-workspace access, concurrent workspace/workflow/run admission, daily limits including retry, webhook and scheduled admission, mock knowledge-base/document quotas, spoofed forwarding headers and rejection of unsafe previously published versions. The forwarding test produces the rate-limit library's warning because trust proxy is intentionally false.
- Typecheck and targeted lint passed. The existing mock backend integration test for all three flagship examples passed (one test, nine skipped). The full Playwright attempt did not complete: its first startup missed API readiness before any tests ran; a retry started six tests, with one failed and two passed before the runner's 480-second timeout. The failed scenario's saved snapshot showed an API connection error; the runner timed out before producing a complete failure report. The cause is unconfirmed, and the remaining browser scenarios were not verified in this run.
- Existing multi-stage Docker image uses a non-root user, excludes `.env*`, `.git`, `.aws`, `.codex` and `.agents`, and retains the Prisma migration CLI. Its previously measured size was about 1.35 GB and includes development dependencies. A reduced dependency set was not built or validated in this change. No installed Trivy or Grype scanner was found; no image vulnerability scan was performed. Image minimization, dependency/image scanning and a fresh runtime smoke test after these backend changes remain outstanding.
- The timed-out runner's disposable database container was removed. An orphaned task-owned Vite preview and its esbuild child were identified and stopped; unrelated development services were preserved.

Before any staging or public deployment verify actual TLS, proxy identity, edge bypass prevention, registration and credential policy, resource accounting and cleanup, SSE behavior, worker mode consistency, backups and restore, and concurrent abuse limits using isolated infrastructure. Mock-only browser acceptance does not verify those hosting-specific controls.
