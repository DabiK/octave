// Accueil de l'interface : dossiers récents et sessions récentes, lus dans les journaux de chaque projet.
// Les dossiers déjà ouverts et les noms choisis restent dans le dossier privé des réglages, hors des journaux.
import { SESSION_ID } from "../session-id.ts";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_MODEL, EFFORT_LEVELS, createModelAccess } from "../../src/models.ts";
import type { ModelAccess } from "../../src/models.ts";
import { readPreferences } from "../../src/preferences.ts";
import { inspectSession, listSessions, sessionLogRoot } from "../../src/session-log.ts";

/** `resumedFrom` : la session reprise par celle-ci, dont elle continue la conversation. */
export interface RecentSession { id: string; folder: string; startedAt: string; status: string; model: string; title?: string; name?: string; resumedFrom?: string }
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

/** Sessions d'un dossier, lues dans son journal. Avec HARNESS_SESSION_LOG_DIR commun, seules celles lancées dans ce dossier. */
export async function folderSessions(folder: string, environment: NodeJS.ProcessEnv = process.env): Promise<{ root: string; sessions: RecentSession[] }> {
  const root = sessionLogRoot(folder, environment);
  const listed = await listSessions(root).catch(() => []);
  return { root, sessions: listed.filter(item => resolve(item.identity.cwd) === folder).map(item => {
    const title = sessionTitle(root, item.identity.sessionId);
    return { id: item.identity.sessionId, folder, startedAt: item.identity.startedAt, status: item.status, model: item.identity.model, ...(title ? { title } : {}),
      ...origin(item.identity) };
  }) };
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
    && (session.title !== undefined || session.status === "active");
  const continued = new Set(sessions.filter(continues).map(session => session.resumedFrom));
  return sessions.filter(session => !continued.has(session.id)).map(session => {
    if (!continues(session)) return session;
    let title = session.title, name = session.name, next = session.resumedFrom;
    const seen = new Set([session.id]);
    while (next !== undefined && !seen.has(next) && seen.size <= CONVERSATION_DEPTH) {
      seen.add(next);
      const origin = byId.get(next);
      if (!origin) break;
      name ??= origin.name;
      if (origin.title) title = origin.title;
      next = origin.resumedFrom;
    }
    return { ...session, ...(title ? { title } : {}), ...(name ? { name } : {}) };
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
  const folders: RecentFolder[] = [], sessions: RecentSession[] = [];
  for (const entry of readFolders(directory)) {
    try { if (!statSync(entry.path).isDirectory()) continue; } catch { continue; }
    // Une reprise reste dans le dossier de la session qu'elle reprend : les conversations se regroupent par dossier.
    const { sessions: rows } = await folderSessions(entry.path, environment);
    for (const row of rows) {
      const name = sessionName(directory, row.id);
      if (name) row.name = name;
    }
    const listed = conversations(rows);
    folders.push({ path: entry.path, openedAt: entry.openedAt, sessions: listed.length, ...(listed[0] ? { lastAt: listed[0].startedAt } : {}),
      active: listed.filter(item => item.status === "active").length });
    sessions.push(...listed);
  }
  sessions.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  // La session de la page peut être plus ancienne que les trente dernières.
  const currentName = currentId && (sessions.find(row => row.id === currentId)?.name ?? sessionName(directory, currentId));
  return { folders, sessions: sessions.slice(0, MAX_SESSIONS), ...(currentName ? { currentName } : {}) };
}

/** Au-delà, seuls les derniers événements d'un journal sont relus : la page reste rapide sur une longue session. */
export const JOURNAL_BYTES = 8 * 1024 * 1024;

/**
 * Événements d'une session passée, retrouvée parmi les dossiers connus : l'identifiant ne sert jamais de chemin.
 * Le journal ne garde que des extraits bornés et masqués ; rien d'autre n'en sort.
 */
export async function readJournal(directory: string, sessionId: unknown, environment: NodeJS.ProcessEnv = process.env): Promise<{ session: RecentSession; events: unknown[]; truncated: boolean }> {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("Unknown session.");
  for (const entry of readFolders(directory)) {
    // Seule la session demandée est inspectée, et seulement dans un dossier où elle existe : pas de parcours de toutes les sessions.
    const root = sessionLogRoot(entry.path, environment);
    if (!existsSync(join(root, sessionId, "session.json"))) continue;
    let inspection: Awaited<ReturnType<typeof inspectSession>>;
    try { inspection = await inspectSession(root, sessionId, { tail: 0 }); } catch { continue; }
    if (resolve(inspection.identity.cwd) !== entry.path) continue;
    const title = sessionTitle(root, sessionId);
    const session: RecentSession = { id: sessionId, folder: entry.path, startedAt: inspection.identity.startedAt, status: inspection.status,
      model: inspection.identity.model, ...(title ? { title } : {}), ...origin(inspection.identity) };
    const path = join(root, sessionId, "events.jsonl");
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
  throw new Error("Unknown session.");
}
