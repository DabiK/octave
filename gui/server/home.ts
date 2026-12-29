// Accueil de l'interface : dossiers récents et sessions récentes, lus dans les journaux de chaque projet.
// Les dossiers déjà ouverts et les noms choisis restent dans le dossier privé des réglages, hors des journaux.
import { SESSION_ID } from "../session-id.ts";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_MODEL, EFFORT_LEVELS, createModelAccess } from "../../src/models.ts";
import type { ModelAccess } from "../../src/models.ts";
import { readPreferences } from "../../src/preferences.ts";
import { inspectSession, sessionLogRoot } from "../../src/session-log.ts";

// Resolve equal timestamps without using the new engine's identity for an idle resumption.
const activitySession = Symbol("activitySession");
/** `lastActivityAt` is the last user message, or inherited recency for a continuation without a message. */
export interface RecentSession { id: string; folder: string; startedAt: string; status: string; model: string; title?: string; name?: string; resumedFrom?: string;
  lastActivityAt?: string; [activitySession]?: string }
const sessionRecency = (session: RecentSession) => session.lastActivityAt ?? session.startedAt;
const newestFirst = (a: RecentSession, b: RecentSession) => sessionRecency(b).localeCompare(sessionRecency(a))
  || (a[activitySession] ?? a.id).localeCompare(b[activitySession] ?? b.id);
export interface RecentFolder { path: string; openedAt: string; sessions: number; lastAt?: string; active: number }
export interface Home { folders: RecentFolder[]; sessions: RecentSession[]; currentName?: string }
/** Modèle et effort d'une nouvelle session lancée sans choix. */
export interface SessionDefaults { model: string; effort: string }

const FOLDERS_FILE = "dossiers.json", MAX_FOLDERS = 24, MAX_SESSIONS = 30, TITLE_SCAN_BYTES = 256 * 1024;
export { SESSION_ID };

/** Chemin saisi dans la page → dossier réel. Absolu ou commençant par `~`, existant, et un dossier. */
export async function resolveFolder(input: unknown): Promise<string> {
  if (typeof input !== "string" || !input.trim() || input.length > 4096 || input.includes("\0")) throw new Error("Invalid folder path.");
  const typed = input.trim();
  const expanded = typed === "~" ? homedir() : typed.startsWith("~/") ? join(homedir(), typed.slice(2)) : typed;
  if (!isAbsolute(expanded)) throw new Error("Enter an absolute path or a path starting with ~.");
  let path: string;
  try { path = await realpath(resolve(expanded)); } catch { throw new Error("Folder not found."); }
  if (!statSync(path).isDirectory()) throw new Error("This path is not a folder.");
  return path;
}

/** Catalogue des modèles, sans identifiants : il suffit pour savoir si un sélecteur existe. */
let catalogue: ModelAccess | undefined;
function known(selector: string): string | undefined {
  try { const model = (catalogue ??= createModelAccess({})).resolve(selector, { requireAuth: false }); return `${model.provider}/${model.id}`; }
  catch { return undefined; }
}

/**
 * Ce que le moteur prendra pour une nouvelle session sans choix, dans le même ordre que lui : options transmises au moteur,
 * PI_MODEL (l'environnement passe avant `envFile`, comme pour --env-file), préférences, puis réglage d'origine.
 * Comme le moteur, une préférence absente du catalogue est écartée, et un PI_MODEL inconnu laisse place au réglage d'origine.
 */
