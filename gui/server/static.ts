// Serveur local de l'interface : fichiers statiques de gui/dist et remise des identifiants du moteur aux pages autorisées
// par le lanceur. Il n'écoute que sur 127.0.0.1, vérifie Host et Origin, et n'envoie aucun en-tête CORS.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { AddressInfo } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import { projectRequest } from "./project.ts";
import { ENGINE_WORKER } from "./engine-worker.ts";
import { MAX_SESSION_SELECTION, SESSION_ID } from "../session-id.ts";
import type { SessionAction } from "../session-id.ts";
import type { BotRequest } from "../bot-contract.ts";
import type { ServerRequest } from "../server-contract.ts";
import { WIDGET_FRAME_HTML, widgetFrameCsp } from "./widget-frame.ts";

export interface EngineAccess { url: string; token: string; id?: string; sessionId?: string; /** Aucun projet choisi : la page n'a pas de session à montrer. */ waiting?: true }
/**
 * Ce que la page peut demander au lanceur, une fois authentifiée par son secret. `window` : la fenêtre de la page, quand le
 * service en connaît plusieurs. Elle n'ouvre aucun droit ; elle dit seulement de qui viennent l'environnement et les options.
 */
export interface Supervisor {
  /** Un moteur d'attente local, pour garder un point de retour après la fermeture du moteur transféré. */
  anchor?(window?: string): Promise<string>;
  remote?(host: string, path: string, body: Record<string, unknown>, session?: string, window?: string): Promise<unknown>;
  upgrade?(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  home(engine: string, window?: string): Promise<unknown>;
  rename?(sessionId: string, name: string, window?: string): Promise<void>;
  manageSessions?(action: SessionAction, ids: string[], window?: string): Promise<void>;
  /** Une page vient de recevoir l'accès à ce moteur. */
  opened?(engine: string, window?: string): void;
  projectFolder?(engine: string): string | undefined;
  workflows?(engine: string): Promise<unknown>;
  /** Lance un moteur dans `folder`, avec le modèle et l'effort choisis, ou reprend la session `resume` de ce dossier. Rend l'identifiant du moteur. */
  start(request: { folder: string; resume?: string; continuation?: string; here?: true; model?: string; effort?: string }, window?: string): Promise<string>;
  /** Ouvre la fenêtre de choix de dossier du système. Rend le dossier choisi, ou `undefined` si elle est annulée ou si `signal` la ferme. */
  pickFolder?(engine: string, signal: AbortSignal, window?: string): Promise<string | undefined>;
  /** Bots persistants (`gui/bot-contract.ts`). `open` rend l'identifiant du moteur à ouvrir. */
  bots?(request: BotRequest, /** Faux dès que la page a renoncé à la réponse. */ connected: () => boolean): Promise<unknown>;
  /** Serveurs de la personne et déplacement d'une session (`gui/server-contract.ts`). */
  servers?(request: ServerRequest, window?: string): Promise<unknown>;
  /** Événements du journal d'une session connue, pour la relire sans moteur. */
  journal(sessionId: string, window?: string): Promise<unknown>;
  viewed?(sessionId: string, window?: string): void;
  /** Marque qui change quand une session s'ouvre, se ferme, travaille ou est rangée, d'où que vienne le geste. */
  changes?(): string;
  /** Sauvegarde et ferme une session ouverte. Refuse si un tour est en cours. */
  closeSession?(sessionId: string): Promise<void>;
}
export interface GuiServer {
  port: number;
  /** Origines à déclarer au moteur par --allow-origin. */
  origins: string[];
  /**
   * Lien d'ouverture avec une clé à usage unique, portée par le fragment : elle ne part dans aucune requête d'URL.
   * La clé ouvre le moteur `engine`, pour la fenêtre `window`. Chaque page ou worker ne joint que son moteur.
   */
  mintLink(engine: string, address?: string, window?: string): string;
  /** Avec `keepPage`, garde la page lue et rend son index ; `fresh` la relit, si elle est toujours là. Lève si elle n'a jamais été construite. */
  loadPage(fresh?: boolean): Promise<Buffer>;
  /** La fenêtre est fermée : ses pages perdent leurs droits sur le lanceur. */
  forgetWindow(window: string): void;
  /** Relance le serveur applicatif sans céder le port TCP. Les connexions et tous les droits précédents tombent. */
  restart(): void;
  close(): Promise<void>;
}

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json; charset=utf-8", ".ico": "image/x-icon" };
// Une clé tient en 1 Kio ; un lancement porte un chemin de 4 096 caractères au plus.
const KEY_TTL_MS = 10 * 60 * 1000, MAX_KEYS = 16, MAX_KEY_BODY = 1024, MAX_START_BODY = 16_384, MAX_BOT_BODY = 128 * 1024, MAX_PAGES = 64;
const digest = (value: string) => createHash("sha256").update(value).digest();

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("'", "&#39;");
}

