# AI, integration and monitoring operations

## Credentials and rotation

Configure equal keyrings in API and workers. Generate a 32-byte key locally:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Put `CREDENTIAL_KEYS=v1:<base64>` and `CREDENTIAL_ACTIVE_KEY=v1` into the
deployment's secret store. Never store master keys in PostgreSQL or telemetry.
Workspace admins send the required secret shape over TLS: LLM and embeddings
use `{apiKey}` (`embedding` is a separate credential kind); email uses
`{apiKey}`; GitHub, Slack and HTTP use `{token}`; external PostgreSQL uses
`{username,password}`. Generic HTTP credential records are supported by the
vault and are consumed only by `credentialed_http_get`; the Part 1 HTTP node
still rejects authorization headers.

Rotation is versioned. Add the new key to every instance, switch the active
version, replace each active credential through its admin API using the
current version and trusted secret material, then republish dependent workflows
with the new reference. Create a new base when the ingestion credential must
change; re-ingest documents before switching
retrieval. Keep old keys until no live record or retained restore point needs
them. Test an isolated restore before deleting keys from backups. Replacement,
revocation and deletion stop subsequent authorizations. A dispatch authorized
before revocation can finish. Pending real GitHub approval decisions recheck
the credential grant; resumption checks the exact action and provider grant.

Workspace-level credential grants allow use by a named workflow, including its
future editor-published versions. Grant credentials only to workflows whose
editors you trust. Use narrow provider scopes, dedicated service accounts and
read-only PostgreSQL database roles wherever possible.
Executions run as the published workflow's scoped capability. Removing a
member blocks new authenticated requests by that member; stop an in-flight
run explicitly or revoke its credential grant if authority must change.

## Providers and budgets

`packages/ai-engine/src/providers/index.ts` implements fixed-origin OpenAI
Chat Completions and Gemini GenerateContent HTTP adapters without automatic
provider fallback. The mock adapter uses deterministic scripted responses.
Agents request schema-constrained decisions and perform authorization outside
the model. Native provider tool sessions and automatic provider model discovery
are not used. Configure only models supporting the modes you need.

Add tariff entries to `AI_MODEL_PRICES` for `openai`, `gemini`, and `embedding`.
`input` and `output` are integer USD millionths per million tokens (embeddings
use the input rate). For example, a hypothetical USD 1 per million input
tokens is `1000000` in configuration. Use verified current prices, including
thinking/reasoning-token behavior. Unknown pricing fails closed. Real provider
usage times the tariff is an **estimate**, not an invoice. Missing provider
usage is nullable and retains the dispatch reservation. Auth/rate rejects
classified as pre-admission are recorded without billable usage. Unknown
outcomes hold the estimate against their original UTC day, even across retries.

The server reserves estimated input and bounded output before dispatch under
the workspace lock. Limits apply to request, node, agent, run, UTC day and
workspace concurrency. Timeouts bound local waits, not a remote provider's
processing or billing. Estimate drift, changed prices and remote work
continuing after cancellation can exceed the local spending cap. Configure
provider-side limits as well. No live provider call is made by default.

## Documents and agents

The document source and extracted chunks are persisted in PostgreSQL. JSON
base64 uploads are capped at 180 KiB decoded. Text and Markdown are parsed as
UTF-8; PDF.js extracts existing text, not OCR. PDF page, text and chunk limits
reduce local resource use; they are not full parser isolation. Deploy process
limits and restrict document upload to trusted workspace admins.

Use `examples/part2/knowledge-ingestion.json` as the exact ingestion workflow.
The API commits the source and run together. Chunk writes are fenced and make
the document visible atomically; manual retry creates a new ingestion version.
Chunk offsets are positions in normalized page text, in Unicode code points.
Cosine similarity uses pgvector exact search after indexed workspace/base
filtering. This avoids approximate-index tuning and scan/recall trade-offs for
small collections. Configure a new base and re-ingest before changing models;
the service never silently mixes incompatible vectors.

RAG sends a bounded set of retrieved snippets as untrusted data. Returned
citations identify actual retrieved sources; the app does not verify each
generated claim against its cited text. Human review is recommended for
consequential content. An empty result yields `INSUFFICIENT_EVIDENCE`.

Agent decisions and bounded tool outputs persist in `agent_runs.context`, not
hidden model reasoning. The executor reserves active time before a step and
refunds unused time only after a durable checkpoint; a crash can conservatively
consume the full allocation. Approval waiting consumes the workflow deadline
but no active-agent time. Repeated equivalent calls are rejected. Agent model
and embedding charges include attempts that may require provider billing.

