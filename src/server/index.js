import { createAppServer } from "./server.js";
import { createOpenAiModelStep } from "../agent/modelStep.js";
import { closeRetrievalPool } from "../retrieval/search.js";

const PORT = Number(process.env.PORT ?? 3000);

// Placeholder 1536-dim zero vector until you wire a real embedding provider
const placeholderEmbedFn = async () => new Array(1536).fill(0);

const modelStep = createOpenAiModelStep();
const server = createAppServer({
  embedFn: placeholderEmbedFn,
  modelStep,
});

server.listen(PORT, () => {
  console.log(`Agent SSE server listening on http://localhost:${PORT}`);
});

async function shutdown() {
  server.close();
  await closeRetrievalPool();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);