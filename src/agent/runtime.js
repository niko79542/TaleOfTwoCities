import { z } from "zod";
import {
  searchWithFallback,
  getChunkById,
  listChunksBySource,
  listChunksByDocType,
} from "../retrieval/search.js";

export const MAX_ROUNDS = 3;
export const DEFAULT_LATENCY_BUDGET_MS = 15_000;
export const DEFAULT_TOKEN_BUDGET = 24_000;

export const ChatRequestSchema = z.object({
  message: z.string().trim().min(1, "message is required").max(4000),
  metadataFilter: z
    .object({
      doc_type: z.enum(["article_summary", "book_summary", "ceo_bio", "transcript"]).optional(),
    })
    .nullable()
    .optional()
    .default(null),
  latencyBudgetMs: z.number().int().min(1000).max(120_000).optional().default(DEFAULT_LATENCY_BUDGET_MS),
  tokenBudget: z.number().int().min(500).max(200_000).optional().default(DEFAULT_TOKEN_BUDGET),
});

const ToolCallSchema = z.object({
  id: z.string().min(1),
  name: z.enum(["search_notes", "get_chunk", "list_source_chunks", "list_by_doc_type"]),
  args: z.record(z.any()),
});

/**
 * Executes a single validated tool call and records allowed chunk IDs & sources.
 */
async function executeTool(call, embedFn, allowedIds, allowedSources) {
  switch (call.name) {
    case "search_notes": {
      const argsSchema = z.object({
        query: z.string().trim().min(1),
        docType: z.enum(["article_summary", "book_summary", "ceo_bio", "transcript"]).optional(),
        limit: z.number().int().min(1).max(10).optional().default(5),
      });
      const parsed = argsSchema.parse(call.args);
      const metadataFilter = parsed.docType ? { doc_type: parsed.docType } : null;
      const out = await searchWithFallback({
        queryText: parsed.query,
        embedFn,
        metadataFilter,
        limit: parsed.limit,
      });
      for (const row of out.results) {
        if (row.id) allowedIds.add(row.id);
        if (row.source_path) allowedSources.add(row.source_path);
      }
      return out;
    }

    case "get_chunk": {
      const parsed = z.object({ id: z.string().trim().min(1) }).parse(call.args);
      const row = await getChunkById(parsed.id);
      if (row?.id) allowedIds.add(row.id);
      if (row?.source_path) allowedSources.add(row.source_path);
      return { chunk: row };
    }

    case "list_source_chunks": {
      const parsed = z.object({ sourcePath: z.string().trim().min(1) }).parse(call.args);
      const rows = await listChunksBySource(parsed.sourcePath);
      for (const row of rows) {
        if (row.id) allowedIds.add(row.id);
        if (row.source_path) allowedSources.add(row.source_path);
      }
      return { chunks: rows };
    }

    case "list_by_doc_type": {
      const parsed = z
        .object({
          docType: z.enum(["article_summary", "book_summary", "ceo_bio", "transcript"]),
          section: z.string().trim().min(1).nullable().optional().default(null),
          limit: z.number().int().min(1).max(25).optional().default(10),
        })
        .parse(call.args);
      const rows = await listChunksByDocType(parsed);
      for (const row of rows) {
        if (row.id) allowedIds.add(row.id);
        if (row.source_path) allowedSources.add(row.source_path);
      }
      return { chunks: rows };
    }
  }
}

/**
 * Verifies bracketed citations like [id:abc123] or [source:notes/foo.md]
 * against IDs and source_paths actually returned by tools during this run.
 */
function extractBracketTags(text, prefix) {
  const values = [];
  let cursor = 0;

  while (cursor < text.length) {
    const start = text.indexOf(prefix, cursor);
    if (start === -1) break;

    const valueStart = start + prefix.length;
    const closeBracket = text.indexOf("]", valueStart);
    if (closeBracket === -1) break;

    const rawValue = text.slice(valueStart, closeBracket).trim();
    if (rawValue.length > 0) {
      values.push(rawValue);
    }

    cursor = closeBracket + 1;
  }

  return values;
}

export function verifyCitations(answerText, allowedIds, allowedSources) {
  const citedIds = extractBracketTags(answerText, "[id:");
  const citedSources = extractBracketTags(answerText, "[source:");

  const invalidIds = citedIds.filter((id) => !allowedIds.has(id));
  const invalidSources = citedSources.filter((src) => !allowedSources.has(src));

  let sanitizedText = answerText;
  for (const badId of invalidIds) {
    sanitizedText = sanitizedText.replaceAll(`[id:${badId}]`, `[unverified-id:${badId}]`);
  }
  for (const badSrc of invalidSources) {
    sanitizedText = sanitizedText.replaceAll(`[source:${badSrc}]`, `[unverified-source:${badSrc}]`);
  }

  return {
    sanitizedText,
    valid: invalidIds.length === 0 && invalidSources.length === 0,
    invalidIds,
    invalidSources,
  };
}

