# Tale of Two Cities — Hybrid RAG & Bounded Agent Runtime

A Node.js (ESM) and PostgreSQL (`pgvector`) Retrieval-Augmented Generation service combining dense vector search, full-text search with Reciprocal Rank Fusion (RRF), deterministic/keyword fallbacks, a bounded tool-calling agent (`max_rounds = 3`), and Server-Sent Events (SSE) streaming.

## Query Demo

![Server query demo](assets/query-demo.gif)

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

```

### Troubleshooting

```bash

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

```

### Benchmarking

+ Retrieval time to hit OpenAI APIs dwarfed response times for sample database of this size
+ While chunk size created limitations on POST /chat response times.
+ In order to reduce costs we could place additional limits on rounds called to the llm 
+ Longer questions requiring multiple chunks of context passed to the LLM slowed down response times and increased cost.  
+ For this, we could truncate text per chunk.
+ We can also instruct the agent to "Keep answers concise and well-structured, citing only retrieved chunk IDs or source paths."

```bash

# Benchmarking embedding LLM Call vs postgres hybrid search (tsv and halfvec)

$ node --env-file=.env ./scripts/bench-retrieval.js

Samples: 24 (12 queries x 2 runs)

embed_ms       | p50:  296.42 ms | p95: 1081.85 ms | p99: 1093.66 ms | max: 1093.66 ms
db_hybrid_ms   | p50:    8.39 ms | p95:   27.65 ms | p99:  123.83 ms | max:  123.83 ms
total_ms       | p50:  305.06 ms | p95: 1102.88 ms | p99: 1109.50 ms | max: 1109.50 ms

# Monitor Time to Frist Token, Tokens Used, Average Rounds used

$ node --env-file=.env ./src/server/index.js
$ node --env-file=.env ./scripts/bench-chat.js

Samples: 12 (6 queries x 2 runs)

llm_ms         | p50:   8659.2 ms | p95:  15447.6 ms | p99:  15447.6 ms | max:  15447.6 ms
ttft_ms        | p50:   8696.5 ms | p95:  15467.2 ms | p99:  15467.2 ms | max:  15467.2 ms
total_ms       | p50:   8696.6 ms | p95:  15467.6 ms | p99:  15467.6 ms | max:  15467.6 ms

Avg roundsUsed: 2.50 | Avg tokensUsed: 9111

```

# Investigating Response times

### Does rounds used or certain types of questions result in increased response times?
+ Is response times based on questions we have no relevant chunks for ?  
+ Or is it a factor of the size of the chunks/context required to be passed to the llm?

```bash

$ node --env-file=.env ./scripts/bench-chat.js
run=1 | rounds=3 | llm= 5971ms | ttft= 6142ms | total= 6143ms | What do my notes say about Rivian investment and capital allocation?

run=1 | rounds=2 | llm=10841ms | ttft=10854ms | total=10854ms | Summarize my notes on capital allocation and value investing.

run=1 | rounds=3 | llm=11630ms | ttft=11673ms | total=11674ms | What do my notes say about margin of safety and intrinsic value?

run=1 | rounds=2 | llm=14523ms | ttft=14539ms | total=14539ms | What happened in the 1987 stock market crash and 1994 bond market crisis?

run=1 | rounds=2 | llm= 9386ms | ttft= 9419ms | total= 9419ms | What do my notes say about long-term compounding and competitive moat?

run=1 | rounds=2 | llm= 2851ms | ttft= 2866ms | total= 2866ms | Do my notes mention anything about municipal bond defaults?

run=2 | rounds=3 | llm= 4692ms | ttft= 4710ms | total= 4710ms | What do my notes say about Rivian investment and capital allocation?

run=2 | rounds=2 | llm=10631ms | ttft=10655ms | total=10656ms | Summarize my notes on capital allocation and value investing.

```