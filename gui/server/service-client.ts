// Côté client du service d'arrière-plan : trouver celui de la personne, le lancer s'il manque, lui parler et l'arrêter.
// Le service publie son adresse et son jeton dans un fichier privé, comme un moteur dans engine.json.
import { checkConnectionSandbox } from "../../src/preferences.ts";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { dirname, isAbsolute, join, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ensurePrivateDirectory, privateEntry, publishPrivate } from "../../src/private-entry.ts";
import { publish } from "../../src/execution-store.ts";
import { ownNode } from "../../bin/bundle.ts";
import { modelAuthDirectory } from "../../src/model-auth.ts";
import type { BotReply, BotRequest } from "../bot-contract.ts";
import { SESSION_ID } from "../session-id.ts";
import type { Release } from "./release.ts";

export interface ServiceInfo { version: 1; instance: string; pid: number; url: string; token: string; startedAt: string; release: Release }
/** `waiting` : moteur d'attente, sans projet ; `running` : un tour est en cours. */
export interface ServiceSession { id?: string; folder: string; pid: number; running: boolean; /** Arrêt demandé, sauvegarde en cours. */ closing?: true; waiting?: true; /** Un bot : il revient avec le service, sans qu'on le rouvre. */ bot?: true }
export interface ServiceStatus { instance: string; pid: number; startedAt: string; release: Release; /** Port de la page. */ port: number;
  stopping: boolean; windows: number; sessions: ServiceSession[]; /** Dernier fil local montré, jamais une demande de reprise. */ view?: string; /** Ce service sait garder la liste de ses sessions pour le suivant. */ reopens?: true }

/** Session ouverte pour un terminal. `directory` : le dossier privé de son journal, où le moteur publie son accès. */
export interface OpenedSession { id: string; folder: string; directory: string; name?: string }

/** Ce qu'une fenêtre demande au service. Son environnement ne sert qu'aux sessions qu'elle lance elle-même. */
export interface WindowRequest { view?: string; /** Une fenêtre SSH : l’interface est servie sur l’autre machine. */ bridge?: true; /** Un terminal : il rejoint le moteur lui-même, sans la page. */ terminal?: true; /** Absent : la page demandera un dossier. */ folder?: string; flags: string[]; environment: NodeJS.ProcessEnv; envFile: string }
/** Ce que le service répond à une fenêtre, une ligne JSON par événement, tant qu'elle reste ouverte. */
export type WindowEvent = { type: "opened"; window: string } | { type: "log"; line: string } | { type: "link"; link: string } | { type: "session"; session: OpenedSession } | { type: "error"; message: string } | { type: "stopping" };

const INFO_FILE = "service.json", LOG_FILE = "service.log", OPEN_FILE = "open-sessions.json";
const PROBE_MS = 10_000, START_MS = 60_000, STOP_MS = 10 * 60_000, PREVIOUS_MS = 2 * 60_000, POLL_MS = 100;
export const SERVICE_ENTRY = fileURLToPath(new URL("./service.ts", import.meta.url));

/** Un service par dossier de réglages, donc un par personne. */
export function serviceDirectory(settings = modelAuthDirectory()): string {
  if (!isAbsolute(settings)) throw new Error("HARNESS_AUTH_DIR must be an absolute path.");
  return join(settings, "service");
}

/** Dossier 0700 de cette personne : le fichier de connexion y porte un jeton. */
export function privateServiceDirectory(directory: string): string {
  ensurePrivateDirectory(directory);
  if (process.platform === "win32") privateEntry(logPath(directory), false, true);
  return directory;
}

