import { Pool } from "pg";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/tale_of_two_cities";

const pool = new Pool({ connectionString: DATABASE_URL });

const RRF_K = 60;
const CANDIDATE_LIMIT = 50;

function formatVectorLiteral(embedding) {
  if (!Array.isArray(embedding) || embedding.length !== 1536) {
    throw new Error(`Expected 1536-dim embedding, got ${embedding?.length}`);
  }
  for (let i = 0; i < embedding.length; i++) {
    if (typeof embedding[i] !== "number" || !Number.isFinite(embedding[i])) {
      throw new Error(`Invalid number in embedding at index ${i}`);
    }
  }
  return `[${embedding.join(",")}]`;
}

/**
 * Combines pgvector cosine ranking and Postgres full-text search (tsv)
 * using Reciprocal Rank Fusion (RRF), scoped by optional JSONB metadata filter.
 */
export async function hybridSearch({
  queryText,
  queryEmbedding,
  metadataFilter = null,
  limit = 6,
}) {
  const cleanQuery = (queryText ?? "").trim();
  if (!cleanQuery) {
    throw new Error("queryText must be a non-empty string");
  }

  const vectorLiteral = formatVectorLiteral(queryEmbedding);
  const filterJson = metadataFilter ? JSON.stringify(metadataFilter) : null;
  const safeLimit = Math.min(Math.max(Number(limit) || 6, 1), 25);

  const sql = `
    WITH filtered AS (
      SELECT
        id,
        source_path,
        title,
        section,
        chunk_index,
        content,
        metadata,
        embedding,
        tsv
      FROM chunks
      WHERE ($2::jsonb IS NULL OR metadata @> $2::jsonb)
    ),
    vec_ranked AS (
      SELECT
        id,
        ROW_NUMBER() OVER (ORDER BY embedding <=> $1::halfvec ASC) AS vec_rank,
        1 - (embedding <=> $1::halfvec) AS cosine_sim
      FROM filtered
      ORDER BY embedding <=> $1::halfvec ASC
      LIMIT ${CANDIDATE_LIMIT}
    ),
    fts_ranked AS (
      SELECT
        id,
        ROW_NUMBER() OVER (
          ORDER BY ts_rank_cd(tsv, websearch_to_tsquery('english', $3)) DESC
        ) AS fts_rank,
        ts_rank_cd(tsv, websearch_to_tsquery('english', $3)) AS fts_score
      FROM filtered
      WHERE tsv @@ websearch_to_tsquery('english', $3)
      ORDER BY ts_rank_cd(tsv, websearch_to_tsquery('english', $3)) DESC
      LIMIT ${CANDIDATE_LIMIT}
    ),
    merged AS (
      SELECT
        COALESCE(v.id, f.id) AS id,
        COALESCE(1.0 / (${RRF_K} + v.vec_rank), 0.0) +
          COALESCE(1.0 / (${RRF_K} + f.fts_rank), 0.0) AS rrf_score,
        v.vec_rank,
        f.fts_rank,
        v.cosine_sim,
        f.fts_score
      FROM vec_ranked v
      FULL OUTER JOIN fts_ranked f ON v.id = f.id
    )
    SELECT
      c.id,
      c.source_path,
      c.title,
      c.section,
      c.chunk_index,
      c.metadata,
      c.content,
      m.rrf_score,
      m.vec_rank,
      m.fts_rank,
      m.cosine_sim,
      m.fts_score,
      'hybrid_rrf'::text AS retrieval_mode
    FROM merged m
    JOIN chunks c ON c.id = m.id
    ORDER BY m.rrf_score DESC
    LIMIT $4;
  `;



  const { rows } = await pool.query(sql, [
    vectorLiteral,
    filterJson,
    cleanQuery,
    safeLimit,
  ]);
  return rows;
}

/**
 * Fallback when embedding generation fails, times out, or is unavailable.
 * Uses Postgres full-text search + optional metadata filter.
 */
export async function keywordSearch({
  queryText,
  metadataFilter = null,
  limit = 6,
}) {
  const cleanQuery = (queryText ?? "").trim();
  if (!cleanQuery) {
    throw new Error("queryText must be a non-empty string");
  }

  const filterJson = metadataFilter ? JSON.stringify(metadataFilter) : null;
  const safeLimit = Math.min(Math.max(Number(limit) || 6, 1), 25);

  const sql = `
    SELECT
      id,
      source_path,
      title,
      section,
      chunk_index,
      metadata,
      content,
      ts_rank_cd(tsv, websearch_to_tsquery('english', $2)) AS fts_score,
      'keyword_fallback'::text AS retrieval_mode
    FROM chunks
    WHERE ($1::jsonb IS NULL OR metadata @> $1::jsonb)
      AND tsv @@ websearch_to_tsquery('english', $2)
    ORDER BY fts_score DESC
    LIMIT $3;
  `;

  const { rows } = await pool.query(sql, [filterJson, cleanQuery, safeLimit]);
  return rows;
}

/**
 * Deterministic lookup by exact chunk ID.
 */
export async function getChunkById(id) {
  if (!id || typeof id !== "string") {
    throw new Error("id must be a non-empty string");
  }

  const { rows } = await pool.query(
    `
    SELECT id, source_path, title, section, chunk_index, metadata, content
    FROM chunks
    WHERE id = $1;
    `,
    [id]
  );

  return rows[0] ?? null;
}

/**
 * Deterministic listing of all chunks for a given source_path in reading order.
 */
export async function listChunksBySource(sourcePath) {
  if (!sourcePath || typeof sourcePath !== "string") {
    throw new Error("sourcePath must be a non-empty string");
  }

  const { rows } = await pool.query(
    `
    SELECT id, source_path, title, section, chunk_index, metadata, content
    FROM chunks
    WHERE source_path = $1
    ORDER BY chunk_index ASC;
    `,
    [sourcePath]
  );

  return rows;
}

/**
 * Deterministic listing filtered by doc_type (and optional section).
 */
export async function listChunksByDocType({ docType, section = null, limit = 20 }) {
  if (!docType || typeof docType !== "string") {
    throw new Error("docType must be a non-empty string");
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const filterObj = section ? { doc_type: docType } : { doc_type: docType };

  const { rows } = await pool.query(
    `
    SELECT id, source_path, title, section, chunk_index, metadata, content
    FROM chunks
    WHERE metadata @> $1::jsonb
      AND ($2::text IS NULL OR section ILIKE $2)
    ORDER BY source_path ASC, chunk_index ASC
    LIMIT $3;
    `,
    [JSON.stringify(filterObj), section, safeLimit]
  );

  return rows;
}

export async function closeRetrievalPool() {
  await pool.end();
}

export async function searchWithFallback({
  queryText,
  embedFn,
  metadataFilter = null,
  limit = 6,
}) {
  try {
    const queryEmbedding = await embedFn(queryText);
    const results = await hybridSearch({
      queryText,
      queryEmbedding,
      metadataFilter,
      limit,
    });
    return { results, degraded: false };
  } catch (err) {
    console.warn("Embedding failed, falling back to keywordSearch:", err.message);
    const results = await keywordSearch({
      queryText,
      metadataFilter,
      limit,
    });
    return { results, degraded: true, fallbackReason: err.message };
  }
}