# Foundational security

## Identity and tenant authorization

Passwords use Argon2id (minimum 12 characters, maximum 128). Access JWTs use
HS256, explicit issuer/audience/algorithm, a 15-minute expiration and a session
ID. Each request verifies that session remains live. Refresh tokens are random
48-byte secrets, stored only as SHA-256 digests and rotated under a row lock.
Reusing an expired/revoked token revokes its entire family **before** returning 401. Raw refresh tokens are returned only on issuance/rotation, never in profiles,
events or session listings. Clients must use TLS and secure client-side storage.
Logout revokes all sessions for that user.

Workspace permissions: VIEWER reads; MEMBER edits/publishes/executes; ADMIN
manages ordinary members/workspace metadata; OWNER manages privileged roles
and capacity. Admins cannot change other admins/owners or grant those roles.
Workspace locks serialize owner removal/demotion so the last owner survives.

Resource authorization derives workspace from the stored workflow/run/trigger;
client-supplied tenant IDs never authorize a foreign ID. Inaccessible resources
normally return 404. Composite FKs provide additional integrity, not a substitute
for API authorization. Database RLS is not implemented.

## HTTP destination security

- Outbound access is **deny-by-default**, exact-host allowlist only.
- HTTPS port 443 only; URL credentials and inline credential/transport headers
  are rejected. Credentialed adapters resolve secrets on authorized server
  paths without changing the generic HTTP node's header contract.
- All DNS answers must be public unicast (including IPv4-mapped IPv6 checks).
- Connections pin a validated address with a custom lookup callback; DNS is not
  consulted a second time by the connection, blocking DNS-rebinding bypass.
- Each redirect resolves and validates again, at most three redirects. Only GET
  redirects are allowed. Custom headers are discarded on redirects.
- TLS verification is never disabled. Response size and timeout are bounded.
- Unsafe external operations are not automatically replayed without explicit
  provider idempotency support.

Do not put sensitive values in graph configurations; they are visible to
authorized workspace readers. Use scoped `{id,version}` credential references.

## Webhooks

Derive a per-trigger key with HMAC-SHA256 using server WEBHOOK_SECRET. Provision
it to the sender out-of-band:

```bash
pnpm webhook:key <trigger-uuid>
```

This is an explicit administrator CLI; ordinary API responses never reveal keys.
Rotating WEBHOOK_SECRET invalidates all sender keys. Signature:

```
hex(HMAC_SHA256(perTriggerKey, timestamp + "." + eventId + "." + exactBodyBytes))
```

Headers: `X-AgentFlow-Timestamp` (Unix seconds), `X-AgentFlow-Event` (stable event
ID), `X-AgentFlow-Signature` (64 lowercase hex digits). Comparison is constant
time. Timestamp window is ±5 minutes; event IDs/fingerprints prevent replay and
detect changed-payload reuse. Only JSON, maximum 256 KiB, is accepted.

## Other controls

Helmet, fixed configurable CORS origin, body limits, Zod validation,
prototype-key rejection, own-property paths and parameterized Prisma SQL.
No eval/Function, unrestricted SQL, redirects with credentials, or user code.
Pino logs correlation/status, not whole payloads or raw exception contents.
Token/password/auth-header redaction is a second line of defense.

Limits are validated at startup. Graph/edge/payload/time/retry ceilings are
configurable downward from hard ceilings through `.env.example`. Workspace
capacity and per-graph concurrency are checked transactionally.

## Operational limitations / hardening still required

- Auth/webhook rate limiting is process-local. Multiple API replicas require a
  gateway/shared limiter; do not claim globally coordinated rate limiting.
- Terminate TLS at a trusted reverse proxy. Configure proxy trust deliberately;
  this API does not blindly trust forwarded client IPs.
- Use dedicated application/migration database roles and rotate secrets.
- Browser auth cookie/CSRF policy, MFA, email verification, password reset,
  and arbitrary payload-level secret management are not included.
- Persisted workflow input/output may be sensitive; apply database encryption,
  access controls, backup policy and retention appropriate to the deployment.
- No formal penetration test or exhaustive SSRF audit has been performed.

Credentials use AES-256-GCM with fresh nonces and associated workspace,
credential, version and workflow-grant data. Approval decisions bind exact
actions, use admin authorization and serialize with cancellation. Model and
document content is untrusted and cannot add tools, change destinations or
provide authorization claims. See [AI operations](ai-operations.md) for
rotation, access policies, operational limitations and retention.
