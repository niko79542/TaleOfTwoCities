import test from "node:test";
import assert from "node:assert/strict";
import {
  hybridSearch,
  keywordSearch,
  getChunkById,
  listChunksBySource,
  listChunksByDocType,
  searchWithFallback,
  closeRetrievalPool,
} from "../src/retrieval/search.js";

test.after(async () => {
  await closeRetrievalPool();
});

test("hybridSearch rejects empty queryText and invalid embedding dimensions", async () => {
  await assert.rejects(
    () => hybridSearch({ queryText: "   ", queryEmbedding: new Array(1536).fill(0) }),
    /queryText must be a non-empty string/
  );

  await assert.rejects(
    () => hybridSearch({ queryText: "rivian", queryEmbedding: [0.1, 0.2] }),
    /Expected 1536-dim embedding, got 2/
  );

  await assert.rejects(
    () =>
      hybridSearch({
        queryText: "rivian",
        queryEmbedding: new Array(1536).fill(Number.NaN),
      }),
    /Invalid number in embedding/
  );
});

test("searchWithFallback degrades to keywordSearch when embedFn fails", async () => {
  const failingEmbed = async () => {
    throw new Error("embedding timeout");
  };

  const res = await searchWithFallback({
    queryText: "rivian",
    embedFn: failingEmbed,
    limit: 3,
  });

  assert.equal(res.degraded, true);
  assert.match(res.fallbackReason, /embedding timeout/);
  assert.ok(Array.isArray(res.results));
  assert.ok(res.results.length > 0);
  assert.equal(res.results[0].retrieval_mode, "keyword_fallback");
});

test("deterministic lookups return null or empty array on misses", async () => {
  const missingChunk = await getChunkById("nonexistent_chunk_id_12345");
  assert.equal(missingChunk, null);

  const missingSource = await listChunksBySource("notes/does_not_exist.md");
  assert.deepEqual(missingSource, []);
});

test("hybridSearch and metadata filters behave cleanly on existing DB", async () => {
  const zeroVec = new Array(1536).fill(0);

  // Lexical hit scoped to a doc_type
  const hits = await hybridSearch({
    queryText: "rivian",
    queryEmbedding: zeroVec,
    metadataFilter: { doc_type: "article_summary" },
    limit: 5,
  });
  assert.ok(hits.length > 0);
  for (const row of hits) {
    assert.equal(row.metadata?.doc_type, "article_summary");
  }

  // Query with words unlikely to match FTS still completes without error
  const noKeywordHits = await hybridSearch({
    queryText: "zxqnonexistentword999",
    queryEmbedding: zeroVec,
    limit: 3,
  });
  assert.ok(Array.isArray(noKeywordHits));

  // Non-matching metadata filter returns []
  const emptyFiltered = await keywordSearch({
    queryText: "rivian",
    metadataFilter: { doc_type: "not_a_real_doc_type" },
    limit: 3,
  });
  assert.deepEqual(emptyFiltered, []);

  const bios = await listChunksByDocType({ docType: "ceo_bio", limit: 10 });
  assert.ok(bios.length >= 5);
});