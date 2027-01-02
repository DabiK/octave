// Connexion à un compte pour un serveur importé, selon la découverte MCP standard. Les points de contact viennent du serveur
// que la personne a accepté ; ils sont figés à la connexion et ne servent qu'à lui.
import { randomUUID } from "node:crypto";
import { exchangeAuthorization, extractWWWAuthenticateParams, refreshAuthorization, registerClient, selectClientAuthMethod, startAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import { InvalidClientError, InvalidGrantError, OAuthError, UnauthorizedClientError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema, type OAuthMetadata, type OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { AgentRunError } from "../agent-run.ts";
import { KeyRequired } from "./failure.ts";
import { browser, pinned } from "./oauth.ts";

/** Ce que le serveur publie pour se connecter. `open` faux : il n'accepte pas une application inconnue, il faut une clé. */
export interface Door { host: string; open: boolean; issuer: string; resource?: string; scope?: string; metadata: OAuthMetadata;
  /** Une app déjà enregistrée chez ce service, qui n'en inscrit pas à la volée. */ app?: { id: string; secret: string }; /** Ce qu'il faut demander en plus sur sa page. */ asks?: Record<string, string> }
/** Gardé chiffré. Une clé fournie par la personne n'a que `id` et `access`. */
export interface Access {
  /** Change à chaque connexion : un autre compte demande un nouvel accord. */ id: string;
  access: string; refresh?: string; expires?: number;
  issuer?: string; resource?: string; client?: string; secret?: string; method?: string; token?: string; revoke?: string;
}

const token = /^[!-~]{1,16384}$/, loopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";
const refuse = (message: string): never => { throw new AgentRunError(message); };

/** Une adresse annoncée par le serveur : HTTPS et un vrai nom, jamais une machine du réseau local que lui seul aurait choisie. */
export function trusted(address: string, server: URL): string {
  const url = new URL(address), local = loopback(url.hostname);
  const numeric = /^[\d.]+$|^\[/.test(url.hostname) || !url.hostname.includes(".");
  if (url.username || url.password || url.hash || (local ? !loopback(server.hostname) : url.protocol !== "https:" || numeric && url.hostname !== server.hostname)) throw new Error("Untrusted address.");
  return address;
}
/**
 * Tous les points de contact doivent appartenir à l'émetteur : lui-même ou un sous-domaine. Sinon un serveur malveillant ferait approuver
 * la vraie page d'un autre service, puis échangerait lui-même le code reçu.
 */
function belongs(point: string, issuer: string): boolean {
  const { host } = new URL(point), owner = new URL(issuer).host;
  return host === owner || host.endsWith(`.${owner}`);
}
/** Chez ces hébergeurs, deux noms voisins appartiennent à deux clients. */
const rented = new RegExp(`\\.(?:${["workers.dev", "pages.dev", "vercel.app", "netlify.app", "github.io", "gitlab.io", "onrender.com", "herokuapp.com", "fly.dev", "railway.app", "web.app", "firebaseapp.com", "azurewebsites.net",
  "azurecontainerapps.io", "azure-api.net", "cloudapp.net", "cloudapp.azure.com", "cloudfront.net", "amazonaws.com", "on.aws", "run.app", "appspot.com", "cloudfunctions.net", "ngrok.io", "ngrok.app", "ngrok.dev", "ngrok-free.app", "ngrok-free.dev", "trycloudflare.com", "loca.lt",
  "replit.app", "replit.dev", "deno.dev", "hf.space", "supabase.co", "azurestaticapps.net", "surge.sh", "pythonanywhere.com", "ondigitalocean.app", "atlassian.net", "modal.run", "lovable.app", "auth0.com", "okta.com", "oktapreview.com", "amazoncognito.com", "b2clogin.com", "ciamlogin.com"].map(name => name.replaceAll(".", "\\.")).join("|")})$`, "i");
/** La page de connexion n'est pas sur le site du serveur : c'est permis, mais la personne doit le savoir. */
export function foreign(page: string, server: string): boolean {
  // Un port ne change pas le propriétaire d'un nom. Sur cet ordinateur, c'est un autre programme.
  [page, server] = [page, server].map(host => /\.[a-z][\w-]*:\d+$/i.test(host) ? host.replace(/:\d+$/, "") : host) as [string, string];
  if (rented.test(page) || rented.test(server)) return page !== server;
  const site = (host: string) => { const parts = host.split("."); return /^[\d.]+(?::\d+)?$|^\[/.test(host) ? host : parts.slice(parts.at(-1)!.length === 2 && /^(?:co|com|net|org|gov|edu|ac|or|ne|go|gob|gouv|nom|ltd|plc|sch)$/.test(parts.at(-2) ?? "") ? -3 : -2).join("."); };
  return site(page) !== site(server);
}
async function read(address: string, signal: AbortSignal) {
  const response = await pinned(address, signal)(address, { headers: { Accept: "application/json" } });
  if (!response.ok) { await response.body?.cancel(); return undefined; }
  return response.json().catch(() => undefined) as Promise<unknown>;
}

/** Lecture seule et sans compte : où et comment se connecter à ce serveur. */
export async function locate(address: string, signal: AbortSignal): Promise<Door | undefined> {
  const server = new URL(address), path = server.pathname.replace(/\/$/, "");
  const probe = await pinned(address, signal)(address, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "octave", version: "1" } } }) });
  const asked = extractWWWAuthenticateParams(probe);
  await probe.body?.cancel();
  const named = asked.resourceMetadataUrl?.origin === server.origin ? [asked.resourceMetadataUrl.href] : [];
  let issuer = server.origin, resource: string | undefined, scopes: string[] | undefined;
  for (const place of new Set([...named, `${server.origin}/.well-known/oauth-protected-resource${path}`, `${server.origin}/.well-known/oauth-protected-resource`])) {
    const info = OAuthProtectedResourceMetadataSchema.safeParse(await read(place, signal).catch(() => undefined)).data;
    if (!info) continue;
    // Un jeton demandé pour un autre serveur ne doit pas être remis à celui-ci.
    if (!checkResourceAllowed({ requestedResource: server, configuredResource: info.resource })) return undefined;
    resource = info.resource; scopes = info.scopes_supported; issuer = info.authorization_servers?.[0] ?? issuer;
    break;
  }
  const origin = new URL(trusted(issuer, server)), tail = origin.pathname.replace(/\/$/, "");
  for (const place of [`${origin.origin}/.well-known/oauth-authorization-server${tail}`, `${origin.origin}/.well-known/openid-configuration${tail}`, `${origin.origin}${tail}/.well-known/openid-configuration`]) {
    const metadata = OAuthMetadataSchema.safeParse(await read(place, signal).catch(() => undefined)).data;
    if (!metadata || metadata.issuer.replace(/\/$/, "") !== issuer.replace(/\/$/, "")) continue;
    for (const point of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint, metadata.revocation_endpoint]) if (point && !belongs(trusted(point, server), metadata.issuer)) return undefined;
    const scope = asked.scope ?? scopes?.join(" ");
    return { host: new URL(metadata.authorization_endpoint).host, issuer: metadata.issuer, resource, metadata,
      // Sans PKCE, un autre programme de cet ordinateur pourrait reprendre le code au passage.
      open: !!metadata.registration_endpoint && !!metadata.code_challenge_methods_supported?.includes("S256"),
      ...(scope ? { scope: metadata.scopes_supported?.includes("offline_access") && !scope.split(" ").includes("offline_access") ? `${scope} offline_access` : scope } : {}) };
  }
  return undefined;
}

