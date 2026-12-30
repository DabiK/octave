// `octave move --receive bridge`, exécuté sur le serveur. Aucune adresse, clé ou variable de fenêtre ne vient du Mac.
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { ensureService, openWindow, serviceDirectory } from "./service-client.ts";
import { allowed, engineId, opens, PAYLOAD, QUEUE, receive, record, secret, send, sessionId } from "./remote-wire.ts";
import type { Call, Packet } from "./remote-wire.ts";

class Refused extends Error {}
const unavailable = () => new Error("Remote engine unavailable.");

/** L'origine ne dépend que du port publié par le service. Ni redirection ni proxy HTTP. */
async function post(origin: string, path: string, body: object, signal: AbortSignal): Promise<unknown> {
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const call = request(origin + path, { method: "POST", signal, headers: { Origin: origin, "Content-Type": "application/json" } }, resolve);
    call.once("error", reject);
    call.end(JSON.stringify(body));
  });
  let result = "";
  for await (const chunk of response.setEncoding("utf8")) {
    result += chunk;
    if (result.length > QUEUE) throw new Refused("Remote response too large.");
  }
  if (response.statusCode !== 200) throw new Refused(result.slice(0, 1024) || "Remote request refused.");
  return JSON.parse(result);
}

/** Le lien à usage unique est échangé ici. Seuls l'identifiant du moteur et celui de la session sortent de la machine. */
async function page(origin: string, initial: string, signal: AbortSignal) {
  async function access(engine: string, session: string, credential: object) {
    if (!engineId(engine) || !sessionId(session)) throw unavailable();
    const result = await post(origin, "/api/session", { engine, ...credential }, signal);
    if (!record(result) || !secret(result.launcher) || !secret(result.token) || !secret(result.reopen) || typeof result.window !== "string"
      || typeof result.url !== "string" || !/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/$/.test(result.url) || (result.waiting === true) !== (session === "")) throw unavailable();
    return { session, engine, window: result.window, reopen: result.reopen, launcher: result.launcher, url: result.url, token: result.token };
  }
  function exchange(value: unknown, engine?: unknown) {
    if (typeof value !== "string") throw unavailable();
    const link = new URL(value), key = link.hash.slice(5);
    if (link.origin !== origin || !link.hash.startsWith("#cle=") || !secret(key)) throw unavailable();
    if (engine === undefined && link.pathname === "/sessions/new") return access(link.searchParams.get("moteur") ?? "", "", { key });
    const session = link.pathname.match(/^\/sessions\/([0-9a-f-]+)$/)?.[1];
    if (!engineId(engine) || !session) throw unavailable();
    return access(engine, session, { key });
  }
  let waiting = await exchange(initial), issued = 1;
  async function start(path: string, body: object, launcher: string) {
    const opened = await post(origin, path, { ...body, launcher }, signal);
    if (!record(opened) || !engineId(opened.engine)) throw unavailable();
    issued++;
    return exchange(opened.link, opened.engine);
  }
  async function context(session: string) {
    // Le service garde les 64 derniers lanceurs de la fenêtre. Renouveler celui d'attente avant son éviction,
    // et jamais en rejouant le POST qui aurait échoué.
    if (issued >= 32) {
      issued = 0;
      waiting = await access(waiting.engine, "", { reopen: waiting.reopen, window: waiting.window });
    }
    if (!session) return waiting;
    const live = await start("/api/start", { live: session }, waiting.launcher);
    if (live.session !== session) throw unavailable();
    return live;
  }
  return {
    async call({ path, body, session }: Call): Promise<unknown> {
      if (!allowed(path, body, session)) throw new Refused("Invalid remote request.");
      // Une session fermée conserve un journal et reste administrable. Seuls ses fichiers et ses
      // workflows exigent le moteur lui-même ; ils ne retombent jamais sur le dossier d'attente.
      const project = path === "/api/project" || path === "/api/workflows";
      const current = project ? await context(session) : path === "/api/home" && session
        ? await context(session).catch(error => { if (!(error instanceof Refused)) throw error; return context(""); })
        : await context("");
      if (!opens(path, body)) return post(origin, path, { ...body, launcher: current.launcher }, signal);
      const opened = path === "/api/attach" ? current : await start(path, body, current.launcher);
      return { session: opened.session, engine: opened.engine };
    },
    async socket(session: string, since: number) {
      if (!sessionId(session) || !Number.isSafeInteger(since) || since < 0) throw unavailable();
      const live = await context(session);
      signal.throwIfAborted();
      return new WebSocket(`${live.url}?token=${live.token}&since=${since}`, { origin, handshakeTimeout: 10_000, maxPayload: PAYLOAD, perMessageDeflate: false });
    },
  };
}