/** Écrit le fichier de connexion en une fois. `link` échoue si un autre service a publié le sien entre-temps. */
export function publishService(directory: string, info: ServiceInfo): void {
  if (process.platform === "win32") privateEntry(directory, true);
  const path = join(directory, INFO_FILE), temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(info)}\n`, { flag: "wx", mode: 0o600 });
    publishPrivate(temporary, path, false);
  } finally { rmSync(temporary, { force: true }); }
}

/**
 * Le service publié, ou `undefined`. Un fichier illisible vaut absent : il est remplacé au prochain démarrage. Une version d'Octave
 * lit donc aussi le fichier des autres : ces champs, `/status`, `/window` et `/stop` doivent rester compris d'une mise à jour à l'autre.
 */
export function readService(directory: string): ServiceInfo | undefined {
  if (process.platform === "win32" && (!privateEntry(directory, true, true) || !privateEntry(join(directory, INFO_FILE), false, true))) return;
  try {
    const info = JSON.parse(readFileSync(join(directory, INFO_FILE), "utf8")) as Partial<ServiceInfo> | null;
    if (info?.version === 1 && typeof info.instance === "string" && typeof info.pid === "number" && Number.isSafeInteger(info.pid) && info.pid > 0
      && typeof info.url === "string" && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/$/.test(info.url) && typeof info.token === "string" && /^[0-9a-f]{64}$/.test(info.token)
      && typeof info.startedAt === "string" && typeof info.release?.home === "string" && typeof info.release.fingerprint === "string") return info as ServiceInfo;
  } catch { /* Absent ou illisible. */ }
  return undefined;
}

/** Retire le fichier de connexion, seulement s'il est encore celui de ce service. */
export function withdrawService(directory: string, instance: string | undefined): void {
  if (readService(directory)?.instance === instance) rmSync(join(directory, INFO_FILE), { force: true });
}

/**
 * Une session ouverte, avec de quoi la rouvrir après un redémarrage de la machine. `resumed` : celle qu'elle continue, à reprendre
 * si elle-même n'a rien enregistré. `environment` : le PATH et les réglages de sa fenêtre, sans clé.
 */
export interface OpenSession { id: string; resumed?: string; folder: string; root: string; environment: Record<string, string>; envFile: string }

export const openSessionsPath = (directory: string) => join(directory, OPEN_FILE);

/** Remplace la liste des sessions à rouvrir, de la moins à la plus récemment montrée. Vide, elle disparaît. */
export function writeOpenSessions(directory: string, sessions: readonly OpenSession[]): void {
  if (process.platform === "win32") privateEntry(directory, true);
  const path = openSessionsPath(directory);
  // Écrite jusqu'au disque : une coupure de courant peut suivre aussitôt.
  if (sessions.length) publish(path, { version: 1, sessions }); else rmSync(path, { force: true });
}

/** Une liste illisible vaut vide : ses sessions restent à reprendre à la main. */
export function readOpenSessions(directory: string): OpenSession[] {
  if (process.platform === "win32" && (!privateEntry(directory, true, true) || !privateEntry(openSessionsPath(directory), false, true))) return [];
  const texts = (...values: unknown[]) => values.every(value => typeof value === "string" && !value.includes("\0"));
  try {
    const file = JSON.parse(readFileSync(openSessionsPath(directory), "utf8")) as { version?: unknown; sessions?: unknown } | null;
    if (file?.version !== 1 || !Array.isArray(file.sessions)) return [];
    return (file.sessions as (Partial<OpenSession> | null)[]).filter((item): item is OpenSession => !!item && texts(item.id, item.folder, item.root, item.envFile)
      && [item.id, ...(item.resumed === undefined ? [] : [item.resumed])].every(id => SESSION_ID.test(id!))
      && !!item.environment && typeof item.environment === "object" && texts(...Object.values(item.environment)));
  } catch { return []; }
}

export const logPath = (directory: string) => join(directory, LOG_FILE);

/**
 * Environnement du service, le même d'où qu'il soit lancé (terminal, Finder, ouverture de session). Il sert tous les projets :
 * ni clé, ni variable de session, ni PATH d'un projet n'y entre. Les moteurs reçoivent celui de leur fenêtre.
 */
export function serviceEnvironment(environment: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform === "win32") {
    // Aucune commande du projet dans ce PATH. Les moteurs de fenêtre, eux, reçoivent son propre environnement.
    const names = new Set(["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "PROGRAMDATA",
      "USERPROFILE", "USERNAME", "USERDOMAIN", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "TEMP", "TMP", "LANG", "TZ", "HARNESS_AUTH_DIR"]);
    const env = Object.fromEntries(Object.entries(environment).filter(([name, value]) => value !== undefined && names.has(name.toUpperCase())));
    const root = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
    const programs = env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files";
    const system = win32.join(root, "System32");
    return { ...env, PATH: [dirname(process.execPath), system, root, win32.join(system, "WindowsPowerShell", "v1.0"), win32.join(system, "OpenSSH"),
      win32.join(programs, "Git", "cmd")].join(";") };
  }
  const own = ownNode(fileURLToPath(new URL("../..", import.meta.url)));
  const kept = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LANGUAGE", "TZ", "__CF_USER_TEXT_ENCODING", "HARNESS_AUTH_DIR", ...DISPLAY_VARIABLES];
  return { ...Object.fromEntries(Object.entries(environment).filter(([name, value]) => value !== undefined && (kept.includes(name) || name.startsWith("LC_")))),
    // Le Node d'une version téléchargée en dernier recours, pour npx et uvx : la machine peut n'en avoir aucun.
    PATH: ["/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", ...(own ? [dirname(own)] : [])].join(":") };
}

/** L'écran où s'ouvre la fenêtre de choix de dossier, sous Linux. */
export const DISPLAY_VARIABLES = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_CURRENT_DESKTOP", "XDG_DATA_DIRS", "DBUS_SESSION_BUS_ADDRESS"];

class Refused extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

/** Requête au canal de contrôle : boucle locale, jeton en en-tête, jamais dans l'adresse. */
function call(info: ServiceInfo, method: "GET" | "POST", path: string, body?: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<IncomingMessage> {
  return new Promise((done, fail) => {
    const request = httpRequest(new URL(path, info.url), { method, agent: false, signal: options.signal,
      headers: { Authorization: `Bearer ${info.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) } }, response => {
      request.setTimeout(0);
      done(response);
    });
    if (options.timeoutMs) request.setTimeout(options.timeoutMs, () => { request.destroy(Object.assign(new Error("No answer."), { code: "ETIMEDOUT" })); });
    request.once("error", fail);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function text(response: IncomingMessage): Promise<string> {
  let value = "";
  for await (const chunk of response.setEncoding("utf8")) value += chunk;
  return value;
}

