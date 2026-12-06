# Portfolio deployment guide

The owner reports a successfully deployed and live-tested restricted portfolio demo: Vercel Hobby serves the React SPA, one Render Free Docker web service runs the Express API and one worker as supervised separate processes, and Neon provides persistent PostgreSQL with pgvector. This is a small private-access demonstration, not an unrestricted production service. See [production security](production-security.md) for controls and remaining risks.

## Architecture and behavior

The browser connects over HTTPS to the Render API using REST and authenticated SSE. The API and worker share Neon; PostgreSQL remains the durable queue and execution authority. `scripts/combined-start.mjs` starts both child processes, propagates termination, and stops the other child if one exits. A stopped Render service also stops the worker, delaying schedules, queued jobs and recovery until the service resumes.

The demo access key is provided separately to authorized visitors. Enter it on the login page; it stays in browser memory and is sent as `X-Demo-Key`, including on login, token refresh and SSE. In demo mode the API compares a hash using constant-time comparison and rejects protected requests, including direct Render-origin requests, without the key. Preflight and `/health/live` and `/health/ready` remain available. Login and workspace authorization still apply; registration is closed. AI and external integrations are restricted to mock execution. `DEMO_ACCESS_KEY` is a server secret and must never be a `VITE_*` value.

## Render configuration

Use the root Dockerfile for a Docker web service, with the following start command and readiness path:

```text
node scripts/combined-start.mjs
/health/ready
```

Set the following in Render's environment and secret store:

| Variable                       | Setting                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                     | `production` (set in the image)                                                                                 |
| `PORT`                         | Supplied by Render                                                                                              |
| `AGENTFLOW_DEPLOYMENT_MODE`    | `demo`                                                                                                          |
| `DEMO_ACCESS_KEY`              | Independent high-entropy secret of at least 32 characters; required for demo startup                            |
| `DATABASE_URL`                 | Neon PostgreSQL URL with provider-appropriate TLS and an explicit per-process `connection_limit`, initially `3` |
| `JWT_SECRET`, `WEBHOOK_SECRET` | Independent high-entropy secrets, each at least 32 characters                                                   |
| `CORS_ORIGIN`                  | Exact Vercel origin, without path or trailing slash                                                             |
| `WORKER_CONCURRENCY`           | `1`                                                                                                             |
| `POLL_MS`, `RECOVERY_MS`       | `1000`, `10000`                                                                                                 |
| `LEASE_MS`, `HEARTBEAT_MS`     | `30000`, `10000` (defaults)                                                                                     |
| `NODE_OPTIONS`                 | `--max-old-space-size=160` per Node process                                                                     |
| `OUTBOUND_HOSTS`               | Empty for the mock demo                                                                                         |
| `AI_MODEL_PRICES`              | `[]` for the mock demo                                                                                          |

Each API and worker process opens its own database pool. Include both pools, migrations, administration and any overlapping deployment in the Neon connection budget. Keep provider credentials, destination allowlists and external database operations unconfigured for the demo. The API and worker inherit the same mode and environment from the supervisor.

## Vercel configuration

Use the repository root, Node 22 and pnpm 10.24.0. Install with `pnpm install --frozen-lockfile`, build with `pnpm build:web`, and publish `apps/web/dist`. Set `VITE_API_BASE` to `https://<render-host>/api/v1`. This URL is public build-time configuration. Root `vercel.json` provides SPA fallback; verify a deep-link reload after changes. Do not put access keys or other secrets in Vite environment variables.

## Database, migration and accounts

Neon must provide PostgreSQL with `vector` and `pgcrypto`; the owner reports all seven migrations have already been applied and an account provisioned. Migrations are a controlled release operation, never worker startup work. For a future reviewed migration, take a backup, stop or coordinate writers, and run once with a direct migration `DATABASE_URL`:

```text
node node_modules/prisma/build/index.js migrate deploy --schema packages/database/prisma/schema.prisma
```

Provision additional accounts only through a controlled operator environment using `PROVISION_EMAIL`, `PROVISION_PASSWORD`, and `DATABASE_URL`, then run `node dist/scripts/provision-user.js`. Remove temporary provisioning secrets afterward. No real values belong in the repository or browser build.

## Free-tier limitations

[Render Free](https://render.com/docs/free) spins down after 15 minutes without inbound traffic and can take about a minute to resume; its filesystem is ephemeral and free capacity is limited. Worker polling stops during spin-down. [Neon Free](https://neon.com/blog/new-usage-based-pricing) has storage and compute limits and can scale compute to zero; database wake-up and usage limits can affect response time. [Vercel Hobby](https://vercel.com/docs/plans/hobby) is for personal, non-commercial use and has usage limits. Provider policies and quotas can change; check the provider dashboards and current documentation. The local memory observation below is not a production capacity guarantee.

## Backup, rollback and checks

Back up the Neon database and separately retain any encryption keyring before schema changes; periodically test restore into an isolated database. Retain known-good image and frontend versions. Roll back application versions only if compatible with the current schema; migrations are not automatically reversed. A database restore can lose changes made after the backup.

After a release, check HTTPS, readiness, deep-link reload, allowed-origin CORS and preflight, denied requests without the demo key, login, a mock workflow and approval, SSE/reconnection and worker recovery. Verify the real provider proxy and termination behavior separately. Avoid real provider requests during demo checks.

## Verification and remaining limits

The owner reports the Vercel/Render/Neon deployment was live-tested. A local 512 MiB combined-container smoke against disposable PostgreSQL passed readiness, denied direct requests, authorized login, mock workflow execution, SSE and clean shutdown; memory sampled at 87.57 MiB. This was a point-in-time reading, not a load test. The existing full-stack acceptance review records six passing Playwright scenarios and 11 frontend tests.

The demo key is a shared access gate, not an individual identity or distributed rate limiter. Per-process rate limits, no global account or total storage quota, limited abuse testing, shared proxy rate-limit keys, unverified backups/restore and lack of automatic retention remain limitations. No blanket production-readiness claim follows from the hosted demo. Review [production security](production-security.md) before broader access.