type Page = Awaited<ReturnType<typeof page>>;
/** Un canal fermé pendant l'ouverture ne rejoint jamais le moteur. La fin de SSH ferme la fenêtre, pas le service. */
async function relay(page: Page, stop: () => void) {
  const sockets = new Map<number, WebSocket | undefined>();
  let pending = 0;
  function write(packet: Packet, source?: WebSocket) {
    try {
      if (!send(process.stdout, packet) && source && !source.isPaused) {
        source.pause();
        process.stdout.once("drain", () => source.resume());
      }
    } catch { stop(); }
  }
  function drop(id: number) {
    const socket = sockets.get(id);
    if (sockets.delete(id)) { socket?.terminate(); write({ type: "close", id }); }
  }
  try {
    await receive(process.stdin, packet => {
      const { id } = packet;
      if (packet.type === "call") {
        if (++pending > 64) throw unavailable();
        void page.call(packet).then(value => write({ type: "reply", id, value }), error => write({ type: "reply", id,
          error: error instanceof Refused ? error.message : "Could not complete the remote request. Check the session before trying again." }))
          .finally(() => pending--);
      } else if (packet.type === "open") {
        if (sockets.has(id) || sockets.size >= 64) throw unavailable();
        sockets.set(id, undefined);
        void page.socket(packet.session, packet.since).then(socket => {
          socket.on("error", () => socket.terminate());
          if (!sockets.has(id)) return socket.terminate();
          sockets.set(id, socket);
          socket.once("close", () => drop(id));
          socket.on("message", (data, binary) => {
            if (binary) drop(id);
            else write({ type: "data", id, text: data.toString() }, socket);
          });
        }, () => drop(id));
      } else if (packet.type === "close") drop(id);
      else if (packet.type === "data") {
        const socket = sockets.get(id);
        if (typeof packet.text !== "string" || socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount >= QUEUE) drop(id);
        else socket.send(packet.text);
      } else throw unavailable();
    });
  } finally {
    for (const socket of sockets.values()) socket?.terminate();
    sockets.clear();
  }
}

export async function bridge(): Promise<void> {
  const controller = new AbortController(), { signal } = controller;
  const stop = () => { controller.abort(); process.stdin.destroy(); };
  process.stdout.on("error", stop);
  try {
    const { info, status } = await ensureService({ directory: serviceDirectory(), environment: process.env, signal });
    if (!Number.isSafeInteger(status.port) || status.port <= 0 || status.port > 65535) throw unavailable();
    const origin = `http://127.0.0.1:${status.port}`, envFile = process.env.OCTAVE_ENV_FILE || fileURLToPath(new URL("../../.env.local", import.meta.url));
    for await (const event of openWindow(info, { bridge: true, flags: [], environment: process.env, envFile }, signal)) {
      if (event.type === "link") void relay(await page(origin, event.link, signal), stop).then(stop, stop);
      if (event.type === "stopping" || event.type === "error") break;
    }
  } catch { if (!signal.aborted) process.exitCode = 1; }
  finally { stop(); }
}
