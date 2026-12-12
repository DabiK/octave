import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const routes = new Set(["/openai/v1/responses", "/openai/v1/chat/completions", "/anthropic/v1/messages", "/anthropic/v1/messages?beta=true"]);
// End-to-end protocol metadata only. Never copy caller auth, cookies, Host or forwarding/routing overrides.
// Go accepts x-opencode-session as well as native Codex/Claude conversation headers.
const requestMetadata = new Set([
  "accept", "accept-language", "user-agent", "cache-control", "pragma",
  "x-opencode-session", "x-opencode-session-id", "x-opencode-project", "x-opencode-request", "x-opencode-client",
  "x-opencode-parent-session-id", "x-parent-session-id", "x-session-affinity",
  "session-id", "thread-id", "session_id", "conversation_id", "x-session-id", "x-claude-code-session-id",
  "x-request-id", "x-client-request-id", "client-request-id", "traceparent", "tracestate", "baggage",
  "originator", "version", "openai-beta", "openai-organization", "openai-project",
  "anthropic-version", "anthropic-beta", "anthropic-dangerous-direct-browser-access", "x-app",
  "x-stainless-lang", "x-stainless-package-version", "x-stainless-os", "x-stainless-arch",
  "x-stainless-runtime", "x-stainless-runtime-version", "x-stainless-retry-count", "x-stainless-timeout",
  "x-codex-turn-metadata", "x-codex-turn-state", "x-codex-beta-features", "x-codex-routing-hint", "x-codex-window-id",
  "x-codex-parent-thread-id", "x-openai-subagent", "x-openai-internal-codex-residency",
]);
const responseMetadata = new Set([
  "content-type", "cache-control", "pragma", "expires", "etag", "vary", "retry-after",
  "request-id", "x-request-id", "x-client-request-id", "openai-processing-ms", "openai-version",
  "traceparent", "tracestate", "baggage", "x-codex-turn-state", "x-opencode-session",
]);
const connectionHeaders = (value: string | undefined | null) => new Set((value ?? "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean));
export interface GatewayOptions {
  key: string; model: string;
  // Dependency injection for OFFLINE tests only, never configurable from an incoming request.
  transport?: typeof fetch;
  observe?: (record: { route: string; status: number; model: string; effort: unknown; maxOutput: unknown }) => void;
  observeRejection?: (record: { type: "gateway_rejection"; category: "route" | "model" | "body-too-large" | "request-or-upstream"; status: number }) => void;
}
/** Fixed-origin reverse gateway: no CONNECT, arbitrary URLs, redirects, file serving or API discovery. */
export function gatewayHandler(options: GatewayOptions) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const reject = (status: number, message: string, category: "route" | "model" | "body-too-large" | "request-or-upstream") => {
      options.observeRejection?.({ type: "gateway_rejection", category, status });
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify({ error: message }));
    };
    if (req.method !== "POST" || !routes.has(req.url ?? "")) { reject(403, "Route denied", "route"); return; }
    const route = req.url!;
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    try {
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) { reject(413, "Request too large", "body-too-large"); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString("utf8"), json = JSON.parse(body);
      if (json.model !== options.model) { reject(403, "Model denied", "model"); return; }
      const headers = new Headers({ "content-type": "application/json", "authorization": `Bearer ${options.key}` });
      if (route.startsWith("/anthropic/")) headers.set("x-api-key", options.key);
      const requestHop = connectionHeaders(req.headers.connection);
      for (const [name, value] of Object.entries(req.headers)) {
        if (requestMetadata.has(name) && !requestHop.has(name) && value !== undefined)
          headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const upstream = await (options.transport ?? fetch)(`https://opencode.ai/inference/go${route}`, {
        method: "POST", headers, body, redirect: "error", signal: controller.signal,
      });
      // Chaque connexion a son propre signal. Un transport peut se résoudre après
      // l’expiration de la synthèse, pendant la requête de reprise.
      if (controller.signal.aborted || res.destroyed) {
        await upstream.body?.cancel().catch(() => {});
        return;
      }
      options.observe?.({ route, status: upstream.status, model: json.model,
        effort: json.reasoning?.effort ?? json.output_config?.effort ?? json.reasoning_effort ?? null,
        maxOutput: json.max_output_tokens ?? json.max_completion_tokens ?? json.max_tokens ?? null });
      const responseHop = connectionHeaders(upstream.headers.get("connection"));
      const responseHeaders: Record<string, string> = {};
      for (const [name, value] of upstream.headers) {
        if ((responseMetadata.has(name) || name.startsWith("x-ratelimit-") || name.startsWith("anthropic-ratelimit-")) && !responseHop.has(name))
          responseHeaders[name] = value;
      }
      responseHeaders["content-type"] ??= "application/json";
      // Fetch may decompress upstream bytes. Content-Encoding/Length and hop-by-hop fields are deliberately not copied.
      res.writeHead(upstream.status, responseHeaders);
      if (upstream.body) {
        const reader = upstream.body.getReader();
        await pipeline(Readable.from((async function* () {
          try { for (;;) { const item = await reader.read(); if (item.done) break; yield item.value; } }
          finally { reader.releaseLock(); }
        })()), res);
      } else res.end();
    } catch {
      if (controller.signal.aborted || res.destroyed) return;
      if (!res.headersSent) reject(502, "Gateway upstream failure", "request-or-upstream");
      else res.destroy();
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.OPENCODE_GO_API_KEY?.trim() || process.env.OPENCODE_API_KEY?.trim();
  if (!key || !process.env.CODEBENCH_MODEL) throw new Error("Gateway requires explicit key and model");
  const server = createServer(gatewayHandler({ key, model: process.env.CODEBENCH_MODEL,
    observe: record => process.stdout.write(JSON.stringify(record) + "\n"),
    observeRejection: record => process.stdout.write(JSON.stringify(record) + "\n") }));
  server.listen(8080, "0.0.0.0");
  process.on("SIGTERM", () => server.close(() => process.exit()));
}