export function sessionDefaults(options: { flags?: string[]; environment?: NodeJS.ProcessEnv; envFile?: string; settings: string }): SessionDefaults {
  const flags = options.flags ?? [], environment = options.environment ?? process.env;
  const flag = (name: string) => { const at = flags.indexOf(name); return at >= 0 ? flags[at + 1]?.trim() : undefined; };
  let file: Record<string, string> = {};
  try { if (options.envFile) file = parseEnv(readFileSync(options.envFile, "utf8")) as Record<string, string>; } catch { /* Fichier absent ou illisible : ignoré, comme --env-file-if-exists. */ }
  const preferences = readPreferences(options.settings);
  const explicit = flag("--model"), fromEnvironment = (environment.PI_MODEL ?? file.PI_MODEL)?.trim();
  // Un modèle demandé par option et inconnu arrête le lancement : il est annoncé tel quel.
  const model = explicit ? known(explicit) ?? explicit
    : fromEnvironment ? known(fromEnvironment) ?? DEFAULT_MODEL
    : (preferences.model && known(preferences.model)) || DEFAULT_MODEL;
  const effort = EFFORT_LEVELS.find(level => level === (flag("--effort") ?? preferences.effort)) ?? "max";
  return { model, effort };
}

function readFolders(directory: string): { path: string; openedAt: string }[] {
  try {
    const value = JSON.parse(readFileSync(join(directory, FOLDERS_FILE), "utf8")) as unknown;
    return Array.isArray(value) ? value.filter((entry): entry is { path: string; openedAt: string } =>
      typeof entry?.path === "string" && isAbsolute(entry.path) && typeof entry.openedAt === "string") : [];
  } catch { return []; }
}

/** Retient un dossier ouvert, en tête de liste. Écriture atomique, fichier 0600 dans un dossier 0700. */
export function rememberFolder(directory: string, path: string, now = new Date()): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const folders = [{ path, openedAt: now.toISOString() }, ...readFolders(directory).filter(entry => entry.path !== path)].slice(0, MAX_FOLDERS);
  const target = join(directory, FOLDERS_FILE), temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(folders, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, target);
}

/** Session reprise par celle-ci, si son identité en nomme une valide. */
function origin(identity: { resumedFrom?: unknown }): { resumedFrom?: string } {
  return typeof identity.resumedFrom === "string" && SESSION_ID.test(identity.resumedFrom) ? { resumedFrom: identity.resumedFrom } : {};
}

/** Premier message de l'utilisateur, tel que le journal l'a gardé (extrait borné et masqué). */
export function sessionTitle(root: string, id: string): string | undefined {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(join(root, id, "events.jsonl"), "r");
    const buffer = Buffer.alloc(TITLE_SCAN_BYTES);
    const read = readSync(descriptor, buffer, 0, buffer.length, 0);
    for (const line of buffer.subarray(0, read).toString("utf8").split("\n")) {
      if (!line.includes("\"user_message\"")) continue;
      try {
        const event = JSON.parse(line) as { type?: string; agentId?: string; data?: { excerpt?: { text?: unknown } } };
        if (event.type !== "user_message" || (event.agentId ?? "main") !== "main" || typeof event.data?.excerpt?.text !== "string") continue;
        const title = event.data.excerpt.text.replace(/\s+/g, " ").trim();
        if (title) return title.length > 80 ? `${title.slice(0, 79)}…` : title;
      } catch { /* Ligne incomplète : on cherche la suivante. */ }
    }
  } catch { /* Journal illisible : pas de titre. */ }
  finally { if (descriptor !== undefined) closeSync(descriptor); }
  return undefined;
}

/** Sessions finies, par dossier de session : relire tout leur journal à chaque fin de tour donnerait la même ligne. Au-delà de la borne, les suivantes sont relues. */
const finished = new Map<string, { stamp: string; session: RecentSession }>(), MAX_FINISHED = 5000;

/** Une session lue dans son journal. Son dossier est celui où elle a été lancée. Lève si ce n'est pas une session. */
async function readSession(root: string, id: string): Promise<RecentSession> {
  const directory = join(root, id), { size, mtimeMs } = statSync(join(directory, "events.jsonl"));
  const stamp = `${size} ${mtimeMs} ${existsSync(join(directory, "failure.json"))}`, kept = finished.get(directory);
  if (kept?.stamp === stamp) return { ...kept.session };
  const { identity, status, lastUserMessageAt } = await inspectSession(root, id, { tail: 0 }), title = sessionTitle(root, id);
  const session: RecentSession = { id, folder: resolve(identity.cwd), startedAt: identity.startedAt, status, model: identity.model,
    ...(title ? { title } : {}), ...origin(identity), ...(lastUserMessageAt ? { lastActivityAt: lastUserMessageAt } : {}) };
  if (["finished", "error", "cancelled"].includes(status) && (kept || finished.size < MAX_FINISHED)) finished.set(directory, { stamp, session: { ...session } });
  return session;
}

