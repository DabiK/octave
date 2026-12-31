import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { demoServer } from "../../src/plugins/notes.ts";

/** Les deux serveurs ont des noms et des résultats distincts : pas de réponse commune codée dans le client. */
export const stdioFixture = { command: process.execPath, args: [join(import.meta.dirname, "stdio.ts"), "City notes", "--offline"],
  cwd: import.meta.dirname, env: { NOTES_CODE: "${env:NOTES_CODE}" }, allowedTools: ["find-city"], timeoutMs: 8000 };

export async function fixtures() {
  const state = { offline: false, delay: undefined as undefined | (() => Promise<void>), requests: 0, redirected: false, authorized: 0, name: "look.up", suffix: " · HTTP" };
  const http = createServer(async (request, response) => {
    state.requests++;
    if (request.url === "/redirect") { response.writeHead(307, { location: "/other" }).end(); return; }
    if (request.url === "/other") state.redirected = true;
    if (request.url !== "/mcp" || request.headers.authorization !== "Bearer demo-local" || request.headers["x-collection"] !== "cities") {
      response.writeHead(403).end(); return;
    }
    if (state.offline) { response.writeHead(503).end(); return; }
    if (state.delay) await state.delay();
    state.authorized++;
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    const server = demoServer(state.name, state.suffix);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.once("close", () => { void server.close(); });
    try { await server.connect(transport); await transport.handleRequest(request, response); }
    catch { response.destroy(); }
  });
  http.listen(0, "127.0.0.1"); await once(http, "listening");
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const servers = {
    "city-local": stdioFixture,
    "city-http": { type: "http", url: `${origin}/mcp`, headers: { Authorization: "Bearer ${input:code}", "X-Collection": "cities" } },
  };
  const inputs = [{ id: "code", type: "promptString", password: true }];
  return { origin, inputs, servers, state, json: JSON.stringify({ servers, inputs }, null, 2),
    close: () => { http.closeAllConnections(); http.close(); } };
}
