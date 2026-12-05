CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE knowledge_bases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  name text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('mock','openai')),
  model text NOT NULL,
  dimension integer NOT NULL CHECK (dimension=256),
  credential jsonb,
  chunk_size integer NOT NULL CHECK (chunk_size BETWEEN 256 AND 4096),
  overlap integer NOT NULL CHECK (overlap BETWEEN 0 AND chunk_size-1),
  version_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,workspace_id),
  FOREIGN KEY(version_id,workflow_id,workspace_id) REFERENCES workflow_versions(id,workflow_id,workspace_id)
);
CREATE INDEX knowledge_bases_workspace_id_created_at_id_idx ON knowledge_bases(workspace_id,created_at,id);
CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  base_id uuid NOT NULL,
  run_id uuid NOT NULL,
  filename text NOT NULL,
  media_type text NOT NULL,
  source bytea NOT NULL CHECK (octet_length(source) BETWEEN 1 AND 184320),
  sha256 text NOT NULL,
  metadata jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  indexed_at timestamptz,
  UNIQUE(id,base_id,workspace_id),
  UNIQUE(base_id,sha256),
  FOREIGN KEY(base_id,workspace_id) REFERENCES knowledge_bases(id,workspace_id) ON DELETE CASCADE,
  FOREIGN KEY(run_id,workspace_id) REFERENCES workflow_runs(id,workspace_id)
);
CREATE INDEX knowledge_documents_run_id_workspace_id_idx ON knowledge_documents(run_id,workspace_id);
CREATE INDEX knowledge_documents_base_id_created_at_id_idx ON knowledge_documents(base_id,created_at,id);
CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL,
  base_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  version integer NOT NULL,
  chunk_index integer NOT NULL,
  text_offset integer NOT NULL,
  page integer,
  text text NOT NULL,
  embedding vector(256) NOT NULL,
  UNIQUE(document_id,version,chunk_index),
  FOREIGN KEY(document_id,base_id,workspace_id) REFERENCES knowledge_documents(id,base_id,workspace_id) ON DELETE CASCADE
);
CREATE INDEX knowledge_chunks_base_id_workspace_id_idx ON knowledge_chunks(base_id,workspace_id);
