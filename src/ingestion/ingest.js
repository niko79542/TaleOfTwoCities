import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Pool } from "pg";

const NOTES_DIR = process.env.NOTES_DIR ?? "./notes";
const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/tale_of_two_cities";
const MAX_CHARS_PER_CHUNK = 3200; // ~800 tokens at ~4 chars/token
const OVERLAP_CHARS = 350; // ~10% overlap

const pool = new Pool({ connectionString: DATABASE_URL });

// const EMBEDDING_API_KEY = process.env.OPENAI_API_KEY;
// const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL ?? "text-embedding-3-small";

// async function embedText(text) {
//   if (!EMBEDDING_API_KEY) {
//     throw new Error("Missing OPENAI_API_KEY in environment");
//   }

//   const res = await fetch("https://api.openai.com/v1/embeddings", {
//     method: "POST",
//     headers: {
//       "Content-Type": "application/json",
//       Authorization: `Bearer ${EMBEDDING_API_KEY}`,
//     },
//     body: JSON.stringify({
//       model: EMBEDDING_MODEL,
//       input: text,
//       dimensions: 1536,
//     }),
//   });

//   if (!res.ok) {
//     const body = await res.text();
//     throw new Error(`Embeddings API error (${res.status}): ${body}`);
//   }

//   const data = await res.json();
//   const vector = data?.data?.[0]?.embedding;

//   if (!Array.isArray(vector) || vector.length !== 1536) {
//     throw new Error(`Expected 1536-dim embedding, got ${vector?.length}`);
//   }

//   return vector;
// }

function inferDocType(filePath) {
  const parts = filePath.split(path.sep).map((p) => p.toLowerCase());
  if (parts.includes("transcripts") || parts.includes("transcript"))
    return "transcript";
  if (parts.includes("ceo_bio") || parts.includes("ceo_bios"))
    return "ceo_bio";
  if (
    parts.includes("book_summary") ||
    parts.includes("book_summaries") ||
    parts.includes("books")
  )
    return "book_summary";
  if (
    parts.includes("article_summary") ||
    parts.includes("article_summaries") ||
    parts.includes("articles")
  )
    return "article_summary";
  return "note";
}

function extractTitle(markdown, filePath) {
  const h1Match = markdown.match(/^#\s+(.+)$/m);
  if (h1Match) return h1Match[1].trim();
  return path.basename(filePath, path.extname(filePath));
}

function splitByH2(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections = [];
  let currentSection = "Overview";
  let currentLines = [];

  for (const line of lines) {
    const h2Match = line.match(/^##\s+(.+)$/);
    if (h2Match) {
      if (currentLines.join("\n").trim().length > 0) {
        sections.push({ section: currentSection, bodyLines: currentLines });
      }
      currentSection = h2Match[1].trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }

  if (currentLines.join("\n").trim().length > 0) {
    sections.push({ section: currentSection, bodyLines: currentLines });
  }

  return sections.map((s) => ({
    section: s.section,
    body: s.bodyLines.join("\n").trim(),
  }));
}

function subChunkText(text) {
  if (text.length <= MAX_CHARS_PER_CHUNK) return [text];

  const paragraphs = text.split(/\n\n+/);
  const chunks = [];
  let current = "";

  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length <= MAX_CHARS_PER_CHUNK) {
      current = candidate;
      continue;
    }

    if (current) {
      chunks.push(current.trim());
      const overlap = current.slice(-OVERLAP_CHARS).trim();
      current = overlap ? `${overlap}\n\n${para}` : para;
    } else {
      let start = 0;
      while (start < para.length) {
        const slice = para.slice(start, start + MAX_CHARS_PER_CHUNK).trim();
        if (slice) chunks.push(slice);
        start += Math.max(1, MAX_CHARS_PER_CHUNK - OVERLAP_CHARS);
      }
      current = "";
    }
  }

  if (current.trim().length > 0) {
    if (chunks.length > 0 && current.trim().length < 120) {
      chunks[chunks.length - 1] = `${chunks[chunks.length - 1]}\n\n${current.trim()}`;
    } else {
      chunks.push(current.trim());
    }
  }

  return chunks;
}

async function walkMarkdownFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkMarkdownFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files;
}

function makeId(sourcePath, section, chunkIndex) {
  return crypto
    .createHash("sha256")
    .update(`${sourcePath}::${section}::${chunkIndex}`)
    .digest("hex");
}

// Placeholder embedding generator until you wire your embedding API
async function embedText(_text) {
  return new Array(1536).fill(0);
}

async function run() {
  const files = await walkMarkdownFiles(NOTES_DIR);
  console.log(`Found ${files.length} markdown file(s) in ${NOTES_DIR}`);

  let totalChunks = 0;

  for (const file of files) {
    const raw = await fs.readFile(file, "utf8");
    const title = extractTitle(raw, file);
    const docType = inferDocType(file);
    const sections = splitByH2(raw);

    let chunkIndex = 0;
    for (const sec of sections) {
      const subChunks = subChunkText(sec.body);
      for (const content of subChunks) {
        const id = makeId(file, sec.section, chunkIndex);
        const embedding = await embedText(content);
        const vectorLiteral = `[${embedding.join(",")}]`;
        const metadata = JSON.stringify({ doc_type: docType });

        await pool.query(
          `
          INSERT INTO chunks (id, source_path, title, section, chunk_index, content, embedding, metadata)
          VALUES ($1, $2, $3, $4, $5, $6, $7::halfvec, $8::jsonb)
          ON CONFLICT (id) DO UPDATE SET
            source_path = EXCLUDED.source_path,
            title = EXCLUDED.title,
            section = EXCLUDED.section,
            chunk_index = EXCLUDED.chunk_index,
            content = EXCLUDED.content,
            embedding = EXCLUDED.embedding,
            metadata = EXCLUDED.metadata
          `,
          [id, file, title, sec.section, chunkIndex, content, vectorLiteral, metadata]
        );

        chunkIndex++;
        totalChunks++;
      }
    }
  }

  console.log(`Upserted ${totalChunks} chunk(s) into Postgres.`);
  await pool.end();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});