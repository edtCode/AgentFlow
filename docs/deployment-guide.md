# Production deployment preparation

Status: preparation only. Do not expose the API publicly until the blockers below are resolved. Railway and Cloudflare Pages are provisional; no cloud resources have been provisioned.

Deployment modes and security-test coverage are described in [production-security.md](production-security.md). Set `AGENTFLOW_DEPLOYMENT_MODE` to the same value on API and worker. Production defaults to `private`, and `local` is rejected when `NODE_ENV=production`. Both `private` and `demo` disable public registration. Provision individual accounts through a controlled job using `PROVISION_EMAIL`, `PROVISION_PASSWORD` and `DATABASE_URL` from the secret store, then run `node dist/scripts/provision-user.js`; remove the temporary provisioning secrets after use. The command creates a user only and never prints the password.

## Architecture and hosting requirements

Cloudflare Pages serves the Vite SPA over HTTPS. The browser uses HTTPS to call the Railway Express API. A separate always-on Railway worker polls the same private PostgreSQL 16 database, which needs persistent storage and the `vector` and `pgcrypto` extensions. The API and worker use the same compiled image and independent processes. A single controlled migration job runs before the new application version; the worker must not run migrations at startup. Keep all services and the database in the same region where practical.

The migration role needs permission to create the extensions and apply the existing migrations. Confirm the selected PostgreSQL offering actually supports pgvector, backups, restore, storage growth and private or verified TLS connectivity. A disposable filesystem is not database persistence. Choose and test provider-specific TLS certificate verification; do not assume an internal hostname alone encrypts traffic.

## Build and release commands

From the repository root, build the image:

```sh
docker build -t agentflow:release .
```

For Railway, point both service builds at the root `Dockerfile`, same commit and image settings. Use the following start commands (exec form; no shell wrapper):

```text
API:    node dist/apps/api/src/server.js
Worker: node dist/apps/worker/src/index.js
```

Use one serialized release pipeline or the **API service only** Railway pre-deploy command, with `DATABASE_URL` set to the direct migration connection and a bounded timeout:

```text
node node_modules/prisma/build/index.js migrate deploy --schema packages/database/prisma/schema.prisma
```

