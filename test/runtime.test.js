import test from "node:test";
import assert from "node:assert/strict";
import { runBoundedAgent, verifyCitations, MAX_ROUNDS } from "../src/agent/runtime.js";
import { createAppServer } from "../src/server/server.js";
import { closeRetrievalPool } from "../src/retrieval/search.js";

test.after(async () => {
  await closeRetrievalPool();
});

test("verifyCitations allows retrieved IDs/sources and flags invented ones", () => {
  const allowedIds = new Set(["chunk_001"]);
  const allowedSources = new Set(["notes/article_summary/amzn_rivian_stake.md"]);

const text =
  "Valid [id:chunk_001] and, " +
  "plus fake [id:invented_999] and [source:notes/fake.md].";

  const result = verifyCitations(text, allowedIds, allowedSources);

  assert.equal(result.valid, false);
  assert.deepEqual(result.invalidIds, ["invented_999"]);
  assert.deepEqual(result.invalidSources, ["notes/fake.md"]);
  assert.match(result.sanitizedText, /\[id:chunk_001\]/);
  assert.match(result.sanitizedText, /\[unverified-id:invented_999\]/);
  assert.match(result.sanitizedText, /\[unverified-source:notes\/fake\.md\]/);
});

test("runBoundedAgent enforces max_rounds = 3 even if model keeps requesting tools", async () => {
  let calls = 0;
  const seenAllowTools = [];
  const events = [];

  const stubbornModelStep = async ({ allowTools, round }) => {
    calls += 1;
    seenAllowTools.push({ round, allowTools });

    if (allowTools) {
      return {
        content: "",
        toolCalls: [
          {
            id: `call_${round}`,
            name: "list_by_doc_type",
            args: { docType: "ceo_bio", limit: 2 },
          },
        ],
        usage: { totalTokens: 150 },
      };
    }

    return {
      content: "Final grounded synthesis after hitting round cap.",
      toolCalls: [],
      usage: { totalTokens: 100 },
    };
  };

  const out = await runBoundedAgent({
    input: { message: "Summarize CEO bios" },
    embedFn: async () => new Array(1536).fill(0),
    modelStep: stubbornModelStep,
    emit: (event, data) => events.push({ event, data }),
  });

  assert.equal(calls, MAX_ROUNDS);
  assert.equal(out.roundsUsed, MAX_ROUNDS);
  assert.deepEqual(seenAllowTools, [
    { round: 1, allowTools: true },
    { round: 2, allowTools: true },
    { round: 3, allowTools: false },
  ]);
  assert.ok(out.citations.allowedIdCount > 0);
  assert.equal(events.at(-1)?.event, "done");
});

test("runBoundedAgent stops early when tokenBudget is exceeded", async () => {
  let calls = 0;

  const highTokenModelStep = async ({ allowTools }) => {
    calls += 1;
    return {
      content: allowTools ? "" : "Budget-capped synthesis.",
      toolCalls: allowTools
        ? [{ id: "call_1", name: "list_by_doc_type", args: { docType: "ceo_bio", limit: 1 } }]
        : [],
      usage: { totalTokens: 800 },
    };
  };

  const out = await runBoundedAgent({
    input: { message: "Check token budget", tokenBudget: 600 },
    embedFn: async () => new Array(1536).fill(0),
    modelStep: highTokenModelStep,
    emit: () => {},
  });

  // Round 1 spends 800 (> 600), loop halts before Round 2 and triggers 1 final synthesis
  assert.equal(out.stopReason, "token_budget_exceeded");
  assert.equal(out.roundsUsed, 1);
  assert.equal(calls, 2);
});

test("POST /chat streams valid SSE events and catches invented citations end-to-end", async () => {
  const fakeModelStep = async ({ allowTools }) => {
    if (allowTools) {
      return {
        content: "",
        toolCalls: [
          {
            id: "tc_1",
            name: "list_by_doc_type",
            args: { docType: "ceo_bio", limit: 1 },
          },
        ],
        usage: { totalTokens: 120 },
      };
    }

    return {
      content: "Here is an ungrounded claim [id:hallucinated_id_42].",
      toolCalls: [],
      usage: { totalTokens: 80 },
    };
  };

  const server = createAppServer({
    embedFn: async () => new Array(1536).fill(0),
    modelStep: fakeModelStep,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Test SSE stream" }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);

    const rawStream = await res.text();
    assert.match(rawStream, /event: meta/);
    assert.match(rawStream, /event: tool_call/);
    assert.match(rawStream, /event: tool_result/);
    assert.match(rawStream, /event: done/);

    // Extract the done payload and confirm citation sanitization ran
    const doneMatch = rawStream.match(/event: done\ndata: (.+)\n/);
    assert.ok(doneMatch, "Expected done event frame");
    const donePayload = JSON.parse(doneMatch[1]);

    assert.equal(donePayload.citations.valid, false);
    assert.deepEqual(donePayload.citations.invalidIds, ["hallucinated_id_42"]);
    assert.match(donePayload.answer, /\[unverified-id:hallucinated_id_42\]/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("POST /chat emits VALIDATION_ERROR SSE event on empty message", async () => {
  const server = createAppServer({
    embedFn: async () => new Array(1536).fill(0),
    modelStep: async () => ({ content: "unused", toolCalls: [] }),
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "" }),
    });

    const rawStream = await res.text();
    assert.match(rawStream, /event: error/);
    assert.match(rawStream, /VALIDATION_ERROR/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});