/** Sessions d'un dossier de journaux, la plus récente en tête. */
async function readSessions(root: string): Promise<RecentSession[]> {
  const sessions: RecentSession[] = [];
  if (existsSync(root)) for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) try { sessions.push(await readSession(root, entry.name)); } catch { /* Dossier étranger ou incomplet : pas une session. */ }
  }
  return sessions.sort(newestFirst);
}

/**
 * Sessions d'un dossier, lues dans son journal. Avec HARNESS_SESSION_LOG_DIR commun, seules celles lancées dans ce dossier.
 * `roots` : les dossiers de journaux déjà lus, pour ne lire qu'une fois celui que plusieurs dossiers partagent.
 */
export async function folderSessions(folder: string, environment: NodeJS.ProcessEnv = process.env, roots = new Map<string, RecentSession[]>()): Promise<{ root: string; sessions: RecentSession[] }> {
  const root = sessionLogRoot(folder, environment), listed = roots.get(root) ?? await readSessions(root).catch(() => []);
  roots.set(root, listed);
  return { root, sessions: listed.filter(item => item.folder === folder) };
}

/** Une session de ce dossier, sans lire les autres, ou `undefined`. */
export async function folderSession(folder: string, id: string, environment: NodeJS.ProcessEnv = process.env): Promise<RecentSession | undefined> {
  if (!SESSION_ID.test(id)) return undefined;
  const session = await readSession(sessionLogRoot(folder, environment), id).catch(() => undefined);
  return session?.folder === folder ? session : undefined;
}

/** Une session retrouvée parmi les dossiers connus. */
export async function knownSession(directory: string, id: unknown, environment: NodeJS.ProcessEnv = process.env): Promise<RecentSession> {
  if (typeof id === "string") for (const { path } of readFolders(directory)) {
    const session = await folderSession(path, id, environment);
    if (session) return session;
  }
  throw new Error("Unknown session.");
}

/** Reprises remontées au plus pour titrer une conversation, comme la page relit au plus 32 journaux. */
const CONVERSATION_DEPTH = 32;

/**
 * Une ligne par conversation. Une reprise qui a reçu son premier message, ou dont le moteur tourne encore, continue la session
 * qu'elle a reprise : celle-ci s'efface, et la reprise prend le titre du premier message de la conversation. Une reprise
 * abandonnée avant tout message (rien à reprendre sur disque) ne masque rien : la session d'origine reste à reprendre.
 */
export function conversations(sessions: RecentSession[]): RecentSession[] {
  const byId = new Map(sessions.map(session => [session.id, session]));
  const continues = (session: RecentSession) => session.resumedFrom !== undefined && session.resumedFrom !== session.id
    && (session.lastActivityAt !== undefined || session.title !== undefined || session.status === "active");
  const continued = new Set(sessions.filter(continues).map(session => session.resumedFrom));
  return sessions.filter(session => !continued.has(session.id)).map(session => {
    if (!continues(session)) return session;
    let title = session.title, name = session.name, next = session.resumedFrom;
    let activity = session.lastActivityAt ? session : undefined, oldest = session;
    const seen = new Set([session.id]);
    while (next !== undefined && !seen.has(next) && seen.size <= CONVERSATION_DEPTH) {
      seen.add(next);
      const origin = byId.get(next);
      if (!origin) break;
      name ??= origin.name;
      if (origin.lastActivityAt) activity ??= origin;
      oldest = origin;
      if (origin.title) title = origin.title;
      next = origin.resumedFrom;
    }
    const source = activity ?? oldest;
    return { ...session, ...(title ? { title } : {}), ...(name ? { name } : {}), lastActivityAt: sessionRecency(source), [activitySession]: source.id };
  });
}

