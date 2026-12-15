# Tale of Two Cities — Hybrid RAG & Bounded Agent Runtime

A Node.js (ESM) and PostgreSQL (`pgvector`) Retrieval-Augmented Generation service combining dense vector search, full-text search with Reciprocal Rank Fusion (RRF), deterministic/keyword fallbacks, a bounded tool-calling agent (`max_rounds = 3`), and Server-Sent Events (SSE) streaming.

## Architecture Overview

* **Hybrid Retrieval (`src/retrieval/search.js`):** Combines semantic similarity (`halfvec` cosine distance via HNSW) and lexical ranking (`tsv` full-text search via GIN) using Reciprocal Rank Fusion, with optional JSON metadata filtering (`doc_type`, `section`, `source_path`). Falls back to keyword search when valid 1536-dimension query embeddings are unavailable or fail.
* **Bounded Agent Runtime (`src/agent/runtime.js`):** Caps tool-calling iterations at `max_rounds = 3`, validates inputs/schemas, tracks execution budgets, and enforces a citation guardrail (`verifyCitations`) so answers only reference chunk IDs returned by retrieval tools during the session.
* **SSE Streaming Server (`src/server/index.js`, `src/server/server.js`):** Exposes `POST /chat` to stream real-time progress and response tokens over Server-Sent Events while catching ungrounded or fabricated citations.
* **Ingestion & Unit Testing (`src/ingestion/`, `test/`):** Splits Markdown notes (`transcripts`, `ceo_bio`, `book_summary`, `article_summary`) into deterministic SHA-256 chunk IDs and separates pure chunking/orchestration logic from I/O for fast `node:test` runs.

## Running Locally

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env

# 3. Run unit tests (no database or network calls required)
node --test test/chunker.test.js test/ingest.test.js

# 4. Start PostgreSQL in Docker
docker compose up -d && docker compose ps

# 5. Apply SQL migrations
docker compose exec -T postgres psql -U postgres -d tale_of_two_cities -f - < migrations/001_init_chunks.sql


# 6. Ingest Markdown notes into PostgreSQL
node --env-file=.env src/ingestion/ingest.js

# 7. Run a retrieval / hybrid search check
node --env-file=.env ./src/retrieval/search.js "your query"

# 8. Start the HTTP / SSE server
node --env-file=.env ./src/server/index.js

# 9. Run remaining runtime / integration tests
node --test

# 10. Chat with the Server

curl -N -X POST http://localhost:3000/chat \
  -H "Content-Type: application/json" \
  -d '{"message":"Summarize my notes"}'


### Troubleshooting

# a.  Restart Docker / PG, Rerun migrations

docker compose down -v
docker compose up -d
docker compose exec -T postgres psql -U postgres -d tale_of_two_cities -f - < migrations/001_init_chunks.sql
node --env-file=.env src/ingestion/ingest.js

# b. example query

docker compose exec -T postgres psql -U postgres -d tale_of_two_cities -c "
SELECT count(*) AS total_chunks,
       count(*) FILTER (WHERE content ILIKE '%amzn%' OR title ILIKE '%amzn%') AS matching_chunks
FROM chunks;
"

# c. Test Sample Query 

## What do my notes say about Rivian investment and capital allocation?

$ node --env-file=.env ./src/server/index.js
$ curl -N -X POST http://localhost:3000/chat   -H "Content-Type: application/json"   -d '{"message":"What do my notes say about Rivian investment and capital allocation?"}'