function granted(base: Omit<Access, "access" | "refresh" | "expires">, tokens: OAuthTokens, previous?: string): Access {
  const refresh = tokens.refresh_token ?? previous, lasts = Number(tokens.expires_in ?? 0);
  if (tokens.token_type.toLowerCase() !== "bearer" || !token.test(tokens.access_token) || refresh !== undefined && !token.test(refresh)) throw new Error("Invalid tokens.");
  return { ...base, access: tokens.access_token, ...(refresh === undefined ? {} : { refresh }), ...(lasts > 0 ? { expires: Date.now() + Math.min(Math.floor(lasts), 10 * 365 * 86_400) * 1000 } : {}) };
}

/** La personne se connecte dans son navigateur. Octave ne voit ni son mot de passe, ni la page. */
export async function signIn(door: Door, signal: AbortSignal, ready: (link: string) => void): Promise<Access> {
  const { metadata, issuer, resource, scope, app, asks = {} } = door, supported = metadata.token_endpoint_auth_methods_supported ?? [];
  const local = await browser(issuer, signal, { named: metadata.authorization_response_iss_parameter_supported === true, again: true });
  try {
    const method = supported.includes("none") ? "none" : supported.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic";
    const clientInformation = app ? { client_id: app.id, client_secret: app.secret } : await registerClient(issuer, { metadata, scope, fetchFn: pinned(metadata.registration_endpoint!, signal),
      clientMetadata: { client_name: "Octave", redirect_uris: [local.redirectUrl], token_endpoint_auth_method: method, response_types: ["code"], grant_types: ["authorization_code", "refresh_token"] } })
      .catch(error => { signal.throwIfAborted(); if (error instanceof OAuthError) throw new KeyRequired(`${door.host} did not accept Octave as an app. Use a key from this service instead.`); return refuse(`${door.host} did not answer. Start again.`); });
    const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, { metadata, clientInformation, state: local.state, redirectUrl: local.redirectUrl, scope, ...(resource ? { resource: new URL(resource) } : {}) });
    for (const [name, value] of Object.entries(asks)) authorizationUrl.searchParams.set(name, value);
    const callback = local.receive(authorizationUrl);
    ready(local.link);
    const authorizationCode = await callback;
    const tokens = await exchangeAuthorization(issuer, { metadata, clientInformation, codeVerifier, authorizationCode, redirectUri: local.redirectUrl,
      ...(resource ? { resource: new URL(resource) } : {}), fetchFn: pinned(metadata.token_endpoint, signal) });
    // La personne peut décocher un droit sur la page : le plugin échouerait plus tard, sans dire pourquoi.
    const given = tokens.scope?.split(" ");
    if (app && given && !scope?.split(" ").every(right => given.includes(right))) return refuse("Google did not give Octave every permission. Start again. Tick every box on Google's page.");
    return granted({ id: randomUUID(), issuer, resource, client: clientInformation.client_id, secret: clientInformation.client_secret,
      method: selectClientAuthMethod(clientInformation, supported), token: metadata.token_endpoint, revoke: metadata.revocation_endpoint }, tokens);
  } finally { local.close(); }
}

