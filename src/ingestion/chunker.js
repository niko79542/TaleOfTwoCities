import path from "node:path";
import crypto from "node:crypto";

export const DEFAULT_MAX_CHARS_PER_CHUNK = 3200;
export const DEFAULT_OVERLAP_CHARS = 350;

export function inferDocType(filePath) {
  const parts = filePath.split(path.sep).map((p) => p.toLowerCase());
  if (parts.includes("transcripts") || parts.includes("transcript")) {
    return "transcript";
  }
  if (parts.includes("ceo_bio") || parts.includes("ceo_bios")) {
    return "ceo_bio";
  }
  if (
    parts.includes("book_summary") ||
    parts.includes("book_summaries") ||
    parts.includes("books")
  ) {
    return "book_summary";
  }
  if (
    parts.includes("article_summary") ||
    parts.includes("article_summaries") ||
    parts.includes("articles")
  ) {
    return "article_summary";
  }
  return "note";
}

export function extractTitle(markdown, filePath) {
  const h1Match = markdown.match(/^#\s+(.+)$/m);
  if (h1Match) return h1Match[1].trim();
  return path.basename(filePath, path.extname(filePath));
}

export function splitByH2(markdown) {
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

export function subChunkText(
  text,
  {
    maxChars = DEFAULT_MAX_CHARS_PER_CHUNK,
    overlapChars = DEFAULT_OVERLAP_CHARS,
  } = {}
) {
  if (text.length <= maxChars) return [text];

  const paragraphs = text.split(/\n\n+/);
  const chunks = [];
  let current = "";

  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }

    if (current) {
      chunks.push(current.trim());
      const overlap = current.slice(-overlapChars).trim();
      current = overlap ? `${overlap}\n\n${para}` : para;
    } else {
      let start = 0;
      while (start < para.length) {
        const slice = para.slice(start, start + maxChars).trim();
        if (slice) chunks.push(slice);
        start += Math.max(1, maxChars - overlapChars);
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

export function makeChunkId(sourcePath, section, chunkIndex) {
  return crypto
    .createHash("sha256")
    .update(`${sourcePath}::${section}::${chunkIndex}`)
    .digest("hex");
}