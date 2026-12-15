### Running project locally

# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env

# 3. Run unit tests (no DB required)
node --test test/chunker.test.js test/ingest.test.js

# 4. Start Postgres in Docker
docker compose up -d

# 5. Apply SQL migrations
docker compose exec -T postgres psql -U postgres -d tale_of_two_cities -f - < migrations/001_init_chunks.sql

# 6. Ingest markdown notes into Postgres
node --env-file=.env src/ingestion/ingest.js


# 7. Run a retrieval / hybrid search check
docker compose exec -T postgres psql -U postgres -d tale_of_two_cities -c "
SELECT count(*) AS total_chunks,
       count(*) FILTER (WHERE content ILIKE '%amzn%' OR title ILIKE '%amzn%') AS matching_chunks
FROM chunks;
"

# 8. Start the application server
node --env-file=.env ./src/server/index.js

# 9. Run remaining runtime / integration tests
node --test


<!-- test embedText  with open ai -->

node --input-type=module -e '
import { embedText } from "./src/ingestion/ingest.js";
const vec = await embedText("Rivian investment and capital allocation");
console.log({
  isArray: Array.isArray(vec),
  length: vec.length,
  allFinite: vec.every((n) => typeof n === "number" && Number.isFinite(n)),
  nonZeroCount: vec.filter((n) => n !== 0).length,
  sample: vec.slice(0, 5),
});
'

<!-- add model step with open ai...OPENAI_API_KEY / OPENAI_MODEL -->


1. Retrieval & Hybrid Search Layer (hybrid_search + Deterministic Lookups)

    Combine semantic and lexical search: Query pgvector (halfvec cosine distance via HNSW) alongside Postgres full-text search (tsv via GIN) and metadata filters (metadata via GIN), then merge rankings with Reciprocal Rank Fusion (RRF) so conceptual questions and exact terms (tickers, metrics, names) both surface.

    Add deterministic lookups & fallbacks: Give the agent exact lookup tools (such as fetching by ID/source or filtering by doc_type/section) and a keyword-only fallback if embedding generation fails or times out.

2. Bounded Agent Runtime & SSE Streaming (max_rounds = 3)

    Build the HTTP + SSE server: Expose an endpoint (such as POST /chat) in Node/TypeScript that streams progress and final answers over Server-Sent Events.

    Enforce budgets and guardrails: Validate inputs with Zod, cap tool-calling iterations (max_rounds = 3), track token/latency budgets, and verify that cited sources/IDs actually came back in retrieved tool results rather than being invented.

3. Latency, Tool-Calling & Accuracy Benchmarking

    Test real failure modes: Measure p50/p95 latency across embedding calls, Postgres hybrid queries, and LLM tool rounds; check whether the model picks the right tool, filters metadata properly, and stays grounded in your notes instead of guessing.

    Iterate on chunking & prompts: Compare how section-aware ## chunking, chunk size/overlap, and RRF weighting affect retrieval precision on tricky questions across your transcripts, books, articles, and CEO bios.

4. Optional Extensions Once the Core Works

    Incremental ingestion: Track file content hashes (sha256) so re-running ingestion skips unchanged .md files and only re-embeds modified ones.

    Lightweight UI or CLI client: Add a minimal terminal or web client to watch SSE events (tool_call, tool_result, token, done) in real time while testing queries.


    ====


    Remaining Boxes From Your Original Scope

    Structured Tool-Calling Service: Expose retrieval (and any domain tools) with strict input/output schemas (such as Zod) and deterministic execution so the model calls tools reliably rather than guessing.

    Streaming Responses: Stream tokens/events back to the client (for example via Server-Sent Events or a streaming HTTP response) so users see early progress instead of waiting on a slow full completion.

    Token & Latency Budgets: Set explicit per-request caps (max retrieved chunks, max context characters/tokens, embedding/LLM timeouts, and fallback behavior when a step runs slow or over budget).

    Basic Guardrails: Validate/sanitize inputs, enforce metadata/scope constraints, avoid leaking raw prompt/context clutter, and handle empty or low-confidence retrieval results cleanly.