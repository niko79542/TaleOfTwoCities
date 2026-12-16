import { performance } from "node:perf_hooks";
import { embedText } from "../src/ingestion/ingest.js";
import { hybridSearch, closeRetrievalPool } from "../src/retrieval/search.js";

const QUERIES = [
  "Rivian",
  "Rivian investment and capital allocation",
  "Amazon stake in Rivian IPO valuation",
  "capital allocation and value investing",
  "margin of safety and intrinsic value",
  "bond market crisis and interest rates",
  "stock market crash volatility and liquidity",
  "management quality and competitive moat",
  "long-term compounding and reinvestment",
  "fiduciary duty and risk management",
  "macroeconomic cycles and credit tightening",
  "equity valuation multiples and cash flow",
];

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function summarize(label, arr) {
  const p50 = percentile(arr, 0.5).toFixed(2);
  const p95 = percentile(arr, 0.95).toFixed(2);
  const p99 = percentile(arr, 0.99).toFixed(2);
  const max = Math.max(...arr).toFixed(2);
  console.log(`${label.padEnd(14)} | p50: ${p50.padStart(7)} ms | p95: ${p95.padStart(7)} ms | p99: ${p99.padStart(7)} ms | max: ${max.padStart(7)} ms`);
}

async function main() {
  const runsPerQuery = Number(process.env.RUNS_PER_QUERY || 2);
  const embedTimes = [];
  const dbTimes = [];
  const totalTimes = [];

  for (let r = 0; r < runsPerQuery; r++) {
    for (const queryText of QUERIES) {
      const t0 = performance.now();

      const tEmbedStart = performance.now();
      const queryEmbedding = await embedText(queryText);
      const embedMs = performance.now() - tEmbedStart;

      const tDbStart = performance.now();
      await hybridSearch({ queryText, queryEmbedding, limit: 6 });
      const dbMs = performance.now() - tDbStart;

      const totalMs = performance.now() - t0;

      embedTimes.push(embedMs);
      dbTimes.push(dbMs);
      totalTimes.push(totalMs);
    }
  }

  console.log(`\nSamples: ${totalTimes.length} (${QUERIES.length} queries x ${runsPerQuery} runs)\n`);
  summarize("embed_ms", embedTimes);
  summarize("db_hybrid_ms", dbTimes);
  summarize("total_ms", totalTimes);

  await closeRetrievalPool();
}

main().catch(async (err) => {
  console.error(err);
  await closeRetrievalPool();
  process.exit(1);
});