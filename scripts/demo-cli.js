import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const BASE_URL = process.env.CHAT_URL || "http://localhost:3000/chat";

async function askOnce(message) {
  const t0 = performance.now();
  let firstTokenMs = null;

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
  let donePayload = null;

  process.stdout.write("\n");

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
      let data = null;
      try {
        data = JSON.parse(dataLines.join("\n"));
      } catch {
        continue;
      }

      if (eventName === "round_start") {
        process.stdout.write(`[round ${data.round}/${data.maxRounds}] `);
      } else if (eventName === "tool_call") {
        const q = data.args?.query ? `("${data.args.query}")` : "";
        process.stdout.write(`tool:${data.name}${q} -> `);
      } else if (eventName === "tool_result") {
        process.stdout.write(`${data.resultCount} hits\n`);
      } else if (eventName === "token") {
        if (firstTokenMs === null) {
          firstTokenMs = Math.round(performance.now() - t0);
          process.stdout.write(`\nAnswer (TTFT ${firstTokenMs}ms): `);
        }
        process.stdout.write(data.text);
      } else if (eventName === "done") {
        donePayload = data;
      }
    }
  }

  const totalMs = Math.round(performance.now() - t0);
  if (donePayload) {
    console.log(
      `\n\n[done] rounds=${donePayload.roundsUsed} tokens=${donePayload.tokensUsed} total=${totalMs}ms citations_valid=${donePayload.citations?.valid}`
    );
  }
}

async function main() {
  const argQuery = process.argv.slice(2).join(" ").trim();
  if (argQuery) {
    await askOnce(argQuery);
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    while (true) {
      const q = (await rl.question("\nrag> ")).trim();
      if (!q) continue;
      if (q === "exit" || q === "quit") break;
      await askOnce(q);
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});