Human approvals use a digest of scope, immutable action, binding/version,
parameters and expiry. No worker remains occupied. Decisions serialize with
cancellation under the workspace/run/node lock order. A committed external tool
intent without receipt enters reconciliation; transactional workspace record
writes commit with the agent checkpoint. Untrusted data can still manipulate
model text or cause denial of service within configured limits. Use only the
minimum allowlisted tools and independently review exact changes.

## Integration setup

- **GitHub:** set `GITHUB_REPOSITORIES` to comma-separated `workspaceUUID:owner/repo`
  pairs (lowercase repositories). Use a fine-grained token or GitHub App
  installation token with access to configured repository metadata, pull
  requests and checks. Grant write only when publishing. Files and check runs
  are bounded to their first page; diffs are trimmed. Code and comments are data
  and never executed.
- **Native webhook:** create a normal webhook trigger, then configure
  `GITHUB_WEBHOOKS` as `{"<trigger-uuid>":{"repository":"owner/repo","secret":"<shared-secret>"}}`.
  Set GitHub's payload URL to `/api/v1/github/webhooks/<trigger-uuid>` with
  JSON and matching secret. The server verifies `X-Hub-Signature-256` over
  the raw body and deduplicates the signed payload even if the unsigned
  delivery header changes. An operator can test through Postman. The generic
  `/webhooks` contract remains available.
- **Email:** configure a verified Resend sender and addresses in `EMAIL_SENDERS`
  and `EMAIL_RECIPIENTS` as `workspaceUUID:address`. The returned ID indicates
  API acceptance, not delivery. Retries use Resend's idempotency key. Inbound
  mail can use an operator-managed forwarder that verifies the mail provider's
  event then signs a bounded payload for the existing AgentFlow HMAC webhook.
  There is no unauthenticated mailbox endpoint or background mailbox polling.
- **Slack:** configure `SLACK_CHANNELS=workspaceUUID:CHANNEL_ID` and give the
  bot access only to intended channels. `chat.postMessage` does not have a
  replay guarantee; uncertain writes go to reconciliation.
- **Credentialed HTTP:** put the public hostname in `OUTBOUND_HOSTS` and
  authorize the specific token/destination with
  `HTTP_CREDENTIAL_HOSTS=workspaceUUID:credentialUUID:hostname`. The bearer
  GET node retains DNS/TLS validation and rejects all redirects.
- **External PostgreSQL:** configure `OUTBOUND_HOSTS` with exact public hostnames
  and set `EXTERNAL_POSTGRES_OPERATIONS` to an array of operator-managed
  `{workspaceId,name,host,port,database,sql,parameters,write}`. TLS with DNS
  pinning is mandatory. Reads use `BEGIN READ ONLY` and a bounded SQL `LIMIT`;
  writes require an explicit `write:true` policy and a provider role that can
  perform that operation. SQL is never supplied by the model or workflow.
  At most four concurrent outbound connections are permitted per worker process.
  Do not allowlist AgentFlow's internal infrastructure.

## Monitoring and retention

Set a separate `METRICS_TOKEN` (32+ characters) in `.env` for the API and in
the Compose invocation environment, then start the optional profile:

```powershell
docker compose --profile monitoring up -d api worker prometheus grafana
```

Grafana listens on loopback port 3001, Prometheus on 9090. Set
`GRAFANA_ADMIN_PASSWORD` before first use. Metrics are persisted-data
gauges or bounded 15-minute window aggregates with low cardinality. Busy
workers counts workers with live tasks, not all idle replicas. Optional traces
send bounded batches to `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` (full
`…/v1/traces` endpoint). Trace IDs travel across the persisted run boundary.
Prompt/secret/body contents are not span attributes. Metrics and traces are
not authorization or accounting sources.

Plan retention by sensitivity: delete knowledge documents/bases via API when
no longer needed (cascades chunks); do not put secrets in inputs or agent
messages. No automatic retention job purges runs, checkpoints, events or usage.
For managed deployments agree a policy for deleting historical execution data,
keep usage/audit evidence as required, and implement tenant-scoped archival
with transactional deletion in FK dependency order. Never remove usage within
active run or budget-accounting windows. Define backup expiry separately;
database deletion does not remove already exported data or backups.