If the API uses a pooled URL, use a separate release job with the direct URL supplied as `DATABASE_URL`; do not put a second migration command on the worker. Stop the rollout if migration fails. Deploy compatible schema changes first, then API, then worker; coordinate worker rollout and ensure old and new code tolerate overlap. Railway pre-deploy runs in a separate container before deployment and fails the deployment on a nonzero exit; its filesystem is ephemeral. See [Railway pre-deploy](https://docs.railway.com/deployments/pre-deploy-command). Never run `db push`, reset, seed or Prisma development migrations against production.

For Pages use repository root, Node 22 and pnpm 10.24.0, with build command and output directory:

```text
corepack enable && corepack prepare pnpm@10.24.0 --activate && pnpm install --frozen-lockfile && pnpm build:web
apps/web/dist
```

Set the Pages build variable `VITE_API_BASE=https://api.example.com/api/v1` to the final API origin and path; it is public and baked into the frontend bundle, so rebuild when it changes. The default `/api/v1` only works with a same-origin proxy. Pages serves the root `index.html` for unmatched SPA routes when no root `404.html` is present; verify deep links in the actual deployment ([Pages SPA behavior](https://developers.cloudflare.com/pages/configuration/serving-pages/)). Do not add a Pages catch-all redirect that masks missing assets without testing it.

## Environment reference

Inject values through the hosting secret store, never in image layers, source, build arguments or frontend variables. The sample `.env.example` is for development and is not a production secret file. API and worker both call the shared validator and require `DATABASE_URL`, `JWT_SECRET` and `WEBHOOK_SECRET`, even if a particular service does not directly use every value.

| Variable                                                                                                          | Production setting and purpose                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                                                        | Image sets `production`.                                                                                                                                                                                                                            |
| `DATABASE_URL`                                                                                                    | Private PostgreSQL URL, percent-encoded and with appropriate TLS settings. Set Prisma `connection_limit` explicitly per process; start with 4 for API and 4 for one worker, adjust after load tests. Use a direct connection for migrations.        |
| `JWT_SECRET`, `WEBHOOK_SECRET`                                                                                    | Separate high-entropy secrets, at least 32 characters, identical on API and worker. Rotate deliberately; JWT rotation invalidates sessions and webhook rotation affects signatures.                                                                 |
| `PORT`                                                                                                            | Railway-injected API port; default 3000. Worker validates it but does not listen.                                                                                                                                                                   |
| `CORS_ORIGIN`                                                                                                     | Exact frontend origin, e.g. `https://app.example.com`, no trailing slash or path. One origin only; previews need separate environments. CORS is not authorization.                                                                                  |
| `WORKER_CONCURRENCY`, `LEASE_MS`, `HEARTBEAT_MS`, `RECOVERY_MS`, `POLL_MS`                                        | Initial values `2`, `30000`, `10000`, `5000`, `500`; heartbeat must be less than half the lease. Tune against measured load.                                                                                                                        |
| `OUTBOUND_HOSTS`                                                                                                  | Empty for the mock demo; comma-separated exact lower-case HTTPS hosts when explicitly approved. Generic HTTP also rejects private addresses and pins DNS, but allowlists are not a substitute for egress policy.                                    |
| `MAX_GRAPH_NODES`, `MAX_GRAPH_EDGES`, `MAX_PAYLOAD_BYTES`, `MAX_WORKFLOW_MS`, `MAX_TASK_MS`, `MAX_RETRY_ATTEMPTS` | Suggested starting caps: `50`, `150`, `65536`, `3600000`, `60000`, `3`. Existing templates must be validated against these caps before rollout; this is not a global tenant quota.                                                                  |
| `CREDENTIAL_ACTIVE_KEY`, `CREDENTIAL_KEYS`                                                                        | Optional for mock-only use. If credentials are enabled, use an active version and comma-separated `version:base64` 32-byte encryption keys, identical on both services. Back up the keyring separately; retain old keys while data depends on them. |
| `AI_MODEL_PRICES`                                                                                                 | `[]` for mock-only. Real providers require explicit per-model tariffs and credentials; workspace owners can change budgets, so also enforce provider-side billing limits and restrict credential creation.                                          |
| `GITHUB_REPOSITORIES`, `SLACK_CHANNELS`, `EMAIL_SENDERS`, `EMAIL_RECIPIENTS`, `HTTP_CREDENTIAL_HOSTS`             | Empty for demo; optional workspace-scoped destination allowlists. Do not grant real integration credentials for the public demo.                                                                                                                    |
| `GITHUB_WEBHOOKS`, `EXTERNAL_POSTGRES_OPERATIONS`                                                                 | `{}` and `[]` respectively for demo. Webhook configuration contains secrets; keep in the secret store.                                                                                                                                              |
| `METRICS_TOKEN`, `LOG_LEVEL`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`                                                | Metrics disabled without a token of at least 32 characters; use `info` logging, and leave telemetry endpoint unset until a trusted collector is configured. Protect metrics at the network edge.                                                    |

Each Prisma process creates its own pool. Budget for `(API replicas × API pool) + (worker replicas × worker pool) + migration/admin/monitoring reserve`, under the database's actual connection cap; deployments may temporarily overlap replicas. See [Prisma connection pools](https://www.prisma.io/docs/orm/v6/prisma-client/setup-and-configuration/databases-connections/connection-pool). External PostgreSQL integrations can create additional connections and should stay disabled for this demo.

## Networking, operations and security

- API listens on `PORT`; configure Railway's deployment health path `/health/ready`. `/health/live` only checks the process. Readiness queries the database and fails before migrations are applied. Railway healthchecks gate deployment but are not continuous monitoring ([Railway healthchecks](https://docs.railway.com/deployments/healthchecks)); add independent uptime, database, storage, queue-age and worker alerts. The worker has no HTTP health endpoint: monitor process restarts, worker logs and queue progress.
- The browser uses bearer-authenticated `fetch` streaming, not native EventSource. Preserve `Authorization`, `Last-Event-ID`, CORS preflight, `text/event-stream`, and streaming without buffering at every proxy. The server sends a heartbeat roughly every 10 seconds and closes streams after at most 60 seconds; the client reconnects with a cursor. Verify real HTTPS, origin, preflight and reconnect through the chosen hosts; source inspection and local checks cannot prove provider proxy behavior.
- API shutdown closes the server and disconnects Prisma, with a 15-second hard exit. Worker stops claiming, aborts in-flight tasks, and disconnects after consumers settle; provide at least 40 seconds termination grace where supported and test the host's actual signal behavior. Expired leases are recovered by worker maintenance; uncertain external side effects require special handling and must not be blindly retried. Abrupt termination and host grace behavior require production-like testing.
- Logs are structured JSON and redact several named fields, but redaction is not a guarantee for arbitrary nested data. Avoid storing secrets or sensitive personal data in workflow inputs and logs; apply retention and access controls.
- Registration is disabled in restricted modes. Demo workspaces have bounded workflow and knowledge counts and admission limits, but there is no global account, total storage or request quota. Per-process auth/webhook limits are not distributed; Express explicitly trusts no proxies, so proxied users share the proxy address until a trusted-proxy design is implemented. Enforce limits at a trusted edge. CORS is not a security boundary. A Railway origin reachable directly could bypass Cloudflare controls: restrict origin access or enforce equivalent protection there, including direct API clients and webhooks.
- Before public access, require an independently verified identity/access boundary on both frontend and every API route, disable or gate self-registration, enforce server-side global and per-user run/storage/concurrency limits and request limits, and exercise abuse tests. Public read-only portfolio screenshots or a prerecorded demo are safer until then. Do not expose a shared admin account or credentials in the browser.
- Keep real AI/integration credentials absent, `AI_MODEL_PRICES=[]`, destination allowlists empty, and external DB operations disabled. Treat user-supplied credentials, integrations and embedding providers as separate egress and spend risks; model pricing settings alone do not prevent all externally billed paths. Set hosting billing alerts and spend caps where supported.

Initial planning estimates, not benchmarked guarantees: one API replica at 0.5–1 vCPU and 512 MiB–1 GiB RAM, one worker at 1 vCPU and 1–2 GiB RAM, and PostgreSQL at 1 vCPU, 1–2 GiB RAM and at least 10 GiB persistent storage. Limit replica count, worker concurrency and execution rate; measure PDF/document workloads, database connections, bandwidth and storage before lowering limits. Verify pricing and plan restrictions directly with the selected providers; no cost estimate is promised here.

## Backup, rollback and smoke tests

1. Before migration, take and verify a timestamped database backup plus separately protected keyring backup. Schedule encrypted offsite backups, retention, and periodic restore drills into an isolated instance. Document recovery point and recovery time objectives.
2. Test restore of schema, data and pgvector on a separate database. Never restore over production without an explicit recovery plan. Coordinate writers and include all changes since the backup in the data-loss assessment.
3. Roll back application images only when the current schema remains compatible. Prisma migrations are not automatically reversed; for incompatible schema changes use a reviewed forward fix or a tested database restore, with maintenance and data-loss approval. Keep image digests and prior frontend artifact available.
4. In a private staging environment with mock inputs: verify migration status, API live/ready, frontend deep-link reload, TLS and exact-origin CORS, denial of a disallowed origin, registration/access controls, login, workspace isolation, a mock workflow and approval, authenticated SSE heartbeat/reconnect, worker restart/recovery, log redaction, monitoring and backup restore. Confirm no real provider calls.

## Remaining deployment blockers

- Enforce and test the public access boundary, global abuse and storage quotas, origin-bypass protection and trusted-proxy/distributed-rate-limit design. Signup is disabled, but those remaining controls are not provided by the application.
- Select and verify actual hosting, database extensions, TLS, secrets, backups, rollout ordering, provider timeout/shutdown behavior, pricing and capacity. Validate real-host CORS/SSE and lease recovery; local results cannot establish them.
- Define a safe account/credential policy and incident, retention and cost controls before allowing untrusted users. No provider resources or paid requests were created in this preparation.

## Local validation

- The multi-stage production image built successfully and runs as `node`. Its measured local image size was approximately 1.35 GB; it still contains the full installed dependency tree, including development dependencies and Prisma CLI. Reduce and scan the runtime dependency set in a later focused change before relying on it as a hardened minimal image.
- Against an isolated pgvector PostgreSQL container, the image's release command applied migrations; separate API and worker containers started; readiness, allowed/disallowed CORS origins and `Authorization`/`Last-Event-ID` preflight passed; a bearer-authenticated SSE execution event arrived; a local mock workflow succeeded; and Docker stop completed for both services. This does not prove TLS, proxy streaming/reconnect, host termination grace, or recovery of an abruptly killed production worker.
- The focused `tests/failure-recovery/recovery.test.ts` expired-safe-lease/fencing test passed against a disposable database. The production frontend build passed with `VITE_API_BASE=https://api.example.test/api/v1`, and the value appeared in the compiled bundle; provider-hosted SPA routing remains untested. The build emitted the existing Zod annotation-comment warnings.
- Temporary test containers and network were removed, container inventory returned to the pre-test baseline, and no matching validation processes remained. The task-owned test image tag was removed. No development database was reset.
