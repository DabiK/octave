// Serveur local de l'interface : fichiers statiques de gui/dist et remise des identifiants du moteur à la seule page ouverte
// par le lanceur. Il n'écoute que sur 127.0.0.1, vérifie Host et Origin, et n'envoie aucun en-tête CORS.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve, sep } from "node:path";

export interface EngineAccess { url: string; token: string }
export interface GuiServer {
  port: number;
  /** Origines à déclarer au moteur par --allow-origin. */
  origins: string[];
  /** Lien d'ouverture avec une clé à usage unique, portée par le fragment : elle ne part dans aucune requête d'URL. */
  mintLink(): string;
  close(): Promise<void>;
}

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8", ".ico": "image/x-icon" };
const KEY_TTL_MS = 10 * 60 * 1000, MAX_KEYS = 16, MAX_BODY = 1024;
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function startGuiServer(options: { root: string; port?: number; engine(): EngineAccess | undefined }): Promise<GuiServer> {
  const root = resolve(options.root);
  const keys = new Map<string, number>();
  let port = 0, origins: string[] = [];

  function headers(extra: Record<string, string> = {}): Record<string, string> {
    let engine = "";
    try { const url = options.engine()?.url; if (url) engine = ` ws://${new URL(url).host}`; } catch { /* Adresse illisible : aucune connexion autorisée. */ }
    return { "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'${engine}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-store", ...extra };
  }
  function refuse(response: ServerResponse, status: number, reason: string): void {
    response.writeHead(status, headers({ "Content-Type": "text/plain; charset=utf-8" })).end(reason);
  }

  async function session(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST") { refuse(response, 405, "Méthode refusée."); return; }
    if (!origins.includes(String(request.headers.origin)) || !/^application\/json\b/.test(String(request.headers["content-type"]))) {
      refuse(response, 403, "Origine interdite."); return;
    }
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > MAX_BODY) { refuse(response, 413, "Requête trop longue."); return; }
    }
    let supplied: unknown;
    try { supplied = (JSON.parse(body) as { key?: unknown } | null)?.key; } catch { /* Refusé plus bas. */ }
    const now = Date.now();
    let match: string | undefined;
    // Chaque clé est comparée en temps constant, sans arrêt à la première égalité.
    for (const [key, expires] of keys) {
      if (expires < now) { keys.delete(key); continue; }
      if (typeof supplied === "string" && timingSafeEqual(digest(supplied), digest(key))) match = key;
    }
    if (match === undefined) { refuse(response, 403, "Clé de lancement inconnue, expirée ou déjà utilisée."); return; }
    const engine = options.engine();
    if (!engine) { refuse(response, 503, "Moteur indisponible."); return; }
    keys.delete(match);
    response.writeHead(200, headers({ "Content-Type": "application/json; charset=utf-8" })).end(JSON.stringify({ url: engine.url, token: engine.token }));
  }

  async function file(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") { refuse(response, 405, "Méthode refusée."); return; }
    let relative: string;
    try { relative = decodeURIComponent(pathname); } catch { refuse(response, 400, "Chemin invalide."); return; }
    if (relative.includes("\0")) { refuse(response, 400, "Chemin invalide."); return; }
    const path = resolve(join(root, relative === "/" ? "index.html" : relative));
    const type = types[extname(path)];
    if (!path.startsWith(root + sep) || !type) { refuse(response, 404, "Introuvable."); return; }
    let content: Buffer;
    try { content = await readFile(path); } catch { refuse(response, 404, "Introuvable."); return; }
    const immutable: Record<string, string> = relative.startsWith("/assets/") ? { "Cache-Control": "private, max-age=31536000, immutable" } : {};
    response.writeHead(200, headers({ "Content-Type": type, "Content-Length": String(content.length), ...immutable }));
    response.end(request.method === "HEAD" ? undefined : content);
  }

  const server = createServer((request, response) => {
    void (async () => {
      // Le contrôle de Host bloque le rebinding DNS : un autre nom qui pointe vers 127.0.0.1 n'obtient rien.
      if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) { refuse(response, 403, "En-tête Host interdit."); return; }
      let pathname: string;
      try { pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname; } catch { refuse(response, 400, "Chemin invalide."); return; }
      if (pathname === "/api/session") await session(request, response);
      else await file(request, response, pathname);
    })().catch(() => { if (!response.headersSent) refuse(response, 500, "Erreur du serveur local."); else response.destroy(); });
  });
  const listening = once(server, "listening");
  server.listen(options.port ?? 0, "127.0.0.1");
  await listening;
  port = (server.address() as AddressInfo).port;
  origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  return {
    port, origins,
    mintLink() {
      const key = randomBytes(32).toString("hex");
      keys.set(key, Date.now() + KEY_TTL_MS);
      if (keys.size > MAX_KEYS) keys.delete(keys.keys().next().value!);
      return `${origins[0]}/#cle=${key}`;
    },
    close: () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }),
  };
}