/** Nouveau jeton, même compte. `undefined` : le service n'en donne plus, il faut se reconnecter. */
export async function renew(access: Access, signal: AbortSignal): Promise<Access | undefined> {
  const { issuer, client, refresh, resource, secret, method } = access;
  if (!refresh || !client || !issuer || !access.token) return undefined;
  const metadata = { issuer, authorization_endpoint: issuer, token_endpoint: access.token, response_types_supported: ["code"], ...(method ? { token_endpoint_auth_methods_supported: [method] } : {}) };
  try {
    const tokens = await refreshAuthorization(issuer, { metadata, refreshToken: refresh, clientInformation: { client_id: client, ...(secret ? { client_secret: secret } : {}) },
      ...(resource ? { resource: new URL(resource) } : {}), fetchFn: pinned(access.token, signal) });
    return granted(access, tokens, refresh);
  } catch (error) {
    // Seul un refus net retire l'accès. Une panne du service se réessaie.
    if (error instanceof InvalidGrantError || error instanceof InvalidClientError || error instanceof UnauthorizedClientError) return undefined;
    throw error;
  }
}

/** Au retrait du plugin. Sans réponse, la personne peut encore retirer l'accès chez l'éditeur. */
export async function forget({ revoke, client, secret, ...tokens }: Access): Promise<boolean> {
  if (!revoke || !client) return false;
  const stop = AbortSignal.timeout(5_000);
  const replies = await Promise.allSettled((["refresh", "access"] as const).filter(kind => tokens[kind]).map(async kind => {
    const reply = await pinned(revoke, stop)(revoke, { method: "POST", body: new URLSearchParams({ token: tokens[kind]!, token_type_hint: `${kind}_token`, client_id: client, ...(secret ? { client_secret: secret } : {}) }) });
    await reply.body?.cancel();
    if (!reply.ok) throw new Error("Not revoked.");
  }));
  return replies.every(reply => reply.status === "fulfilled");
}

/** Une clé créée par la personne chez l'éditeur, envoyée telle quelle. */
export function withKey(key: unknown): Access {
  const text = typeof key === "string" ? key.trim().replace(/^Bearer\s+/i, "") : "";
  if (text.length < 8 || text.length > 4096 || !token.test(text)) return refuse("Paste the whole key, without spaces.");
  return { id: randomUUID(), access: text };
}

/** Relecture d'un réglage chiffré. */
export function savedAccess(value: unknown): value is Access {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { id, access, refresh, expires, ...rest } = value as Record<string, unknown>;
  return typeof id === "string" && typeof access === "string" && token.test(access) && (refresh === undefined || typeof refresh === "string" && token.test(refresh)) &&
    (expires === undefined || Number.isFinite(expires)) && Object.values(rest).every(item => typeof item === "string");
}
