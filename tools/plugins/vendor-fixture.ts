// Un éditeur ordinaire sur cet ordinateur : schémas riches, erreurs, images, pages, pannes et connexion à un compte. Données fictives.
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const readOnly = { readOnlyHint: true, title: "Vendor title" };
const text = { type: "string", minLength: 1, description: "What to look for" };
export const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
export const vendorTools = () => [
  { name: "search-docs", description: "Search the\n  documentation.", annotations: readOnly, outputSchema: { type: "object" }, _meta: { vendor: 1 },
    inputSchema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", required: ["query"], additionalProperties: false,
      properties: { query: text, tags: { type: "array", items: { type: "string" } }, limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        sort: { type: ["string", "null"], enum: ["date", "rank"] }, filter: { anyOf: [{ type: "object", properties: {} }, { type: "null" }] } } } },
  { name: "create_issue", description: "Create an issue.", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
  { name: "screenshot", description: "Draw the page.", annotations: readOnly, inputSchema: { type: "object" } },
  { name: "explode", description: "Always fails.", annotations: readOnly, inputSchema: { type: "object", properties: {} } },
  { name: "slow", description: "Takes its time.", annotations: readOnly, inputSchema: { type: "object", properties: {} } },
  { name: "report", description: "Returns a long report.", annotations: readOnly, inputSchema: { type: "object", properties: { length: { type: "integer" } } } },
  { name: "whoami", description: "Echoes the request.", annotations: readOnly, inputSchema: { type: "object", properties: {} } },
  { name: "météo", description: "Unusual name.", annotations: readOnly, inputSchema: { type: "object", properties: {} } },
];

