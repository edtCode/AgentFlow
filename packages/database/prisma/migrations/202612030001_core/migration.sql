CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE,
 password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE refresh_sessions (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
 family_id uuid NOT NULL, token_hash text NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX refresh_family ON refresh_sessions(family_id);
CREATE TABLE workspaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 concurrency integer NOT NULL DEFAULT 20 CHECK(concurrency BETWEEN 1 AND 100),
 max_runs integer NOT NULL DEFAULT 1000 CHECK(max_runs > 0),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE workspace_members (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id uuid NOT NULL REFERENCES users(id),
 role text NOT NULL CHECK(role IN ('OWNER','ADMIN','MEMBER','VIEWER')),
 PRIMARY KEY(workspace_id,user_id)
);
CREATE INDEX member_user ON workspace_members(user_id, workspace_id);
CREATE TABLE workflows (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 name text NOT NULL, draft jsonb NOT NULL, latest_version integer NOT NULL DEFAULT 0,
 archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,workspace_id)
);
CREATE INDEX workflow_listing ON workflows(workspace_id,created_at,id);
CREATE TABLE workflow_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workflow_id uuid NOT NULL,
 workspace_id uuid NOT NULL, version integer NOT NULL CHECK(version > 0), definition jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workflow_id,workspace_id) REFERENCES workflows(id,workspace_id),
 UNIQUE(workflow_id,version), UNIQUE(id,workflow_id,workspace_id)
);
CREATE FUNCTION protect_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Published workflow versions are immutable'; END $$;
CREATE TRIGGER immutable_version BEFORE UPDATE OR DELETE ON workflow_versions
 FOR EACH ROW EXECUTE FUNCTION protect_version();
CREATE TABLE workflow_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
 workflow_id uuid NOT NULL, version_id uuid NOT NULL,
 parent_run_id uuid REFERENCES workflow_runs(id),
 status text NOT NULL CHECK(status IN ('QUEUED','RUNNING','WAITING','SUCCEEDED','FAILED','CANCELLED','REQUIRES_RECONCILIATION')),
 input jsonb NOT NULL, cancel_requested boolean NOT NULL DEFAULT false,
 deadline timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 FOREIGN KEY(version_id,workflow_id,workspace_id) REFERENCES workflow_versions(id,workflow_id,workspace_id),
 UNIQUE(id,workspace_id)
);
CREATE INDEX run_history ON workflow_runs(workspace_id,created_at,id);
CREATE INDEX run_workflow ON workflow_runs(workflow_id,created_at,id);
CREATE TABLE node_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL, workspace_id uuid NOT NULL,
 node_id text NOT NULL,
 status text NOT NULL CHECK(status IN ('PENDING','READY','RUNNING','RETRY_SCHEDULED','WAITING','SUCCEEDED','FAILED','SKIPPED','CANCELLED','REQUIRES_RECONCILIATION')),
 output jsonb, ports jsonb NOT NULL DEFAULT '["default"]',
 available_at timestamptz NOT NULL DEFAULT now(), priority integer NOT NULL DEFAULT 0,
 worker_id uuid, lease_until timestamptz, fence integer NOT NULL DEFAULT 0,
 attempt integer NOT NULL DEFAULT 0, error jsonb,
 FOREIGN KEY(run_id,workspace_id) REFERENCES workflow_runs(id,workspace_id),
 UNIQUE(run_id,node_id), UNIQUE(id,workspace_id)
);
CREATE INDEX queue_ready ON node_runs(priority DESC,available_at,id) WHERE status = 'READY';
CREATE INDEX queue_expired ON node_runs(lease_until,id) WHERE status = 'RUNNING';
CREATE INDEX queue_timers ON node_runs(available_at,id) WHERE status IN ('WAITING','RETRY_SCHEDULED');
CREATE TABLE task_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), node_run_id uuid NOT NULL REFERENCES node_runs(id),
 attempt integer NOT NULL, worker_id uuid NOT NULL, fence integer NOT NULL,
 started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
 duration_ms integer, error_class text, failure_reason text, retry_at timestamptz,
 UNIQUE(node_run_id,attempt)
);
CREATE TABLE execution_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 run_id uuid NOT NULL, workspace_id uuid NOT NULL, node_id text,
 type text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(run_id,workspace_id) REFERENCES workflow_runs(id,workspace_id)
);
CREATE INDEX event_cursor ON execution_events(run_id,id);
CREATE TABLE idempotency_records (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), key text NOT NULL,
 fingerprint text NOT NULL, run_id uuid NOT NULL,
 FOREIGN KEY(run_id,workspace_id) REFERENCES workflow_runs(id,workspace_id),
 PRIMARY KEY(workspace_id,key)
);
CREATE TABLE triggers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
 workflow_id uuid NOT NULL, version_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('webhook','schedule')),
 enabled boolean NOT NULL DEFAULT true, config jsonb NOT NULL,
 next_at timestamptz, last_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(version_id,workflow_id,workspace_id) REFERENCES workflow_versions(id,workflow_id,workspace_id),
 UNIQUE(id,workspace_id)
);
CREATE INDEX trigger_due ON triggers(next_at,id) WHERE enabled AND kind = 'schedule';
CREATE TABLE webhook_receipts (
 trigger_id uuid NOT NULL REFERENCES triggers(id), event_id text NOT NULL,
 fingerprint text NOT NULL, run_id uuid NOT NULL REFERENCES workflow_runs(id),
 received_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(trigger_id,event_id)
);
CREATE TABLE audit_logs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id uuid REFERENCES users(id),
 action text NOT NULL, resource_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_workspace ON audit_logs(workspace_id,id);
CREATE TABLE workflow_records (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), key text NOT NULL, value jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,key)
);
CREATE TABLE record_operations (
 node_run_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, result jsonb NOT NULL,
 FOREIGN KEY(node_run_id,workspace_id) REFERENCES node_runs(id,workspace_id)
);