/**
 * Runs a bounded tool-calling loop and emits SSE events via `emit(eventName, data)`.
 * `modelStep` is injected so you can plug in any LLM client or mock it in tests.
 */
export async function runBoundedAgent({
  input,
  embedFn,
  modelStep,
  emit,
}) {
  const parsedInput = ChatRequestSchema.parse(input);
  const startMs = Date.now();

  const allowedIds = new Set();
  const allowedSources = new Set();

  let tokensUsed = 0;
  let round = 0;
  let stopReason = "completed";

  const messages = [
    {
      role: "system",
      content:
        "Answer using retrieved chunks. Cite chunk IDs as [id:...] or paths as. Never invent IDs or sources. If a multi-word search_notes query does not return chunks mentioning a specific entity or topic (such as a company name like \"Rivian\"), call search_notes again with a short, focused query using just that entity name (for example, \"Rivian\").",
    },
    {
      role: "user",
      content: parsedInput.metadataFilter
        ? `${parsedInput.message}\nFilter doc_type: ${parsedInput.metadataFilter.doc_type ?? "any"}`
        : parsedInput.message,
    },
  ];

  emit("meta", {
    maxRounds: MAX_ROUNDS,
    latencyBudgetMs: parsedInput.latencyBudgetMs,
    tokenBudget: parsedInput.tokenBudget,
  });

  let finalDraft = "";

  while (round < MAX_ROUNDS) {
    const elapsedMs = Date.now() - startMs;
    if (elapsedMs >= parsedInput.latencyBudgetMs) {
      stopReason = "latency_budget_exceeded";
      break;
    }
    if (tokensUsed >= parsedInput.tokenBudget) {
      stopReason = "token_budget_exceeded";
      break;
    }

    round += 1;
    const allowTools = round < MAX_ROUNDS;

    emit("round_start", {
      round,
      maxRounds: MAX_ROUNDS,
      allowTools,
      elapsedMs: Date.now() - startMs,
      tokensUsed,
    });

    const stepResult = await modelStep({
      messages,
      allowTools,
      round,
    });

    tokensUsed += Number(stepResult?.usage?.totalTokens ?? 0);

    const rawCalls = Array.isArray(stepResult?.toolCalls) ? stepResult.toolCalls : [];
    if (!allowTools || rawCalls.length === 0) {
      finalDraft = stepResult?.content ?? "";
      if (finalDraft) {
        emit("token", { text: finalDraft });
      }
      stopReason = rawCalls.length > 0 && !allowTools ? "max_rounds_reached" : "completed";
      break;
    }

    for (const rawCall of rawCalls) {
      if (Date.now() - startMs >= parsedInput.latencyBudgetMs) {
        stopReason = "latency_budget_exceeded";
        break;
      }

      const call = ToolCallSchema.parse(rawCall);
      emit("tool_call", { round, callId: call.id, name: call.name, args: call.args });

      const result = await executeTool(call, embedFn, allowedIds, allowedSources);
      emit("tool_result", {
        round,
        callId: call.id,
        name: call.name,
        allowedIdCount: allowedIds.size,
        resultCount: Array.isArray(result?.results)
          ? result.results.length
          : Array.isArray(result?.chunks)
            ? result.chunks.length
            : result?.chunk
              ? 1
              : 0,
      });

      messages.push({
        role: "assistant",
        content: "",
        toolCalls: [call],
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify(result),
      });
    }

    if (stopReason !== "completed") {
      break;
    }
  }

  // If budgets tripped mid-loop without a final answer, synthesize once with tools off
  if (!finalDraft) {
    const synth = await modelStep({
      messages: [
        ...messages,
        {
          role: "user",
          content: "Provide the best grounded answer now using only the retrieved chunks.",
        },
      ],
      allowTools: false,
      round,
    });
    tokensUsed += Number(synth?.usage?.totalTokens ?? 0);
    finalDraft = synth?.content ?? "No answer generated within budget.";
  }

  const citationCheck = verifyCitations(finalDraft, allowedIds, allowedSources);

  const summary = {
    roundsUsed: round,
    maxRounds: MAX_ROUNDS,
    stopReason,
    elapsedMs: Date.now() - startMs,
    latencyBudgetMs: parsedInput.latencyBudgetMs,
    tokensUsed,
    tokenBudget: parsedInput.tokenBudget,
    citations: {
      valid: citationCheck.valid,
      invalidIds: citationCheck.invalidIds,
      invalidSources: citationCheck.invalidSources,
      allowedIdCount: allowedIds.size,
      allowedSourceCount: allowedSources.size,
    },
  };

  emit("done", {
    answer: citationCheck.sanitizedText,
    ...summary,
  });

  return {
    answer: citationCheck.sanitizedText,
    ...summary,
  };
}