import type { Json, Workflow } from '../../../shared/src/schemas.js';
export interface Run {
  id: string;
  workspace_id: string;
  workflow_id: string;
  version_id: string;
  status: string;
  input: Json;
  cancel_requested: boolean;
  deadline: Date;
  traceparent?: string | null;
  definition: Workflow;
}
export interface NodeRun {
  id: string;
  run_id: string;
  workspace_id: string;
  node_id: string;
  status: string;
  output: Json;
  ports: string[];
  available_at: Date;
  worker_id: string | null;
  fence: number;
  attempt: number;
  lease_until: Date | null;
  waiting_kind?: 'APPROVAL' | null;
}
