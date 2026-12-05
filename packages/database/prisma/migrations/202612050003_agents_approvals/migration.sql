ALTER TABLE node_runs ADD COLUMN waiting_kind text CHECK (waiting_kind IS NULL OR waiting_kind='APPROVAL');
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_run_id uuid NOT NULL UNIQUE,
  run_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  version_id uuid NOT NULL,
  iteration integer NOT NULL DEFAULT 0 CHECK (iteration >= 0),
  active_ms integer NOT NULL DEFAULT 0 CHECK (active_ms >= 0),
  active_fence integer NOT NULL DEFAULT 0,
  context jsonb NOT NULL DEFAULT '[]',
  final jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,node_run_id,run_id,workspace_id),
  FOREIGN KEY(node_run_id,run_id,workspace_id) REFERENCES node_runs(id,run_id,workspace_id)
);
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  node_run_id uuid NOT NULL,
  agent_run_id uuid,
  action_key text NOT NULL,
  action jsonb NOT NULL,
  digest text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','EXPIRED','CANCELLED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES users(id),
  reason text,
  UNIQUE(node_run_id,action_key),
  FOREIGN KEY(node_run_id,run_id,workspace_id) REFERENCES node_runs(id,run_id,workspace_id),
  FOREIGN KEY(agent_run_id,node_run_id,run_id,workspace_id) REFERENCES agent_runs(id,node_run_id,run_id,workspace_id)
);
ALTER TABLE ai_usage ADD COLUMN agent_run_id uuid,
  ADD FOREIGN KEY(agent_run_id,node_run_id,run_id,workspace_id) REFERENCES agent_runs(id,node_run_id,run_id,workspace_id);
CREATE UNIQUE INDEX approvals_one_pending_per_node ON approvals(node_run_id) WHERE status='PENDING';
CREATE INDEX approvals_workspace_id_status_created_at_id_idx ON approvals(workspace_id,status,created_at,id);