async function json<T>(info: ServiceInfo, method: "GET" | "POST", path: string, body?: unknown, timeoutMs = PROBE_MS, signal?: AbortSignal): Promise<T> {
  const response = await call(info, method, path, body, { timeoutMs, signal }), value = await text(response);
  if (response.statusCode !== 200) throw new Refused(response.statusCode ?? 0, value || "The background service refused the request.");
  return JSON.parse(value) as T;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

/**
 * L'état du service publié, ou `undefined` s'il n'existe plus. Le PID ne prouve rien, il a pu resservir : seul ce service connaît
 * son jeton et son instance. Un processus vivant qui ne répond pas n'est pas remplacé : ses moteurs tournent peut-être encore.
 */
export async function serviceStatus(info: ServiceInfo | undefined): Promise<ServiceStatus | undefined> {
  if (!info) return undefined;
  try {
    const status = await json<ServiceStatus>(info, "GET", "/status");
    return status.instance === info.instance ? status : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT" && alive(info.pid))
      throw new Error(process.platform === "win32" ? `The background service (pid ${info.pid}) is not responding. Check it in Task Manager, then try again.`
        : `The background service (pid ${info.pid}) is not responding. Stop it with kill ${info.pid}, then try again.`);
    return undefined;
  }
}

/** Options du moteur sans la reprise demandée, avec ou sans identifiant de session. */
export function withoutResume(flags: readonly string[]): string[] {
  return flags.filter((arg, index) => arg !== "--resume" && arg !== "--here" && !(flags[index - 1] === "--resume" && !arg.startsWith("--")));
}

/** Les anciennes versions ne savent pas distinguer deux fils ouverts. Ne pas en choisir un au hasard. */
export function lastView(status: ServiceStatus): string | undefined {
  if (status.view && SESSION_ID.test(status.view)) return status.view;
  const local = status.sessions.filter(item => !item.waiting && !item.bot && !item.closing);
  return local.length === 1 ? local[0]?.id : undefined;
}

export interface Joined { info: ServiceInfo; status: ServiceStatus; /** Lancé par cet appel : il n'a encore servi personne d'autre. Faux par systemd, où il peut rouvrir des sessions. */ started: boolean }
/** Lance le service autrement qu'en processus détaché. Rend la raison d'un échec, et cesse de le suivre quand `signal` se ferme. */
export type ServiceLauncher = (signal: AbortSignal) => Promise<string | undefined>;
export interface StartOptions { directory: string; environment: NodeJS.ProcessEnv; port?: number; entry?: string; signal?: AbortSignal;
  /** Lancement par systemd, s'il démarre avec la machine. Un port demandé ne vaut que pour un service détaché. */ launch?: ServiceLauncher }

/** Processus détaché : il survit à la fenêtre, au terminal et à ce processus. Il dit par IPC s'il est prêt ou pourquoi il a échoué. */
function launchService({ directory, environment, port, entry = SERVICE_ENTRY }: StartOptions): { child: ChildProcess; ended: Promise<string | undefined> } {
  const log = openSync(logPath(privateServiceDirectory(directory)), "a", 0o600);
  try {
    const child = spawn(process.execPath, [entry, ...(port === undefined ? [] : ["--port", String(port)])],
      { cwd: directory, detached: true, windowsHide: true, env: serviceEnvironment(environment), stdio: ["ignore", "ignore", log, "ipc"] });
    const ended = new Promise<string | undefined>(done => {
      let reason: string | undefined;
      child.once("message", message => {
        reason = typeof (message as { failed?: unknown } | null)?.failed === "string" ? (message as { failed: string }).failed : undefined;
        if (child.connected) child.disconnect();
        if (reason === undefined) done(undefined);
      });
      child.once("error", error => done(error.message));
      child.once("exit", code => done(reason ?? (code === 0 ? undefined : `The background service stopped while starting. See ${logPath(directory)}.`)));
    });
    child.unref();
    return { child, ended };
  } finally { closeSync(log); }
}

/**
 * Rejoint le service, ou le lance. Deux appels simultanés peuvent lancer deux processus : le verrou du service n'en laisse
 * vivre qu'un, et les deux appels rejoignent celui qui a publié son fichier.
 */
export async function ensureService(options: StartOptions): Promise<Joined> {
  // Le lancement réveille les bots avant même que la fenêtre envoie sa demande.
  checkConnectionSandbox(dirname(options.directory), options.environment,
    options.environment.OCTAVE_ENV_FILE?.trim() || join(import.meta.dirname, "../../.env.local"));
  const joined = new AbortController();
  try { return await joinOrStart(options, joined.signal); } finally { joined.abort(); }
}

async function joinOrStart(options: StartOptions, joined: AbortSignal): Promise<Joined> {
  const launch = options.port === undefined ? options.launch : undefined;
  let launched: { child?: ChildProcess; ended: Promise<string | undefined> } | undefined, failure: string | undefined, settled = false;
  let deadline = Date.now() + START_MS, stopping: number | undefined;
  for (;;) {
    options.signal?.throwIfAborted();
    const info = readService(options.directory), status = await serviceStatus(info);
    if (info && status && !status.stopping) return { info, status, started: launched?.child?.pid === info.pid };
    // Un service qui s'arrête sauvegarde ses sessions : le suivant attend, il ne doit pas les reprendre en même temps.
    if (info && status) {
      deadline = Date.now() + START_MS;
      if (Date.now() - (stopping ??= Date.now()) > PREVIOUS_MS) throw new Error(`The previous background service (pid ${info.pid}) is still saving its sessions. Try again in a moment, or run octave service kill to end it without saving.`);
    }
    else if (failure !== undefined) throw new Error(failure);
    else if (!launched || settled) {
      settled = false;
      launched = launch ? { ended: launch(joined) } : launchService(options);
      void launched.ended.then(reason => { failure = reason; settled = true; });
    }
    if (Date.now() > deadline) throw new Error(`The background service did not start. See ${logPath(options.directory)}.`);
    await sleep(POLL_MS, undefined, { signal: options.signal });
  }
}

export class ServiceBusy extends Error {}

/** `force` : interrompre tout tour en cours ; `interrupt` : seulement ceux de ces sessions ; `kill` : ne pas attendre les sauvegardes ;
 * `reopen` : garder la liste des sessions, que rouvre un service lancé par systemd. */
export interface StopOptions { windows?: number; force?: boolean; interrupt?: string[]; unused?: string; kill?: boolean; reopen?: boolean; timeoutMs?: number }

/**
 * Demande l'arrêt. Le service refuse si un tour non accepté est en cours. `unused` : l'arrêter seulement si aucune autre fenêtre
 * que celle-ci ne l'utilise. Rend `false` si le service tourne encore après `timeoutMs`.
 */
export async function stopService(directory: string, info: ServiceInfo, { timeoutMs = STOP_MS, ...body }: StopOptions = {}): Promise<boolean> {
  try { await json(info, "POST", "/stop", body); }
  catch (error) {
    if (error instanceof Refused) throw error.status === 409 ? new ServiceBusy(error.message) : error;
    if (await serviceStatus(info)) throw error;
  }
  // Le service retire son fichier une fois ses moteurs sortis, puis se termine aussitôt.
  const deadline = Date.now() + timeoutMs;
  while (readService(directory)?.instance === info.instance && alive(info.pid)) {
    if (Date.now() > deadline) return false;
    await sleep(POLL_MS);
  }
  for (let attempt = 0; attempt < 50 && alive(info.pid); attempt++) await sleep(POLL_MS);
  return true;
}

/** Arrête une seule session, sauvegardée comme à l'arrêt du service. */
export async function stopSession(info: ServiceInfo, session: string, force: boolean): Promise<void> {
  try { await json(info, "POST", "/stop", { session, force }, STOP_MS); }
  catch (error) { throw error instanceof Refused && error.status === 409 ? new ServiceBusy(error.message) : error; }
}

/** Demande d'un terminal sur les sessions, au nom de sa fenêtre : son environnement et ses options valent pour celles qu'il crée. */
export async function askSessions<T>(info: ServiceInfo, window: string, path: "/sessions" | "/open" | "/leave" | "/rename" | "/manage", body: object = {}): Promise<T> {
  // Un moteur qui démarre ou finit sa sauvegarde peut prendre plus que le délai d'une simple lecture.
  return json<T>(info, "POST", path, { window, ...body }, path === "/open" ? START_MS + PREVIOUS_MS : PROBE_MS * 3);
}

type BotAction = Exclude<BotRequest["action"], "watch">;
/** Demande d'un terminal sur les bots, la même que celle d'une page. `open` rend la session à rejoindre au lieu d'un lien. */
export async function askBots<A extends BotAction>(info: ServiceInfo, request: BotRequest & { action: A }, window?: string, signal?: AbortSignal): Promise<A extends "open" ? OpenedSession : BotReply<A>> {
  // Un moteur qui démarre, ou qui finit sa sauvegarde, prend plus que le délai d'une lecture.
  const wait = ({ open: START_MS + PREVIOUS_MS, start: START_MS + PREVIOUS_MS, stop: STOP_MS, update: STOP_MS, remove: STOP_MS, link: START_MS,
    // Un outil peut travailler cinq minutes ; un premier lancement télécharge son paquet.
    "plugin-call": 6 * 60_000, "plugin-connect": 6 * 60_000 } as Partial<Record<BotAction, number>>)[request.action] ?? PROBE_MS * 3;
  try { return await json(info, "POST", "/bots", window === undefined ? request : { ...request, window }, wait, signal); }
  catch (error) {
    // Lancé avant une mise à jour, il prend cette demande pour celle d'un bot sans identifiant.
    if (error instanceof Refused && request.action === "connectors") throw new Error("The background service still runs an older version of Octave. Run octave service restart.");
    throw error instanceof Refused && error.status === 404 ? new Error("The background service still runs a version of Octave that keeps bots in the app only. Run octave service restart.") : error;
  }
}

/** Gestion des plugins du profil, après une réponse de la personne dans son terminal. */
export async function managePlugins<A extends "plugins" | "plugin-import" | "plugin-connect" | "plugin-signin" | "plugin-remove">(info: ServiceInfo, request: BotRequest & { action: A }): Promise<BotReply<A>> {
  return json(info, "POST", "/bots", { ...request, terminal: true }, request.action === "plugin-connect" ? 6 * 60_000 : PROBE_MS * 3);
}

/** Ouvre une fenêtre et suit ses événements. Fermer `signal` ferme la fenêtre, jamais ses sessions. */
export async function* openWindow(info: ServiceInfo, body: WindowRequest, signal: AbortSignal): AsyncGenerator<WindowEvent> {
  const response = await call(info, "POST", "/window", body, { signal });
  if (response.statusCode !== 200) throw new Error(await text(response) || "The background service refused the window.");
  // Lu par morceaux : si le service est tué, l'itération lève au lieu d'attendre une ligne qui ne viendra plus.
  let pending = "";
  for await (const chunk of response.setEncoding("utf8")) {
    const lines = (pending + String(chunk)).split("\n");
    pending = lines.pop()!;
    for (const line of lines) if (line) yield JSON.parse(line) as WindowEvent;
  }
}