interface EngineDirectory {
  engine(id?: string): EngineAccess | undefined;
  /** Identifiant du moteur qui sert cette session ou, à défaut, qui l'a reprise. */
  engineForSession?(sessionId: string): string | undefined;
}

/** Une seule résolution pour la politique de connexion et les indications publiques de la page. */
export function resolvePage(url: URL, options: EngineDirectory) {
  const [, prefix, requested] = url.pathname.split("/");
  const session = prefix === "sessions" && requested && SESSION_ID.test(requested) ? requested : undefined;
  const named = url.searchParams.get("moteur") || undefined, legacy = url.pathname === "/" ? named : undefined;
  // L'accueil d'une fenêtre sans projet nomme son moteur d'attente : celui par défaut peut être la session d'une autre fenêtre.
  // Après mise à jour, un journal peut s'ouvrir sur un moteur d'attente distinct de celui d'une autre fenêtre.
  const waiting = session && named && options.engine(named)?.waiting ? named : undefined;
  const target = waiting ?? (session ? options.engineForSession?.(session) : url.pathname === "/sessions/new" ? named : undefined);
  const selected = target ? options.engine(target) : undefined;
  const access = legacy ? options.engine(legacy) : selected ?? options.engine();
  const id = legacy ?? access?.id ?? (selected && target) ?? "principal";
  const served = access?.sessionId && SESSION_ID.test(access.sessionId) ? access.sessionId : "";
  const redirect = served && url.pathname === "/" ? `/sessions/${served}`
    : served && session && selected && !waiting && served !== session ? url.pathname.replace(session, served) + url.search : undefined;
  const meta = `<meta name="octave-moteur" content="${escapeAttribute(id)}">
<meta name="octave-session" content="${escapeAttribute(served)}">
<meta name="octave-correspondance" content="${session === served ? "vivante" : "defaut"}">`;
  return { url: access?.url ?? null, redirect, meta };
}

/** Tous les fichiers de la page, par chemin absolu. */
async function pageFiles(root: string): Promise<Map<string, Buffer>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return new Map(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const path = join(entry.parentPath, entry.name);
    return [path, await readFile(path)] as const;
  })));
}

type GuiOptions = EngineDirectory & { root: string; port?: number; supervisor?: Supervisor; keepPage?: boolean };
type GuiApplication = Pick<GuiServer, "loadPage" | "mintLink" | "forgetWindow"> & { handle: RequestListener };

