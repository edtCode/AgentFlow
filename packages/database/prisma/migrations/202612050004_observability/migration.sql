ALTER TABLE workflow_runs ADD COLUMN traceparent text;
CREATE INDEX metrics_events_recent ON execution_events(created_at);
CREATE INDEX metrics_attempts_finished ON task_attempts(completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX metrics_runs_finished ON workflow_runs(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX metrics_usage_recent ON ai_usage(created_at);
CREATE INDEX ai_stale_reservations ON ai_usage(stale_at) WHERE outcome='RESERVED';
CREATE INDEX metrics_approval_decided ON approvals(decided_at) WHERE decided_at IS NOT NULL;
