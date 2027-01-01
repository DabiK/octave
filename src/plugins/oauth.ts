// OAuth MCP sur un profil d'éditeur épinglé, jamais sur une URL importée.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import { AgentRunError } from "../agent-run.ts";
import { OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema, type OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

export interface Provider {
  resource: string; issuer: string; authorization: string; token: string; registration: string; revocation: string; scopes: string[];
}
export interface Credentials {
  resource: string; issuer: string; client: string; access: string; refresh: string; expires: number;
}
function check(ok: unknown): asserts ok { if (!ok) throw new Error("Invalid OAuth response."); }
const random = () => randomBytes(32).toString("base64url");

/** Exact even for redirects, errors and requests initiated by the SDK. Limit decompressed bytes. */
export function pinned(endpoint: string, signal: AbortSignal, limit = 65536) {
  return async (input: string | URL, options?: RequestInit) => {
    check(String(input) === endpoint);
    const timeout = AbortSignal.timeout(12_000);
    const stop = AbortSignal.any([signal, timeout, ...options?.signal ? [options.signal] : []]);
    stop.throwIfAborted();
    const response = await fetch(endpoint, { ...options, signal: stop, credentials: "omit", redirect: "error" });
    if (!response.body) return response;
    let size = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) { size += chunk.length; check(size <= limit); controller.enqueue(chunk); },
    }));
    return new Response(body, { status: response.status, headers: response.headers });
  };
}
async function discover(p: Provider, signal: AbortSignal) {
  const get = async (address: string) => {
    const res = await pinned(address, signal)(address);
    check(res.ok); return res.json();
  };
  const resource = new URL(p.resource), issuer = new URL(p.issuer);
  const info = OAuthProtectedResourceMetadataSchema.parse(await get(`${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`));
  check(info.resource === p.resource && info.authorization_servers?.length === 1 && info.authorization_servers[0] === p.issuer &&
    p.scopes.every(scope => info.scopes_supported?.includes(scope)));
  const meta = OAuthMetadataSchema.parse(await get(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`));
  check(meta.issuer === p.issuer && meta.registration_endpoint === p.registration && meta.token_endpoint === p.token &&
    meta.authorization_endpoint === p.authorization && meta.revocation_endpoint === p.revocation &&
    meta.code_challenge_methods_supported?.includes("S256") && meta.token_endpoint_auth_methods_supported?.includes("none"));
  return meta;
}

// L'interface n'obtient qu'un lien de départ local et éphémère. Ni état, ni code, ni jeton.
/** `named` : le service a promis de se nommer au retour. `again` : la personne peut rouvrir la page tant qu'elle n'est pas revenue. */
export async function browser(issuer: string, signal: AbortSignal, { named = false, again = false } = {}) {
  const state = random(), launch = `/start/${random()}`;
  let url: URL | undefined, started = false, finished = false;
  let resolveCode!: (value: string) => void, rejectCode!: (error: Error) => void;
  const code = new Promise<string>((ok, fail) => { resolveCode = ok; rejectCode = fail; });
  void code.catch(() => {});
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer"); res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.setHeader("Connection", "close"); res.setHeader("Content-Type", "text/plain; charset=utf-8");
    const reject = () => res.writeHead(400).end("Invalid sign-in request.");
    if (finished || signal.aborted || req.method !== "GET" || req.headers.host !== host || !req.url || req.url.length > 8192) return reject();
    if ((!started || again) && req.url === launch && url) {
      started = true; res.writeHead(302, { Location: url.href }).end(); return;
    }
    if (!started || !req.url.startsWith("/callback?") || req.url.includes("#")) return reject();
    const args = new URLSearchParams(req.url.slice(10));
    if (["code", "state", "iss", "error"].some(k => args.getAll(k).length > 1) || args.get("state") !== state ||
        args.has("iss") && args.get("iss") !== issuer || args.has("code") === args.has("error")) return reject();
    const value = args.get("code");
    if (value !== null && !/^[!-~]{1,6000}$/.test(value)) return reject();
    finished = true;
    if (named && value && !args.has("iss")) {
      res.writeHead(400).end("Return to Octave. This sign-in was not accepted.");
      rejectCode(new AgentRunError(`${new URL(issuer).host} did not identify itself when you came back. Nothing was kept. Start again, or use a key.`)); return;
    }
    res.end("Return to Octave to check the connection. You can close this tab.");
    if (value) resolveCode(value); else rejectCode(new Error("Sign-in declined."));
  });
  server.maxConnections = 8; server.setTimeout(5000);
  let host: string;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address(); check(address && typeof address !== "string");
  host = `127.0.0.1:${address.port}`;
  const close = () => {
    signal.removeEventListener("abort", close); server.close(); server.closeAllConnections();
    rejectCode(new Error("Sign-in stopped."));
  };
  signal.addEventListener("abort", close, { once: true });
  return { state, redirectUrl: `http://${host}/callback`, link: `http://${host}${launch}`, close,
    receive(target: URL) { url = target; return code; } };
}

function bound(p: Provider, c: Credentials) {
  check(c.issuer === p.issuer && c.resource === p.resource && /^[A-Za-z0-9._~-]{1,256}$/.test(c.client));
}
async function credentials(p: Provider, client: string, tokens: OAuthTokens): Promise<Credentials> {
  const c = { issuer: p.issuer, resource: p.resource, client, access: tokens.access_token,
    refresh: tokens.refresh_token ?? "", expires: Date.now() + (tokens.expires_in ?? 0) * 1000 };
  try {
    bound(p, c);
    check(tokens.token_type.toLowerCase() === "bearer" && /^[!-~]{8,16384}$/.test(c.access) && /^[!-~]{8,16384}$/.test(c.refresh) &&
      Number.isSafeInteger(c.expires) && c.expires > Date.now());
    if (tokens.scope !== undefined) {
      const scopes = tokens.scope.split(" ").filter(Boolean);
      check(scopes.every(scope => p.scopes.includes(scope)) && p.scopes.every(scope => scope === "offline_access" || scopes.includes(scope)));
    }
    return c;
  } catch (error) { await revoke(p, c); throw error; }
}
export async function authorize(p: Provider, signal: AbortSignal, ready: (link: string) => void) {
  const metadata = await discover(p, signal), scope = p.scopes.join(" ");
  const local = await browser(p.issuer, signal);
  try {
    signal.throwIfAborted();
    const { state, redirectUrl } = local;
    const clientInformation = await registerClient(p.issuer, { metadata, scope, fetchFn: pinned(p.registration, signal),
      clientMetadata: { client_name: "Octave", redirect_uris: [redirectUrl], token_endpoint_auth_method: "none",
        response_types: ["code"], grant_types: ["authorization_code", "refresh_token"] } });
    check(clientInformation.redirect_uris.length === 1 && clientInformation.redirect_uris[0] === redirectUrl &&
      !clientInformation.client_secret && (clientInformation.token_endpoint_auth_method ?? "none") === "none" &&
      /^[A-Za-z0-9._~-]{1,256}$/.test(clientInformation.client_id));
    const { authorizationUrl, codeVerifier } = await startAuthorization(p.issuer, { metadata, clientInformation,
      state, redirectUrl, scope, resource: p.resource });
    const callback = local.receive(authorizationUrl);
    ready(local.link);
    const authorizationCode = await callback;
    const tokens = await exchangeAuthorization(p.issuer, { metadata, clientInformation, codeVerifier, authorizationCode,
      redirectUri: redirectUrl, resource: p.resource, fetchFn: pinned(p.token, signal) });
    return credentials(p, clientInformation.client_id, tokens);
  } finally { local.close(); }
}
export async function refresh(p: Provider, c: Credentials, signal: AbortSignal) {
  bound(p, c);
  const metadata = await discover(p, signal);
  return credentials(p, c.client, await refreshAuthorization(p.issuer, { metadata, resource: p.resource,
    clientInformation: { client_id: c.client }, refreshToken: c.refresh, fetchFn: pinned(p.token, signal) }));
}
export async function revoke(p: Provider, c: Credentials) {
  bound(p, c);
  const stop = AbortSignal.timeout(5000);
  const results = await Promise.allSettled((["refresh", "access"] as const).map(async key => {
    const body = new URLSearchParams({ token: c[key], token_type_hint: `${key}_token`, client_id: c.client });
    const reply = await pinned(p.revocation, stop)(p.revocation, { method: "POST", body });
    await reply.body?.cancel(); check(reply.ok);
  }));
  return results.every(result => result.status === "fulfilled");
}
