CREATE TABLE workspace_credentials (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('openai','gemini','embedding','github','slack','email','postgres','http')),
  workflow_ids uuid[] NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  key_version text NOT NULL,
  nonce bytea,
  ciphertext bytea,
  tag bytea,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((revoked_at IS NULL AND nonce IS NOT NULL AND octet_length(nonce) = 12
    AND ciphertext IS NOT NULL AND tag IS NOT NULL AND octet_length(tag) = 16)
    OR (revoked_at IS NOT NULL AND nonce IS NULL AND ciphertext IS NULL AND tag IS NULL))
);
CREATE INDEX workspace_credentials_workspace_id_created_at_id_idx ON workspace_credentials(workspace_id,created_at,id);

CREATE TABLE ai_budgets (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id),
  request_tokens integer NOT NULL CHECK (request_tokens > 0),
  node_tokens integer NOT NULL CHECK (node_tokens >= request_tokens),
  workflow_micros bigint NOT NULL CHECK (workflow_micros >= 0),
  daily_micros bigint NOT NULL CHECK (daily_micros >= 0),
  concurrent integer NOT NULL CHECK (concurrent > 0)
);

ALTER TABLE node_runs ADD CONSTRAINT node_runs_id_run_id_workspace_id_key UNIQUE(id,run_id,workspace_id);
CREATE TABLE ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  node_run_id uuid NOT NULL,
  invocation text NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  provider text NOT NULL,
  model text NOT NULL,
  reserved_tokens integer NOT NULL CHECK (reserved_tokens > 0),
  reserved_micros bigint NOT NULL CHECK (reserved_micros >= 0),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  total_tokens integer CHECK (total_tokens >= 0),
  cost_micros bigint CHECK (cost_micros >= 0),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  outcome text NOT NULL DEFAULT 'RESERVED' CHECK (outcome IN ('RESERVED','SUCCEEDED','REJECTED','UNKNOWN')),
  latency_ms integer CHECK (latency_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  stale_at timestamptz NOT NULL,
  FOREIGN KEY(node_run_id,run_id,workspace_id) REFERENCES node_runs(id,run_id,workspace_id),
  UNIQUE(node_run_id,invocation,attempt)
);
CREATE INDEX ai_usage_workspace_id_created_at_idx ON ai_usage(workspace_id,created_at);
CREATE INDEX ai_usage_workspace_id_outcome_stale_at_idx ON ai_usage(workspace_id,outcome,stale_at);
CREATE INDEX ai_usage_run_id_idx ON ai_usage(run_id);