/** Un fichier privé par identifiant : deux lanceurs peuvent renommer des sessions différentes sans conflit. */
export function saveSessionName(directory: string, id: string, name: string): void {
  if (!SESSION_ID.test(id)) throw new Error("Unknown session.");
  name = name.trim();
  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) throw new Error("Invalid session name.");
  const names = join(directory, "noms-sessions");
  const target = join(names, id), temporary = `${target}.${process.pid}.tmp`;
  try {
    mkdirSync(names, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, name, { mode: 0o600 });
    renameSync(temporary, target);
  } catch { throw new Error("Could not save the session name."); }
}

function sessionName(directory: string, id: string): string | undefined {
  if (!SESSION_ID.test(id)) return;
  const path = join(directory, "noms-sessions", id);
  try { if (existsSync(path)) return readFileSync(path, "utf8"); } catch { /* Le titre automatique reste disponible. */ }
}

export async function readHome(directory: string, environment: NodeJS.ProcessEnv = process.env, currentId?: string): Promise<Home> {
  const folders: RecentFolder[] = [], sessions: RecentSession[] = [], roots = new Map<string, RecentSession[]>();
  for (const entry of readFolders(directory)) {
    try { if (!statSync(entry.path).isDirectory()) continue; } catch { continue; }
    // Une reprise reste dans le dossier de la session qu'elle reprend : les conversations se regroupent par dossier.
    const { sessions: rows } = await folderSessions(entry.path, environment, roots);
    for (const row of rows) {
      const name = sessionName(directory, row.id);
      if (name) row.name = name;
    }
    const listed = conversations(rows).sort(newestFirst);
    folders.push({ path: entry.path, openedAt: entry.openedAt, sessions: listed.length, ...(listed[0] ? { lastAt: sessionRecency(listed[0]) } : {}),
      active: listed.filter(item => item.status === "active").length });
    sessions.push(...listed);
  }
  sessions.sort(newestFirst);
  // La session de la page peut être plus ancienne que les trente dernières.
  const currentName = currentId && (sessions.find(row => row.id === currentId)?.name ?? sessionName(directory, currentId));
  return { folders, sessions: sessions.slice(0, MAX_SESSIONS), ...(currentName ? { currentName } : {}) };
}

/** Au-delà, seuls les derniers événements d'un journal sont relus : la page reste rapide sur une longue session. */
export const JOURNAL_BYTES = 8 * 1024 * 1024;

/**
 * Événements d'une session passée, retrouvée parmi les dossiers connus : l'identifiant ne sert de chemin qu'une fois sa forme vérifiée.
 * Le journal ne garde que des extraits bornés et masqués ; rien d'autre n'en sort.
 */
export async function readJournal(directory: string, sessionId: unknown, environment: NodeJS.ProcessEnv = process.env): Promise<{ session: RecentSession; events: unknown[]; truncated: boolean }> {
  const session = await knownSession(directory, sessionId, environment), path = join(sessionLogRoot(session.folder, environment), session.id, "events.jsonl");
  let text: string, start: number;
  try {
    const size = statSync(path).size;
    start = Math.max(0, size - JOURNAL_BYTES);
    const descriptor = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(size - start);
      let filled = 0;
      while (filled < buffer.length) {
        const read = readSync(descriptor, buffer, filled, buffer.length - filled, start + filled);
        if (read === 0) break;
        filled += read;
      }
      text = buffer.subarray(0, filled).toString("utf8");
    } finally { closeSync(descriptor); }
  } catch { throw new Error("Could not read the session log."); }
  const lines = text.split("\n");
  if (start > 0) lines.shift(); // Première ligne coupée par la fenêtre de lecture.
  const events: unknown[] = [];
  for (const line of lines) { if (!line.trim()) continue; try { events.push(JSON.parse(line)); } catch { /* Ligne incomplète : ignorée. */ } }
  return { session, events, truncated: start > 0 };
}