/** `keepPage` garde la page en mémoire dès `loadPage` : un service qui dure sert celle de sa version, même si `octave update` la reconstruit. */
export async function startGuiServer(options: GuiOptions): Promise<GuiServer> {
  const server = createServer();
  const listening = once(server, "listening");
  server.listen(options.port ?? 0, "127.0.0.1");
  await listening;
  const port = (server.address() as AddressInfo).port;
  const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  let app: GuiApplication;
  try { app = createGuiApplication(options, port, origins); }
  catch (error) { server.close(); throw error; }
  server.on("request", (request, response) => app.handle(request, response));
  server.on("upgrade", (request, socket, head) => {
    const origin = `http://${request.headers.host}`;
    if (!options.supervisor?.upgrade || !origins.includes(origin) || request.headers.origin !== origin || !request.url?.startsWith("/remote/")) {
      socket.destroy(); return;
    }
    options.supervisor.upgrade(request, socket, head);
  });
  return {
    port, origins,
    loadPage: fresh => app.loadPage(fresh),
    mintLink: (engine, address, window) => app.mintLink(engine, address, window),
    forgetWindow: window => app.forgetWindow(window),
    restart() {
      // Un close suivi d'un listen laisserait un autre serveur prendre le port entre les deux.
      const next = createGuiApplication(options, port, origins);
      server.closeAllConnections();
      app = next;
    },
    close: () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }),
  };
}

