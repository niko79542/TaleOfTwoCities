import http from "node:http";
import { ZodError } from "zod";
import { runBoundedAgent } from "../agent/runtime.js";

function createSseEmitter(res) {
  return (eventName, payload) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
}

export function createAppServer({ embedFn, modelStep }) {
  return http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method !== "POST" || req.url !== "/chat") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    let rawBody = "";
    for await (const chunk of req) {
      rawBody += chunk;
      if (rawBody.length > 64_000) {
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Payload too large" }));
        return;
      }
    }

    let parsedJson;
    try {
      parsedJson = JSON.parse(rawBody || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON body" }));
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });

    const emit = createSseEmitter(res);
    let clientDisconnected = false;
    req.on("close", () => {
      clientDisconnected = true;
    });

    try {
      await runBoundedAgent({
        input: parsedJson,
        embedFn,
        modelStep,
        emit: (event, data) => {
          if (!clientDisconnected) emit(event, data);
        },
      });
    } catch (err) {
      if (!clientDisconnected) {
        if (err instanceof ZodError) {
          emit("error", { code: "VALIDATION_ERROR", issues: err.issues });
        } else {
          emit("error", { code: "RUNTIME_ERROR", message: err.message });
        }
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });
}