const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "search_notes",
      description: "Hybrid semantic + keyword search across ingested markdown notes and transcripts.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query or keywords" },
          docType: {
            type: "string",
            enum: ["article_summary", "book_summary", "ceo_bio", "transcript"],
          },
          limit: { type: "integer", minimum: 1, maximum: 10 },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_chunk",
      description: "Fetch a single chunk by exact ID.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_source_chunks",
      description: "Fetch all chunks for a source_path in reading order.",
      parameters: {
        type: "object",
        properties: {
          sourcePath: { type: "string" },
        },
        required: ["sourcePath"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_by_doc_type",
      description: "List chunks filtered by doc_type and optional section.",
      parameters: {
        type: "object",
        properties: {
          docType: {
            type: "string",
            enum: ["article_summary", "book_summary", "ceo_bio", "transcript"],
          },
          section: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
        required: ["docType"],
      },
    },
  },
];

function toOpenAiMessages(messages) {
  return messages.map((m) => {
    if (m.role === "tool") {
      return {
        role: "tool",
        tool_call_id: m.toolCallId,
        content: m.content,
      };
    }
    if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
          },
        })),
      };
    }
    return {
      role: m.role,
      content: m.content ?? "",
    };
  });
}

export function createOpenAiModelStep({
  apiKey = process.env.OPENAI_API_KEY,
  model = process.env.OPENAI_MODEL ?? "gpt-4o-mini",
  baseUrl = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
} = {}) {
  return async function modelStep({ messages, allowTools }) {
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not set");
    }

    const body = {
      model,
      messages: toOpenAiMessages(messages),
      ...(allowTools ? { tools: TOOL_DEFINITIONS, tool_choice: "auto" } : {}),
    };

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`LLM request failed (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const msg = data.choices?.[0]?.message ?? {};
    const toolCalls = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((tc) => ({
          id: tc.id,
          name: tc.function?.name,
          args: JSON.parse(tc.function?.arguments || "{}"),
        }))
      : [];

    return {
      content: typeof msg.content === "string" ? msg.content : "",
      toolCalls,
      usage: {
        totalTokens: data.usage?.total_tokens ?? 0,
      },
    };
  };
}