function createGuiApplication(options: GuiOptions, port: number, origins: string[]): GuiApplication {
  const root = resolve(options.root);
  let kept: Map<string, Buffer> | undefined;
  async function loadPage(fresh = false): Promise<Buffer> {
    const name = join(root, "index.html"), read = kept && !fresh ? undefined : await pageFiles(root).catch(() => undefined);
    const files = read?.has(name) ? read : kept, index = files?.get(name);
    if (!index) throw new Error("The interface has not been built. Run npm run gui or npm run gui:build.");
    if (options.keepPage) kept = files;
    return index;
  }
  // Un nouveau lancement invalide tous les droits de réouverture, même sur le même port.
  const signingKey = randomBytes(32);
  const keys = new Map<string, { expires: number; engine: string; window?: string }>();
  /** Secret de chaque page ouverte, remis avec l'accès au moteur : il seul autorise l'accueil et le lancement de moteurs. */
  const pages = new Map<string, { engine: string; window?: string }>();

  function headers(extra: Record<string, string> = {}, url: string | null | undefined = options.engine()?.url): Record<string, string> {
    let engine = "";
    try { if (url) engine = ` ws://${new URL(url).host}`; } catch { /* Adresse illisible : aucune connexion autorisée. */ }
    return { "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'${engine}; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-store", ...extra };
  }
  function refuse(response: ServerResponse, status: number, reason: string): void {
    response.writeHead(status, headers({ "Content-Type": "text/plain; charset=utf-8" })).end(reason);
  }

  /** POST JSON d'une origine de l'interface, au corps borné. `undefined` quand la requête a déjà été refusée. */
  async function body(request: IncomingMessage, response: ServerResponse, max: number): Promise<Record<string, unknown> | undefined> {
    if (request.method !== "POST") { refuse(response, 405, "Method not allowed."); return; }
    if (!origins.includes(String(request.headers.origin)) || !/^application\/json\b/.test(String(request.headers["content-type"]))) {
      refuse(response, 403, "Origin not allowed."); return;
    }
    request.setEncoding("utf8");
    let text = "";
    for await (const chunk of request) {
      text += chunk;
      if (text.length > max) { refuse(response, 413, "Request too large."); return; }
    }
    try {
      const value = JSON.parse(text) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch { /* Refusé plus bas. */ }
    refuse(response, 400, "Invalid JSON body."); return;
  }
  /** Comparaison en temps constant contre chaque entrée, sans arrêt à la première égalité. */
  function find<T>(entries: Map<string, T>, supplied: unknown): string | undefined {
    let match: string | undefined;
    for (const key of entries.keys()) if (typeof supplied === "string" && timingSafeEqual(digest(supplied), digest(key))) match = key;
    return match;
  }
  const json = (response: ServerResponse, value: unknown, engineId?: string) =>
    response.writeHead(200, headers({ "Content-Type": "application/json; charset=utf-8" }, options.engine(engineId)?.url ?? null)).end(JSON.stringify(value));

  async function session(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const fields = await body(request, response, MAX_KEY_BODY);
    if (!fields) return;
    const now = Date.now();
    for (const [key, entry] of keys) if (entry.expires < now) keys.delete(key);
    const origin = request.headers.origin;
    const deny = () => refuse(response, 403, "Unknown or expired access.");
    if (!origin || origin !== `http://${request.headers.host}`) return deny();
    const match = find(keys, fields.key);
    const opening = match === undefined ? undefined : keys.get(match);
    const engineId = fields.engine ?? opening?.engine;
    if (typeof engineId !== "string" || !engineId) return deny();
    if (opening) {
      if (opening.engine !== engineId || fields.reopen !== undefined) return deny();
    } else if (fields.key !== undefined || typeof fields.reopen !== "string") return deny();
    const engine = options.engine(engineId);
    if (!engine) {
      if (!opening) return deny();
      refuse(response, 503, "Engine unavailable.");
      return;
    }
    // Droit limité au lanceur, à l’origine et à cette instance du moteur.
    // Un cookie de boucle locale serait également envoyé aux autres ports.
    const reopen = createHmac("sha256", signingKey)
      .update(JSON.stringify([origin, engineId, engine.url, engine.token])).digest("hex");
    if (match !== undefined) keys.delete(match);
    else if (typeof fields.reopen !== "string" || !timingSafeEqual(digest(fields.reopen), digest(reopen))) return deny();
    const launcher = randomBytes(32).toString("hex");
    // Une page rechargée dit de quelle fenêtre elle vient. Une fenêtre inconnue ou fermée n'a plus d'environnement.
    const window = opening ? opening.window : typeof fields.window === "string" ? fields.window : undefined;
    pages.set(launcher, { engine: engineId, ...(window ? { window } : {}) });
    // Limite par fenêtre : les chargements de l'une ne retirent pas ses droits à une autre, ouverte depuis longtemps.
    const same = [...pages].filter(([, page]) => page.window === window);
    if (same.length > MAX_PAGES) pages.delete(same[0]![0]);
    options.supervisor?.opened?.(engineId, window);
    json(response, { url: engine.url, token: engine.token, ...(fields.engine ? { reopen } : {}), ...(options.supervisor ? { launcher } : {}), ...(engine.waiting ? { waiting: true } : {}), ...(window ? { window } : {}) }, engineId);
  }

  /** Accueil et lancement : réservés à une page qui a reçu son secret par l'échange de clé ci-dessus. */
  async function supervise(request: IncomingMessage, response: ServerResponse, action: "remote" | "anchor" | "project" | "home" | "changes" | "close" | "rename" | "manage-sessions" | "start" | "journal" | "view" | "workflows" | "pick" | "bots" | "servers"): Promise<void> {
    const fields = await body(request, response, action === "project" || action === "remote" ? 7 * 1024 * 1024 : action === "bots" || action === "servers" ? MAX_BOT_BODY : action === "start" || action === "manage-sessions" ? MAX_START_BODY : MAX_KEY_BODY);
    if (!fields) return;
    const supervisor = options.supervisor, secret = find(pages, fields.launcher), page = secret === undefined ? undefined : pages.get(secret);
    if (!supervisor || page === undefined) { refuse(response, 403, "This page cannot control the launcher."); return; }
    try {
      if (action === "remote") {
        const { host, path, body: input, session } = fields;
        if (!supervisor.remote || typeof host !== "string" || typeof path !== "string" || !input || typeof input !== "object" || Array.isArray(input)
          || "launcher" in input || (session !== undefined && (typeof session !== "string" || !SESSION_ID.test(session)))) {
          refuse(response, 400, "Invalid remote request."); return;
        }
        json(response, await supervisor.remote(host, path, input as Record<string, unknown>, session, page.window));
        return;
      }
      if (action === "anchor") {
        if (!supervisor.anchor) { refuse(response, 404, "Local launcher unavailable."); return; }
        const engine = await supervisor.anchor(page.window);
        json(response, { engine, link: mint(engine, String(request.headers.origin), undefined, page.window) });
        return;
      }
      if (action === "project") {
        const folder = supervisor.projectFolder?.(page.engine);
        if (!folder) { refuse(response, 404, "Project unavailable."); return; }
        json(response, await projectRequest(folder, fields));
        return;
      }
      if (action === "workflows") {
        if (!supervisor.workflows) { refuse(response, 404, "Workflows unavailable."); return; }
        json(response, await supervisor.workflows(page.engine));
        return;
      }
      if (action === "bots") {
        if (!supervisor.bots) { refuse(response, 404, "Bots are unavailable."); return; }
        const { launcher: _, ...asked } = fields;
        if (typeof asked.action !== "string") { refuse(response, 400, "Invalid bot request."); return; }
        const reply = await supervisor.bots(asked as unknown as BotRequest, () => !response.destroyed);
        const { engine } = asked.action === "open" ? reply as { engine: string } : {};
        json(response, engine === undefined ? reply : { engine, link: mint(engine, String(request.headers.origin), undefined, page.window) });
        return;
      }
      if (action === "servers") {
        if (!supervisor.servers) { refuse(response, 404, "Servers are unavailable."); return; }
        const { launcher: _, ...asked } = fields;
        json(response, await supervisor.servers(asked as unknown as ServerRequest, page.window));
        return;
      }
      if (action === "home") { json(response, await supervisor.home(page.engine, page.window)); return; }
      if (action === "changes") {
        if (!supervisor.changes) { refuse(response, 404, "Session updates are unavailable."); return; }
        json(response, { changes: supervisor.changes() });
        return;
      }
      if (action === "close") {
        if (!supervisor.closeSession) { refuse(response, 404, "Closing a session is unavailable."); return; }
        if (typeof fields.session !== "string" || !SESSION_ID.test(fields.session)) { refuse(response, 400, "Invalid session."); return; }
        await supervisor.closeSession(fields.session);
        json(response, {});
        return;
      }
      if (action === "pick") {
        if (!supervisor.pickFolder) { refuse(response, 404, "Folder picker unavailable. Enter the path."); return; }
        // La page fermée ou la requête abandonnée ferment la fenêtre : elle ne reste pas ouverte sans personne pour la lire.
        const closed = new AbortController();
        response.once("close", () => { if (!response.writableFinished) closed.abort(); });
        if (request.socket.destroyed) closed.abort();
        const folder = await supervisor.pickFolder(page.engine, closed.signal, page.window);
        json(response, folder === undefined ? { cancelled: true } : { folder });
        return;
      }
      if (action === "rename") {
        if (!supervisor.rename) { refuse(response, 404, "Renaming is unavailable."); return; }
        if (typeof fields.session !== "string" || !SESSION_ID.test(fields.session) || typeof fields.name !== "string") {
          refuse(response, 400, "Invalid session or name."); return;
        }
        await supervisor.rename(fields.session, fields.name, page.window);
        json(response, {});
        return;
      }
      if (action === "manage-sessions") {
        if (!supervisor.manageSessions) { refuse(response, 404, "Session management is unavailable."); return; }
        const { operation, sessions } = fields;
        if ((operation !== "archive" && operation !== "restore" && operation !== "delete") || !Array.isArray(sessions)
          || !sessions.length || sessions.length > MAX_SESSION_SELECTION || !sessions.every(id => typeof id === "string" && SESSION_ID.test(id))) {
          refuse(response, 400, "Invalid session selection."); return;
        }
        await supervisor.manageSessions(operation, sessions, page.window);
        json(response, {});
        return;
      }
      if (action === "view") {
        if (typeof fields.session !== "string" || !SESSION_ID.test(fields.session)) { refuse(response, 400, "Invalid session."); return; }
        supervisor.viewed?.(fields.session, page.window);
        json(response, {});
        return;
      }
      if (action === "journal") {
        if (typeof fields.session !== "string") { refuse(response, 400, "Invalid session."); return; }
        json(response, await supervisor.journal(fields.session, page.window));
        return;
      }
      // Rejoindre un moteur connu ne relit aucun dossier et ne relance jamais un moteur disparu.
      if (fields.live !== undefined) {
        const session = fields.live;
        const id = typeof session === "string" && SESSION_ID.test(session) ? options.engineForSession?.(session) : undefined;
        if (!id || options.engine(id)?.sessionId !== session) { refuse(response, 404, "Session unavailable."); return; }
        json(response, { engine: id, link: mint(id, String(request.headers.origin), undefined, page.window) });
        return;
      }
      // La page ne donne qu'un dossier et, pour une reprise, un identifiant ; pour une nouvelle session, un modèle et un effort au plus.
      // Le lanceur valide chaque valeur et bâtit lui-même la commande.
      const optional = (name: string) => fields[name] === undefined || typeof fields[name] === "string";
      if (typeof fields.folder !== "string" || !optional("resume") || !optional("model") || !optional("effort")) { refuse(response, 400, "Invalid folder, session, model or effort."); return; }
      const continuation = fields.continuation;
      if (continuation !== undefined && (typeof continuation !== "string" || continuation !== "review" && !/^[1-9]\d*$/.test(continuation) || !fields.resume || fields.here)) {
        refuse(response, 400, "Invalid continuation."); return;
      }
      const engine = await supervisor.start({ folder: fields.folder, ...(continuation ? { continuation } : {}), ...(fields.here === true && fields.resume ? { here: true } : {}), ...(["resume", "model", "effort"] as const).reduce((chosen, name) =>
        fields[name] === undefined ? chosen : { ...chosen, [name]: fields[name] as string }, {}) }, page.window);
      json(response, { engine, link: mint(engine, String(request.headers.origin), undefined, page.window) });
    } catch (error) {
      refuse(response, 422, error instanceof Error && error.message ? error.message : "Could not start.");
    }
  }
  function mint(engine: string, origin = origins[0]!, page?: string, window?: string): string {
    const key = randomBytes(32).toString("hex");
    keys.set(key, { expires: Date.now() + KEY_TTL_MS, engine, ...(window ? { window } : {}) });
    if (keys.size > MAX_KEYS) keys.delete(keys.keys().next().value!);
    const sessionId = options.engine(engine)?.sessionId;
    const address = page ?? (sessionId && SESSION_ID.test(sessionId) ? `/sessions/${sessionId}` : `/?moteur=${encodeURIComponent(engine)}`);
    return `${origins.includes(origin) ? origin : origins[0]}${address}#cle=${key}`;
  }

  async function file(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") { refuse(response, 405, "Method not allowed."); return; }
    let relative: string;
    try { relative = decodeURIComponent(url.pathname); } catch { refuse(response, 400, "Invalid path."); return; }
    if (relative.includes("\0")) { refuse(response, 400, "Invalid path."); return; }
    const fallback = !extname(relative) && !/^\/(api|assets)(\/|$)/.test(relative);
    const path = resolve(join(root, fallback ? "index.html" : relative));
    const type = types[extname(path)];
    if (!path.startsWith(root + sep) || !type) { refuse(response, 404, "Not found."); return; }
    const page = path === join(root, "index.html") ? resolvePage(url, options) : undefined;
    if (page?.redirect) {
      response.writeHead(302, headers({ Location: page.redirect }, page.url)).end();
      return;
    }
    let content: Buffer;
    try {
      const known = kept?.get(path);
      if (options.keepPage && !known) { refuse(response, 404, "Not found."); return; }
      content = known ?? await readFile(path);
    } catch { refuse(response, 404, "Not found."); return; }
    if (page) content = Buffer.from(content.toString("utf8").replace(/<head>/i, head => head + "\n" + page.meta));
    const immutable: Record<string, string> = relative.startsWith("/assets/") ? { "Cache-Control": "private, max-age=31536000, immutable" } : {};
    response.writeHead(200, headers({ "Content-Type": type, "Content-Length": String(content.length), ...immutable }, page?.url));
    response.end(request.method === "HEAD" ? undefined : content);
  }

  function engineWorker(request: IncomingMessage, response: ServerResponse, url: URL): void {
    if (request.method !== "GET") { refuse(response, 405, "Method not allowed."); return; }
    const session = url.searchParams.get("session");
    const id = session && SESSION_ID.test(session) ? options.engineForSession?.(session) : undefined;
    const engine = id && options.engine(id);
    if (!engine || engine.sessionId !== session) { refuse(response, 404, "Session unavailable."); return; }
    const address = new URL(engine.url);
    if (address.protocol !== "ws:" || address.hostname !== "127.0.0.1") { refuse(response, 403, "Invalid engine."); return; }
    response.writeHead(200, headers({ "Content-Type": "text/javascript; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; connect-src ${address.origin}; frame-ancestors 'none'` }, null)).end(ENGINE_WORKER);
  }

  /** Cadre isolé des widgets : sa politique remplace celle de la page, il ne porte aucun secret. */
  function widgetFrame(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== "GET" && request.method !== "HEAD") { refuse(response, 405, "Method not allowed."); return; }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": widgetFrameCsp(origins),
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : WIDGET_FRAME_HTML);
  }

  const handle: RequestListener = (request, response) => {
    void (async () => {
      // Le contrôle de Host bloque le rebinding DNS : un autre nom qui pointe vers 127.0.0.1 n'obtient rien.
      if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) { refuse(response, 403, "Host header not allowed."); return; }
      let url: URL;
      try {
        url = new URL(request.url ?? "/", "http://127.0.0.1");
      } catch { refuse(response, 400, "Invalid path."); return; }
      const { pathname } = url;
      if (pathname === "/api/session") await session(request, response);
      else if (pathname === "/api/remote") await supervise(request, response, "remote");
      else if (pathname === "/api/anchor") await supervise(request, response, "anchor");
      else if (pathname === "/api/project") await supervise(request, response, "project");
      else if (pathname === "/api/workflows") await supervise(request, response, "workflows");
      else if (pathname === "/api/home") await supervise(request, response, "home");
      else if (pathname === "/api/changes") await supervise(request, response, "changes");
      else if (pathname === "/api/close") await supervise(request, response, "close");
      else if (pathname === "/api/start") await supervise(request, response, "start");
      else if (pathname === "/api/rename") await supervise(request, response, "rename");
      else if (pathname === "/api/manage-sessions") await supervise(request, response, "manage-sessions");
      else if (pathname === "/api/view") await supervise(request, response, "view");
      else if (pathname === "/api/journal") await supervise(request, response, "journal");
      else if (pathname === "/api/bots") await supervise(request, response, "bots");
      else if (pathname === "/api/servers") await supervise(request, response, "servers");
      else if (pathname === "/api/pick-folder") await supervise(request, response, "pick");
      else if (pathname === "/engine-worker.js") engineWorker(request, response, url);
      else if (pathname === "/widget-frame.html") widgetFrame(request, response);
      else await file(request, response, url);
    })().catch(() => { if (!response.headersSent) refuse(response, 500, "Local server error."); else response.destroy(); });
  };
  return {
    handle, loadPage,
    mintLink: (engine, address, window) => mint(engine, undefined, address, window),
    forgetWindow: window => { for (const entries of [pages, keys]) for (const [secret, entry] of entries) if (entry.window === window) entries.delete(secret); },
  };
}
