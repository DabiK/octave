// Service d'arrière-plan : un processus détaché par personne, qui possède les moteurs et sert leur page. Les fenêtres vont et
// viennent par son canal de contrôle, un second serveur en boucle locale que la page ne peut pas joindre. Il ne s'arrête que
// sur demande (octave service stop, menu de l'app) ou sur un signal, après avoir sauvegardé ses sessions.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync, statSync, truncateSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { modelAuthDirectory } from "../../src/model-auth.ts";
import { readJournalIn, SESSION_ID } from "./home.ts";
import { Engines, parseGuiArgs } from "./launch.ts";
import { currentRelease, pageRelease, sameRelease } from "./release.ts";
import type { Release } from "./release.ts";
import { logPath, openSessionsPath, privateServiceDirectory, publishService, readOpenSessions, readService, serviceDirectory, serviceStatus, withdrawService, writeOpenSessions } from "./service-client.ts";
import type { OpenedSession, ServiceStatus, WindowEvent, WindowRequest } from "./service-client.ts";
import type { BotRequest } from "../bot-contract.ts";
import type { Bots } from "./bots.ts";
import type { Servers } from "./servers.ts";
import { startGuiServer } from "./static.ts";

/** Journal du service : des étapes, des identifiants et des codes, jamais le texte d'un moteur. */
const MAX_LOG = 1024 * 1024;
/** Temps laissé à une adresse pour répondre avant d'essayer la suivante. Les 250 ms de Node coupent un serveur lointain, et toutes les adresses échouent. */
const CONNECT_MS = 2500;
/** L'environnement d'une fenêtre tient largement dans cette borne (ARG_MAX vaut 1 Mio sous macOS). */
const MAX_BODY = 4 * 1024 * 1024;
const digest = (value: string) => createHash("sha256").update(value).digest();
const note = (text: string) => { process.stderr.write(`${new Date().toISOString()} ${text}\n`); };
const text = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");

/** Vérifie ce qu'une fenêtre envoie. Le jeton prouve que c'est la même personne ; la forme évite un moteur mal lancé. */
function windowRequest(value: Record<string, unknown>): WindowRequest {
  const { folder, flags, environment, envFile, terminal } = value;
  if (folder !== undefined && !text(folder) || !Array.isArray(flags) || !flags.every(text) || !text(envFile) || !environment || typeof environment !== "object"
    || Array.isArray(environment) || !Object.values(environment).every(text)) throw new Error("Invalid window request.");
  return { ...(typeof value.view === "string" && SESSION_ID.test(value.view) && !terminal && !value.bridge ? { view: value.view } : {}), ...(terminal === true ? { terminal } : value.bridge === true ? { bridge: true as const } : {}), ...(folder === undefined ? {} : { folder }), flags: parseGuiArgs(flags).engine, environment: environment as NodeJS.ProcessEnv, envFile };
}

export interface ServiceOptions {
  /** Fournisseurs injectés pour les essais sans compte, ni moteur distant. */
  pluginSessions?: () => string[]; gmail?: import("./bot-integrations.ts").Gmail;
  pluginVault?: import("../../src/plugins/vault.ts").PluginVault; settings?: string; /** Dossier de la page construite. */ page?: string; port?: number; release?: Release;
  /** Version installée au moment de l'appel ; `octave update` la change sous un service qui dure. */ installed?: () => Release;
  /** Rouvrir les sessions du service précédent, et tenir leur liste pour le suivant. */ reopen?: boolean }

/**
 * Prend la place du service, ou rend `undefined` si un autre répond déjà. Le verrou couvre la vérification et la publication :
 * de deux démarrages simultanés, le second trouve le premier.
 */
