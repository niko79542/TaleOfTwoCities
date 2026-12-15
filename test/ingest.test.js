import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  inferDocType,
  extractTitle,
  splitByH2,
  subChunkText,
  makeChunkId,
} from "../src/ingestion/chunker.js";
import { run } from "../src/ingestion/ingest.js";

test("inferDocType maps known folders and falls back to note", () => {
  assert.equal(
    inferDocType(path.join("notes", "transcripts", "ep1.md")),
    "transcript"
  );
  assert.equal(
    inferDocType(path.join("notes", "ceo_bio", "ceo.md")),
    "ceo_bio"
  );
  assert.equal(
    inferDocType(path.join("notes", "book_summary", "book.md")),
    "book_summary"
  );
  assert.equal(
    inferDocType(path.join("notes", "article_summary", "art.md")),
    "article_summary"
  );
  assert.equal(
    inferDocType(path.join("notes", "random", "misc.md")),
    "note"
  );
});

test("extractTitle prefers H1 and falls back to filename without extension", () => {
  assert.equal(extractTitle("# My Heading\n\nBody text", "fallback.md"), "My Heading");
  assert.equal(extractTitle("No H1 here\n\nBody text", "notes/my-doc.md"), "my-doc");
});

test("splitByH2 handles Overview, CRLF, and multiple H2 sections", () => {
  const md =
    "# Title\r\n\r\nIntro line\r\n\r\n## Section One\r\n\r\nFirst body\r\n\r\n## Section Two\r\n\r\nSecond body";
  const sections = splitByH2(md);

  assert.deepEqual(sections, [
    { section: "Overview", body: "# Title\n\nIntro line" },
    { section: "Section One", body: "First body" },
    { section: "Section Two", body: "Second body" },
  ]);
});

test("subChunkText splits long sections with overlap and merges tiny tails", () => {
  const shortText = "Short section";
  assert.deepEqual(subChunkText(shortText, { maxChars: 100, overlapChars: 10 }), [
    "Short section",
  ]);

  const p1 = "A".repeat(80);
  const p2 = "B".repeat(80);
  const tail = "C".repeat(20); // < 120 chars when merged or tested with small limit
  const chunks = subChunkText(`${p1}\n\n${p2}\n\n${tail}`, {
    maxChars: 90,
    overlapChars: 15,
  });

  assert.ok(chunks.length >= 2);
  assert.ok(chunks[1].startsWith("A".repeat(15)));
});

test("makeChunkId is deterministic and sensitive to inputs", () => {
  const idA = makeChunkId("a.md", "Overview", 0);
  const idB = makeChunkId("a.md", "Overview", 0);
  const idDifferentIndex = makeChunkId("a.md", "Overview", 1);

  assert.equal(idA, idB);
  assert.notEqual(idA, idDifferentIndex);
  assert.match(idA, /^[0-9a-f]{64}$/);
});

test("run walks markdown files in temp dir and upserts via injected db and embedFn", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ingest-test-"));
  const subDir = path.join(tmpDir, "article_summary");
  await fs.mkdir(subDir, { recursive: true });
  await fs.writeFile(
    path.join(subDir, "sample.md"),
    "# Sample Article\n\n## Summary\n\nKey takeaway here.",
    "utf8"
  );

  const queries = [];
  const mockDb = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rowCount: 1 };
    },
  };
  const mockEmbed = async () => new Array(1536).fill(0.01);

  try {
    const result = await run({
      notesDir: tmpDir,
      db: mockDb,
      embedFn: mockEmbed,
    });

    assert.equal(result.fileCount, 1);
    assert.equal(result.totalChunks, 2);
    assert.equal(queries.length, 2);
    assert.equal(queries[0].params[2], "Sample Article");
    assert.equal(queries[0].params[3], "Overview");
    assert.deepEqual(JSON.parse(queries[0].params[7]), {
      doc_type: "article_summary",
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});