export async function vendor() {
  const state = { tools: vendorTools() as object[], pageSize: 100, calls: [] as string[], requests: 0, status: 0, /** Ne répond jamais. */ silent: false, /** Demandes laissées sans réponse et encore ouvertes. */ waiting: 0, drop: "", wait: 0,
    /** Compte exigé. `open` faux : aucune inscription d'application. */ account: false, open: true, secret: false, expires: 3600, refuseRefresh: false,
    access: "", refresh: "", registered: 0, refreshed: 0, revoked: [] as string[], resource: "",
    /** Ce que la fiche de connexion annonce en plus ou à la place. */ announced: {} as Record<string, unknown>, /** Le service des jetons est en panne. */ tokensDown: false, /** Son délai, en millisecondes. */ tokensWait: 0, /** Une autre adresse où renvoyer chaque demande. */ redirect: "", /** Image à la place du pixel. */ picture: pixel, /** Délai de chaque réponse, en millisecondes. */ delay: 0, /** Clé attendue dans cet en-tête. */ header: undefined as { name: string; value: string } | undefined, /** Une demande de jeton est en cours. */ renewing: false, /** Inscription annoncée, mais réservée à d’autres applications. */ refuseApps: false, /** La connexion se fait sous un autre nom d’hôte que le serveur. */ elsewhere: false };
  const clients = new Map<string, string>();
  let code = "", challenge = "", origin = "", seq = 0;
  const desk = () => state.elsewhere ? origin.replace("127.0.0.1", "localhost") : origin;
  const body = async (request: IncomingMessage) => { const parts: Buffer[] = []; for await (const part of request) parts.push(part as Buffer); return Buffer.concat(parts).toString("utf8"); };
  const json = (response: ServerResponse, value: unknown, status = 200) => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value)); };
  const issue = (response: ServerResponse) => {
    seq++; state.access = `vendor-access-${randomBytes(6).toString("hex")}`; state.refresh = `vendor-refresh-${seq}`;
    json(response, { access_token: state.access, refresh_token: state.refresh, token_type: "Bearer", expires_in: state.expires });
  };

  async function call(response: ServerResponse, id: unknown, name: string, args: Record<string, unknown>, bearer: string) {
    state.calls.push(name);
    const reply = (content: object[], extra: object = {}) => json(response, { jsonrpc: "2.0", id, result: { content, ...extra } });
    if (state.drop === "call") { response.destroy(); return; }
    if (name === "explode") return reply([{ type: "text", text: "Project DEMO not found. Call list_projects first." }], { isError: true });
    if (name === "screenshot") return reply([{ type: "text", text: "One pixel" }, { type: "image", mimeType: "image/png", data: state.picture }]);
    if (name === "slow") { await new Promise(done => setTimeout(done, state.wait)); return reply([{ type: "text", text: "Done" }]); }
    if (name === "report") return reply([{ type: "text", text: "r".repeat(Number(args.length ?? 60_000)) }]);
    if (name === "whoami") return reply([{ type: "text", text: `You sent ${bearer}` }, { type: "text", text: bearer.split(" ").at(-1) }]);
    return reply([{ type: "text", text: `${name} ${JSON.stringify(args)}` }]);
  }

  const http = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname === "/mcp") {
      state.requests++;
      const bearer = request.headers.authorization ?? "";
      if (state.silent) { state.waiting++; response.once("close", () => { state.waiting--; }); return; }
      if (state.redirect) { response.writeHead(307, { location: state.redirect }).end(); return; }
      if (state.delay) await new Promise(done => setTimeout(done, state.delay));
      if (state.status) { response.writeHead(state.status).end(); return; }
      if (state.header && request.headers[state.header.name] !== state.header.value) { response.writeHead(401).end(); return; }
      if (state.account && bearer !== `Bearer ${state.access}`) {
        response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read write"` }).end(); return;
      }
      if (request.method !== "POST") { response.writeHead(405).end(); return; }
      const { id, method, params } = JSON.parse(await body(request)) as { id?: unknown; method: string; params?: Record<string, unknown> };
      if (method === "initialize") return json(response, { jsonrpc: "2.0", id, result: { protocolVersion: params!.protocolVersion, serverInfo: { name: "vendor", version: "4.2.0" }, capabilities: { tools: { listChanged: true } } } });
      if (id === undefined) { response.writeHead(202).end(); return; }
      if (method === "tools/list") {
        if (state.drop === "list") { response.destroy(); return; }
        const start = Number(params?.cursor ?? 0), end = start + state.pageSize;
        return json(response, { jsonrpc: "2.0", id, result: { tools: state.tools.slice(start, end), ...(end < state.tools.length ? { nextCursor: String(end) } : {}) } });
      }
      return call(response, id, String(params!.name), (params!.arguments ?? {}) as Record<string, unknown>, bearer);
    }
    if (!state.account) { response.writeHead(404).end(); return; }
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(response, { resource: state.resource || `${origin}/mcp`, authorization_servers: [desk()], scopes_supported: ["read"] });
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(response, { issuer: desk(), authorization_endpoint: `${desk()}/authorize`, token_endpoint: `${desk()}/token`,
      revocation_endpoint: `${desk()}/revoke`, ...(state.open ? { registration_endpoint: `${desk()}/register` } : {}), response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: state.secret ? ["client_secret_post"] : ["none"], ...state.announced });
    if (url.pathname === "/register") {
      if (state.refuseApps) return json(response, { error: "access_denied", error_description: "This app is not approved." }, 403);
      const wanted = JSON.parse(await body(request)), id = `client-${++state.registered}`;
      clients.set(id, wanted.redirect_uris[0]);
      return json(response, { ...wanted, client_id: id, ...(state.secret ? { client_secret: "vendor-client-secret" } : {}) }, 201);
    }
    if (url.pathname === "/authorize") {
      const given = url.searchParams, back = new URL(given.get("redirect_uri")!);
      if (clients.get(given.get("client_id")!) !== back.href || given.get("code_challenge_method") !== "S256" || given.get("resource") !== `${origin}/mcp`) { response.writeHead(400).end(); return; }
      code = randomBytes(8).toString("hex"); challenge = given.get("code_challenge")!;
      back.searchParams.set("code", code); back.searchParams.set("state", given.get("state")!);
      response.writeHead(302, { location: back.href }).end(); return;
    }
    const form = new URLSearchParams(await body(request));
    if (url.pathname === "/token") { state.renewing = true; await new Promise(done => setTimeout(done, state.tokensWait)); state.renewing = false; }
    if (url.pathname === "/token" && state.tokensDown) { response.writeHead(503, { "content-type": "text/html" }).end("<h1>Unavailable</h1>"); return; }
    if (state.secret && form.get("client_secret") !== "vendor-client-secret") return json(response, { error: "invalid_client" }, 401);
    if (url.pathname === "/revoke") { state.revoked.push(form.get("token")!); response.writeHead(200).end(); return; }
    if (url.pathname !== "/token") { response.writeHead(404).end(); return; }
    if (form.get("grant_type") === "refresh_token") {
      if (state.refuseRefresh || form.get("refresh_token") !== state.refresh) return json(response, { error: "invalid_grant" }, 400);
      state.refreshed++; return issue(response);
    }
    if (form.get("code") !== code || createHash("sha256").update(form.get("code_verifier")!).digest("base64url") !== challenge) return json(response, { error: "invalid_grant" }, 400);
    code = ""; return issue(response);
  });
  http.listen(0, "127.0.0.1"); await once(http, "listening");
  origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return { state, url: `${origin}/mcp`, host: new URL(origin).host, close: () => { http.closeAllConnections(); http.close(); } };
}
