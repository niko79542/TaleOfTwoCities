CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE chunks (
  id text PRIMARY KEY,
  source_path text NOT NULL,
  title text NOT NULL,
  section text,
  chunk_index integer NOT NULL,
  content text NOT NULL,
  embedding halfvec(1536),
  tsv tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(section, '') || ' ' || content)
  ) STORED,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_chunks_embedding_hnsw ON chunks USING hnsw (embedding halfvec_cosine_ops);
CREATE INDEX idx_chunks_tsv_gin ON chunks USING gin (tsv);
CREATE INDEX idx_chunks_metadata_gin ON chunks USING gin (metadata jsonb_path_ops);