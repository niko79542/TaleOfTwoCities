import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import {
  inferDocType,
  extractTitle,
  splitByH2,
  subChunkText,
  makeChunkId,
} from "./chunker.js";

const NOTES_DIR = process.env.NOTES_DIR ?? "./notes";
const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/tale_of_two_cities";

const pool = new Pool({ connectionString: DATABASE_URL });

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

// Placeholder embedding generator until you wire your embedding API
async function embedText(_text) {
  return new Array(1536).fill(0);
}

export async function run({
  notesDir = NOTES_DIR,
  db = pool,
  embedFn = embedText,
} = {}) {
  const files = await walkMarkdownFiles(notesDir);
  console.log(`Found ${files.length} markdown file(s) in ${notesDir}`);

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
        const id = makeChunkId(file, sec.section, chunkIndex);
        const embedding = await embedFn(content);
        const vectorLiteral = `[${embedding.join(",")}]`;
        const metadata = JSON.stringify({ doc_type: docType });

        await db.query(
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
  if (db === pool) {
    await pool.end();
  }
  return { fileCount: files.length, totalChunks };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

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
