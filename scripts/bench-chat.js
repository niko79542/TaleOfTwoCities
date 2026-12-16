import { performance } from "node:perf_hooks";

const BASE_URL = process.env.CHAT_URL || "http://localhost:3000/chat";
const RUNS_PER_QUERY = Number(process.env.RUNS_PER_QUERY || 2);

const QUERIES = [
  "What do my notes say about Rivian investment and capital allocation?",
  "Summarize my notes on capital allocation and value investing.",
  "What do my notes say about margin of safety and intrinsic value?",
  "What happened in the 1987 stock market crash and 1994 bond market crisis?",
  "What do my notes say about long-term compounding and competitive moat?",
  "Do my notes mention anything about municipal bond defaults?",
];

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function summarize(label, arr) {
  const p50 = percentile(arr, 0.5).toFixed(1);
  const p95 = percentile(arr, 0.95).toFixed(1);
  const p99 = percentile(arr, 0.99).toFixed(1);
  const max = Math.max(...arr).toFixed(1);
  console.log(
    `${label.padEnd(14)} | p50: ${p50.padStart(8)} ms | p95: ${p95.padStart(8)} ms | p99: ${p99.padStart(8)} ms | max: ${max.padStart(8)} ms`
  );
}

async function runSingleChat(message) {
  const t0 = performance.now();
  let tFirstToken = null;
  let lastRoundStart = null;
  let llmAccumMs = 0;
  let doneData = null;

  const res = await fetch(BASE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} from ${BASE_URL}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      let eventName = "message";
      const dataLines = [];

      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }

      if (dataLines.length === 0) continue;
      let payload = null;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }

      const now = performance.now();

      if (eventName === "round_start") {
        lastRoundStart = now;
      } else if (eventName === "tool_call" && lastRoundStart !== null) {
        llmAccumMs += now - lastRoundStart;
        lastRoundStart = null;
      } else if (eventName === "token") {
        if (tFirstToken === null) tFirstToken = now - t0;
      } else if (eventName === "done") {
        if (lastRoundStart !== null) {
          llmAccumMs += now - lastRoundStart;
          lastRoundStart = null;
        }
        doneData = payload;
      }
    }
  }

  const totalMs = performance.now() - t0;
  return {
    totalMs,
    ttftMs: tFirstToken ?? totalMs,
    llmMs: llmAccumMs,
    roundsUsed: doneData?.roundsUsed ?? 0,
    tokensUsed: doneData?.tokensUsed ?? 0,
  };
}

async function main() {
  const totalTimes = [];
  const ttftTimes = [];
  const llmTimes = [];
  const rounds = [];
  const tokens = [];

  for (let r = 0; r < RUNS_PER_QUERY; r++) {
    for (const q of QUERIES) {
      const m = await runSingleChat(q);

    // console.log(
    // `run=${r + 1} | rounds=${m.roundsUsed} | llm=${m.llmMs.toFixed(0).padStart(5)}ms | ttft=${m.ttftMs.toFixed(0).padStart(5)}ms | total=${m.totalMs.toFixed(0).padStart(5)}ms | ${q}`
    // );
      totalTimes.push(m.totalMs);
      ttftTimes.push(m.ttftMs);
      llmTimes.push(m.llmMs);
      rounds.push(m.roundsUsed);
      tokens.push(m.tokensUsed);
    }
  }

  console.log(`\nSamples: ${totalTimes.length} (${QUERIES.length} queries x ${RUNS_PER_QUERY} runs)\n`);
  summarize("llm_ms", llmTimes);
  summarize("ttft_ms", ttftTimes);
  summarize("total_ms", totalTimes);

  const avgRounds = (rounds.reduce((a, b) => a + b, 0) / rounds.length).toFixed(2);
  const avgTokens = Math.round(tokens.reduce((a, b) => a + b, 0) / tokens.length);
  console.log(`\nAvg roundsUsed: ${avgRounds} | Avg tokensUsed: ${avgTokens}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});