export async function startService(options: ServiceOptions = {}) {
  const settings = options.settings ?? modelAuthDirectory(), directory = privateServiceDirectory(serviceDirectory(settings));
  const page = options.page ?? fileURLToPath(new URL("../dist/", import.meta.url));
  let lost = false;
  const release = await lockfile.lock(directory, { lockfilePath: join(directory, "start.lock"), stale: 10_000,
    retries: { retries: 300, minTimeout: 100, maxTimeout: 100, factor: 1 }, onCompromised: () => { lost = true; } });
  try {
    const previous = readService(directory);
    if (await serviceStatus(previous)) return undefined;
    withdrawService(directory, previous?.instance);
    if ((statSync(logPath(directory), { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG) truncateSync(logPath(directory));
    const service = await serve({ pluginSessions: options.pluginSessions, gmail: options.gmail, pluginVault: options.pluginVault, settings, directory, page, port: options.port, release: options.release ?? currentRelease(),
      installed: options.installed ?? (options.release ? () => options.release! : () => currentRelease()), held: () => !lost, reopen: options.reopen === true });
    return service;
  } finally { await release().catch(() => { /* Verrou déjà perdu. */ }); }
}

async function serve(options: Pick<ServiceOptions, "pluginSessions" | "gmail"> & { pluginVault?: ServiceOptions["pluginVault"]; settings: string; directory: string; page: string; port?: number; release: Release; installed: () => Release; held: () => boolean; reopen: boolean }) {
  const { settings, directory } = options, instance = randomUUID(), token = randomBytes(32).toString("hex"), startedAt = new Date().toISOString();
  const windows = new Map<string, (event: WindowEvent) => void>();
  let engines: Engines | undefined, stopping: Promise<void> | undefined, bots: Promise<Bots> | undefined;
  const envFile = join(options.release.home, ".env.local");
  /** Ouverts au démarrage s'il y en a, sinon à la première demande d'une page. */
  const openBots = () => stopping ? Promise.reject(new Error("Octave is shutting down.")) : bots ??= (async () => {
    const [{ Bots }, { modelAsk }] = await Promise.all([import("./bots.ts"), import("./bot-model.ts")]);
    const opened = new Bots({ gmail: options.gmail,
      pluginSessions: () => options.pluginSessions?.().map(id => ({ id, name: "Local session" })) ?? engines!.pluginSessions(),
      pluginVault: options.pluginVault, settings, envFile, launch: (folder, flags, ended) => engines!.startBot(folder, flags, ended), session: (request, ended) => engines!.startFor(request, ended), ask: modelAsk({ settings, envFile }), trace: note });
    await opened.start();
    return opened;
  })().catch(error => { bots = undefined; throw error; });
  let servers: Promise<Servers> | undefined;
  const openServers = () => stopping ? servers ?? Promise.reject(new Error("Octave is shutting down.")) : servers ??= import("./servers.ts").then(({ Servers }) => new Servers({ settings, service: directory,
    preflight: true, locate: (session, window) => engines!.locate(session, window), environment: window => engines!.environment(window), model: window => engines!.defaultModel(window),
    open: session => engines!.engineForSession(session) !== undefined }));
  // Sur un serveur, la page n'est peut-être jamais construite. Sa version ne compte qu'à partir de la première fenêtre d'app.
  const { page: _unread, ...code } = options.release;
  let release: Release = code;
  /** La conversation d'un bot s'ouvre avec son bot, d'où qu'on la reprenne : une page, un terminal ou `--resume`. */
  async function botEngine(session: string | undefined, window: string | undefined): Promise<string | undefined> {
    if (session !== undefined) engines!.checkSandbox(window);
    const known = session === undefined ? undefined : await bots?.catch(() => undefined), bot = known?.owner(session!);
    return bot && (await known!.request({ action: "open", bot }) as { engine: string }).engine;
  }
  const start = async (request: { folder: string; resume?: string; continuation?: string; model?: string; effort?: string }, window?: string) =>
    (request.continuation ? undefined : await botEngine(request.resume, window)) ?? engines!.start(request, window);

  const page = await startGuiServer({ root: options.page, port: options.port, keepPage: true, engine: id => engines?.access(id),
    engineForSession: session => engines?.engineForSession(session), supervisor: {
      anchor: window => engines!.anchor(window),
      remote: async (host, path, body, session, window) => (await openServers()).remote(host, path, body, session, window),
      upgrade: (request, socket, head) => {
        if (!servers || stopping) { socket.destroy(); return; }
        void servers.then(fleet => fleet.upgrade(request, socket, head)).catch(() => socket.destroy());
      },
      projectFolder: engine => engines!.projectFolder(engine), opened: (engine, window) => engines!.opened(engine, window),
      rename: (id, name, window) => engines!.rename(id, name, window), home: (engine, window) => engines!.home(engine, window),
      manageSessions: (action, ids, window) => engines!.manageSessions(action, ids, window),
      workflows: engine => engines!.workflows(engine), start, changes: () => engines!.changes(), closeSession: id => engines!.closeSession(id),
      viewed: (id, window) => { if (window && windows.has(window)) engines!.view = id; },
      journal: async (id, window) => {
        // Le début de la conversation d'un bot, avant ses reprises : son dossier n'est pas un projet de la personne.
        const known = SESSION_ID.test(id) ? (await bots?.catch(() => undefined))?.conversation(id) : undefined;
        return known ? readJournalIn(known.root, id) : engines!.journal(id, window);
      }, pickFolder: (engine, signal, window) => engines!.pickFolder(engine, signal, window),
      bots: async (request, connected) => (await openBots()).request(request, connected), servers: async (request, window) => (await openServers()).request(request, window) } });
  // Lue dès maintenant : après une mise à jour, le service sert encore la page de sa propre version.
  const early = await page.loadPage().then(() => true, () => false);
  /** La page de la première fenêtre d'app, relue si le code installé est encore celui du service : elle a pu être construite depuis. */
  async function appPage(): Promise<string> {
    if (release.page) return release.page;
    const { page: _built, ...now } = options.installed(), current = sameRelease(now, code);
    if (!current && !early) throw new Error("Octave was updated after its background service started without a page. Run octave service restart, then open the app again.");
    return pageRelease(await page.loadPage(current));
  }
  // Sans fenêtre, une session n'a que l'environnement neutre du service, et ses lignes ne vont nulle part.
  engines = new Engines({ origins: page.origins, settings, envFile, say: () => {},
    trace: (event, engine, code) => note(`engine ${engine.id} ${event}${engine.sessionId ? ` session=${engine.sessionId}` : engine.resumed ? ` resuming=${engine.resumed}` : ""}${code === undefined ? "" : ` code=${code}`}`),
    changed: () => { if (options.reopen && !stopping) keepOpenList(); } });

  /** Écrite à chaque changement : une coupure de courant ne prévient pas. */
  function keepOpenList(keep = true): void {
    try { writeOpenSessions(directory, keep ? engines!.openList() : []); }
    catch (error) { note(`open sessions not recorded: ${(error as NodeJS.ErrnoException).code ?? "error"}`); }
  }

  const status = (): ServiceStatus => ({ instance, pid: process.pid, startedAt, release, port: page.port,
    stopping: stopping !== undefined, windows: windows.size, sessions: engines!.sessions(), view: engines!.view, reopens: true });

  function reply(response: ServerResponse, code: number, body: unknown): void {
    response.writeHead(code, { "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "Cache-Control": "no-store" })
      .end(typeof body === "string" ? body : JSON.stringify(body));
  }

  async function read(request: IncomingMessage): Promise<Record<string, unknown>> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) {
      if ((size += chunk.length) > MAX_BODY) throw new Error("Request too large.");
      chunks.push(chunk);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid JSON body.");
    return value as Record<string, unknown>;
  }

  /** Les bots, pour un terminal : les demandes d'une page. Ouvrir rend la session à rejoindre, sans lien ni fenêtre. */
  async function botRequest({ window, terminal, ...request }: BotRequest & { window?: unknown; terminal?: unknown }, response: ServerResponse): Promise<unknown> {
    // `octave plugins add` : la personne a répondu elle-même à la question, dans son terminal. Ce canal ne prouve pas qu'une personne parle :
    // il ajoute et retire, mais n'élargit rien. Une fonction qui peut modifier quelque chose (`tools`), un remplacement (`replace`),
    // un autre compte ou d'autres sessions pour un plugin déjà accepté passent seulement par la page.
    if (terminal === true && "bot" in request && request.bot === "profile" && ["plugins", "plugin-import", "plugin-connect", "plugin-signin", "plugin-remove"].includes(request.action) && !("session" in request && request.action === "plugins") && !("tools" in request) && !("replace" in request) &&
      !((request.action === "plugin-connect" || request.action === "plugin-signin") && await (await openBots()).pluginAccepted(request.plugin)))
      return (await openBots()).request(request as BotRequest, () => !response.destroyed);
    if (/^plugin-/.test(String(request.action)) && request.action !== "plugin-tools" && request.action !== "plugin-call") throw new Error("Review plugins in the local GUI.");
    if ("bot" in request && request.bot === "profile" && !("session" in request && typeof request.session === "string")) throw new Error("Select a session.");
    if (request.action === "plugins") request.active = true;
    const answer = await (await openBots()).request(request as BotRequest, () => !response.destroyed);
    if (!("engine" in answer)) return answer;
    // La fenêtre quitte la session qu'elle montrait : une autre peut la reprendre.
    if (typeof window === "string" && windows.has(window)) engines!.opened(answer.engine, window);
    return engines!.openedSession(answer.engine);
  }

  /** La réponse reste ouverte autant que la fenêtre. Sa fermeture oublie la fenêtre et son environnement, pas ses moteurs. */
  async function openWindow(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { folder, flags, environment, envFile, terminal, bridge, view } = windowRequest(await read(request)), id = randomUUID();
    response.on("error", () => { /* Fenêtre partie pendant une écriture. */ });
    response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
    const send = (event: WindowEvent) => { if (!response.writableEnded && !response.destroyed) response.write(`${JSON.stringify(event)}\n`); };
    windows.set(id, send);
    const log = (line: string) => { if (windows.has(id)) send({ type: "log", line }); };
    // L'écran d'un terminal dit déjà l'état de son moteur : il ne reçoit que ce que le lanceur a à lui dire.
    engines!.addWindow(id, { environment, envFile, flags, say: terminal ? () => {} : log, notice: log });
    response.once("close", () => { windows.delete(id); engines!.removeWindow(id); page.forgetWindow(id); note(`window closed, ${windows.size} left`); });
    note(`window opened, ${windows.size} open`);
    send({ type: "opened", window: id });
    if (stopping) { send({ type: "stopping" }); response.end(); return; }
    try {
      if (!terminal && !bridge) release = { ...code, page: await appPage() };
      if (view && !flags.includes("--resume")) {
        const restored = await engines!.restoreView(id, view, folder);
        if (restored) {
          send({ type: "link", link: page.mintLink(restored.engine, restored.address, id) });
          return;
        }
        log("The last local thread is unavailable here. Open it from the sidebar.");
      }
      const at = flags.indexOf("--resume"), bot = await botEngine(at >= 0 && !flags[at + 1]?.startsWith("--") ? flags[at + 1] : undefined, id);
      if (bot) {
        engines!.opened(bot, id);
        send(terminal ? { type: "session", session: engines!.openedSession(bot) } : { type: "link", link: page.mintLink(bot, undefined, id) });
        return;
      }
      const engine = await engines!.open(id, { waitingOnly: bridge, ...(folder === undefined ? {} : { folder }), flags });
      // Le terminal est parti pendant le démarrage : personne n'a rien pu y dire.
      if (terminal && !windows.has(id)) { if (engine.sessionId) engines!.leaveBlank(engine.sessionId, id); }
      else if (terminal) send({ type: "session", session: engines!.openedSession(engine.id) });
      else send({ type: "link", link: page.mintLink(engine.id, engine.waiting && `/sessions/new?moteur=${engine.id}`, id) });
    } catch (error) {
      send({ type: "error", message: error instanceof Error ? error.message : "Engine unavailable." });
      response.end();
    }
  }

  /** Ce que la page demande par le serveur de l'interface, un terminal le demande ici : mêmes règles, mêmes sessions. */
  async function sessions(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { window, folder, resume, session, name, action, sessions } = await read(request);
    if (typeof window !== "string" || !windows.has(window)) return reply(response, 404, "This window is closed.");
    if (request.url === "/sessions") return reply(response, 200, await engines!.home(undefined, window));
    if (request.url === "/open") {
      if (!text(folder) || resume !== undefined && !text(resume)) return reply(response, 400, "Invalid folder or session.");
      const engine = await start({ folder, ...(resume === undefined ? {} : { resume }) }, window), opened: OpenedSession = engines!.openedSession(engine);
      if (!windows.has(window)) { engines!.leaveBlank(opened.id, window); return reply(response, 404, "This window is closed."); }
      engines!.opened(engine, window);
      return reply(response, 200, opened);
    }
    if (request.url === "/leave") {
      if (typeof session !== "string") return reply(response, 400, "Invalid session.");
      return reply(response, 200, { closed: engines!.leaveBlank(session, window) });
    } else if (request.url === "/rename") {
      if (typeof session !== "string" || typeof name !== "string") return reply(response, 400, "Invalid session or name.");
      await engines!.rename(session, name, window);
    } else {
      if (action !== "archive" && action !== "restore" && action !== "delete" || !Array.isArray(sessions)) return reply(response, 400, "Invalid session selection.");
      await engines!.manageSessions(action, sessions, window);
    }
    reply(response, 200, {});
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Un navigateur envoie toujours Origin sur ces requêtes : aucune page, pas même celle d'Octave, n'a de raison de venir ici.
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== undefined) return reply(response, 403, "Not allowed.");
    const supplied = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    if (!timingSafeEqual(digest(supplied), digest(token))) return reply(response, 401, "Missing or invalid token.");
    if (request.method === "GET" && request.url === "/status") return reply(response, 200, status());
    if (request.method === "POST" && request.url === "/window") return openWindow(request, response);
    if (request.method === "POST" && ["/sessions", "/open", "/leave", "/rename", "/manage"].includes(request.url!)) return sessions(request, response);
    if (request.method === "POST" && request.url === "/bots") return reply(response, 200, await botRequest(await read(request) as unknown as BotRequest, response));
    if (request.method === "POST" && request.url === "/stop") {
      const { session, force, interrupt, unused, kill, reopen, windows: agreedWindows } = await read(request);
      if (kill === true) {
        keepOpenList(false);
        const count = engines!.kill();
        abandon();
        note(`killed ${count} engines`);
        reply(response, 200, { killed: count });
        void stop("kill");
        return;
      }
      // `interrupt` : les seuls tours que la personne a acceptés d'interrompre. Un tour commencé depuis n'en fait pas partie.
      const agreed = Array.isArray(interrupt) ? interrupt : [];
      const running = engines!.sessions().filter(item => item.running && (session === undefined || item.id === session) && !agreed.includes(item.id));
      if (running.length && force !== true) return reply(response, 409, `${running.length === 1 ? "A session is" : `${running.length} sessions are`} running a turn.`);
      if (session !== undefined) {
        if (typeof session !== "string" || !await engines!.stopSession(session)) return reply(response, 404, "No open session has this ID.");
        return reply(response, 200, {});
      }
      // Fenêtre qui n'a pas pu s'ouvrir : le service qu'elle vient de lancer ne reste que si une autre l'a rejoint.
      if (agreedWindows !== undefined && agreedWindows !== windows.size) return reply(response, 409, "The number of open windows changed.");
      if (unused !== undefined && [...windows.keys()].some(id => id !== unused)) return reply(response, 409, "Another window uses the background service.");
      reply(response, 200, {});
      // La personne ferme ses sessions : le prochain démarrage ne les rouvre pas, même si le service s'arrêtait déjà pour repartir.
      // Le redémarrage en ligne de commande les garde ; une mise à jour de la fenêtre demande explicitement le contraire.
      const keep = reopen === true || reopen !== false && unused !== undefined && options.reopen;
      if (!stopping || !keep && unused === undefined) keepOpenList(keep);
      void stop("request");
      return;
    }
    reply(response, 404, "Not found.");
  }

  const control = createServer((request, response) => {
    handle(request, response).catch(error => {
      if (response.headersSent) response.destroy();
      else reply(response, 400, error instanceof Error ? error.message : "Invalid request.");
    });
  });
  const listening = once(control, "listening");
  control.listen(0, "127.0.0.1");
  await listening;
  const { port } = control.address() as AddressInfo;

  let ended!: (killed: boolean) => void, killed = false;
  /** `true` après `octave service kill` : le processus part sans attendre le nettoyage d'un serveur. */
  const stopped = new Promise<boolean>(done => { ended = done; });
  /** `octave service kill` laisse au nettoyage le temps de fermer ssh, sans attendre un serveur qui ne répond plus. */
  let abandon!: () => void;
  const abandoned = new Promise<void>(done => { abandon = () => { killed = true; setTimeout(done, 5000); }; });
  /** Arrêt propre : les fenêtres le savent d'abord, puis chaque moteur sauvegarde. Le fichier part en dernier : un nouveau service attend jusque-là. */
  function stop(reason: string): Promise<void> {
    return stopping ??= (async () => {
      note(`stopping (${reason}), ${engines!.sessions().length} sessions`);
      for (const send of windows.values()) send({ type: "stopping" });
      // Un déplacement interrompu nettoie le serveur pendant que les moteurs sauvegardent : si la liaison est morte, ils ne l'attendent pas.
      const cleaned = Promise.race([abandoned, servers?.then(held => held.close()).catch(() => { /* Rien à nettoyer. */ })]);
      const opened = await bots?.catch(() => undefined);
      try { await opened?.close(); await engines!.stop(); await cleaned; await page.close(); }
      finally {
        opened?.release();
        withdrawService(directory, instance);
        control.close();
        control.closeAllConnections();
        note("stopped");
        ended(killed);
      }
    })();
  }
  try {
    if (!options.held()) throw new Error("Lost the background service lock while starting. Try again.");
    // Avant l'annonce : une fenêtre qui arrive aussitôt rejoint ces moteurs au lieu d'en lancer d'autres pour les mêmes sessions.
    const left = options.reopen ? readOpenSessions(directory) : [];
    if (options.reopen && !left.length && existsSync(openSessionsPath(directory))) note("the list of open sessions is unreadable: none reopened");
    for (const session of left) {
      let refused: string | undefined;
      // Une session abîmée n'empêche ni les autres de revenir, ni le service de démarrer.
      try { refused = engines.reopen(session); } catch (error) { refused = error instanceof Error ? error.message.replaceAll(homedir(), "~") : "error"; }
      note(`session ${session.id} ${refused ? `not reopened: ${refused}` : "reopening"}`);
    }
    keepOpenList(options.reopen);
    publishService(directory, { version: 1, instance, pid: process.pid, url: `http://127.0.0.1:${port}/`, token, startedAt, release: code });
  } catch (error) {
    control.close();
    await engines.stop();
    await page.close();
    throw error;
  }
  note(`started pid=${process.pid} node=${process.version}`);
  if (existsSync(join(settings, "bots")) || existsSync(join(settings, "plugins", "library.db"))) openBots().catch(() => note("bots unavailable"));
  return { stop, stopped, localBots: openBots };
}

/** Le processus du service : il prévient par IPC celui qui l'a lancé, puis ne dépend plus de lui. */
export async function runService(options: ServiceOptions = {}): Promise<number> {
  const tell = (message: { ready: true } | { failed: string }) => new Promise<void>(done => {
    if (process.connected) process.send!(message, undefined, undefined, () => done());
    else done();
  });
  process.on("disconnect", () => { /* Le lanceur est parti : le service reste. */ });
  setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_MS);
  process.stderr.on("error", () => { /* service.log refuse une ligne (disque plein) : elle est perdue, pas les sessions. */ });
  try {
    const service = await startService(options);
    if (!service) { note("already running"); await tell({ ready: true }); return 0; }
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void service.stop(signal); });
    await tell({ ready: true });
    if (process.connected) process.disconnect();
    if (await service.stopped) process.exit(0);
    return 0;
  } catch (error) {
    // Les erreurs de Node nomment des fichiers de la personne : le dossier personnel n'a pas à rester dans le journal.
    const message = error instanceof Error ? error.message : "Could not start the background service.";
    note(`failed: ${message.replaceAll(homedir(), "~")}`);
    await tell({ failed: message });
    return 1;
  } finally { if (process.connected) process.disconnect(); }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  process.exitCode = await runService({ ...parseGuiArgs(args.filter(arg => arg !== "--reopen")), reopen: process.platform === "win32" || args.includes("--reopen") });
}
