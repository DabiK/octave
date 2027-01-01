// Accueil de l'interface : dossiers récents et sessions récentes, lus dans les journaux de chaque projet.
// Les dossiers déjà ouverts et les noms choisis restent dans le dossier privé des réglages, hors des journaux.
import { randomUUID } from "node:crypto";
import { MAX_SESSION_SELECTION, SESSION_ID } from "../session-id.ts";
import type { SessionAction, SessionCollection } from "../session-id.ts";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_MODEL, EFFORT_LEVELS, REQUESTED_THINKING_LEVEL, createModelAccess } from "../../src/models.ts";
import type { ModelAccess } from "../../src/models.ts";
import { readAttachment } from "../../src/move/attachment.ts";
import { readMoved, resumeThere } from "../../src/move/mark.ts";
import { latestReceipt } from "../../src/execution-store.ts";
import { readPreferences } from "../../src/preferences.ts";
import { inspectSession, sessionLogRoot, sourceFolder } from "../../src/session-log.ts";

// Resolve equal timestamps without using the new engine's identity for an idle resumption.
const activitySession = Symbol("activitySession");
const restoredAt = Symbol("restoredAt");
/** Dossier où la session reprise a été lancée : un autre que celui-ci après `--resume id --here`. */
const originFolder = Symbol("originFolder");
const imported = Symbol("imported");
/** `lastActivityAt` is the last user message, or inherited recency for a continuation without a message. */
export interface RecentSession { id: string; folder: string; startedAt: string; status: string; model: string; title?: string; name?: string; resumedFrom?: string;
  lastActivityAt?: string; /** Sessions dont celle-ci continue la conversation, de la plus proche à la plus ancienne. */ lineage?: string[]; [activitySession]?: string; [restoredAt]?: string; [originFolder]?: string;
  [imported]?: { tip: string; original: string } }
const sessionRecency = (session: RecentSession) => session.lastActivityAt ?? session.startedAt;
const newestFirst = (a: RecentSession, b: RecentSession) => sessionRecency(b).localeCompare(sessionRecency(a))
  || (a[activitySession] ?? a.id).localeCompare(b[activitySession] ?? b.id);
export interface RecentFolder { path: string; openedAt: string; sessions: number; lastAt?: string; active: number }
export interface Home { folders: RecentFolder[]; sessions: RecentSession[]; archived?: RecentSession[]; trashed?: RecentSession[]; currentCollection?: Exclude<SessionCollection, "sessions">; currentName?: string }
/** Modèle et effort d'une nouvelle session lancée sans choix. */
export interface SessionDefaults { model: string; effort: string }

const FOLDERS_FILE = "dossiers.json", COLLECTIONS_FILE = "session-collections.json", MAX_FOLDERS = 24, MAX_SESSIONS = 30, TITLE_SCAN_BYTES = 256 * 1024;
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
  const effort = EFFORT_LEVELS.find(level => level === (flag("--effort") ?? preferences.effort)) ?? REQUESTED_THINKING_LEVEL;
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
export function rememberFolder(directory: string, path: string, now = new Date(), importedId?: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const folders = [{ path, openedAt: now.toISOString() }, ...readFolders(directory).filter(entry => entry.path !== path)].slice(0, MAX_FOLDERS);
  const target = join(directory, FOLDERS_FILE), temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(folders, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, target);
  // Comme une restauration, un import reste retrouvable après éviction du dossier des récents.
  if (importedId && SESSION_ID.test(importedId)) {
    const collections = sessionCollections(directory), existing = collections.get(importedId);
    collections.set(importedId, existing ? { ...existing, folder: path } : { folder: path, collection: "sessions", restoredAt: now.toISOString() });
    saveCollections(directory, collections);
  }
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

/** Une session et son dossier actuel. Une importation peut remplacer le rattachement sans changer le journal. */
async function readSession(root: string, id: string): Promise<RecentSession> {
  const directory = join(root, id), { size, mtimeMs } = statSync(join(directory, "events.jsonl"));
  const attachment = readAttachment(directory);
  const stamp = `${size} ${mtimeMs} ${existsSync(join(directory, "failure.json"))} ${JSON.stringify(attachment)}`, kept = finished.get(directory);
  if (kept?.stamp === stamp) return { ...kept.session };
  const { identity, status, lastUserMessageAt } = await inspectSession(root, id, { tail: 0 }), title = sessionTitle(root, id);
  const session: RecentSession = { id, folder: attachment?.folder ?? resolve(identity.cwd), startedAt: identity.startedAt, status, model: identity.model,
    ...(title ? { title } : {}), ...origin(identity), ...(lastUserMessageAt ? { lastActivityAt: lastUserMessageAt } : {}),
    ...(attachment ? { [imported]: { tip: attachment.tip, original: resolve(identity.cwd) } } : {}),
    [originFolder]: resolve(String(sourceFolder(identity))) };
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

/** Session reprise par `row`, si elle vient bien du dossier que `row` a noté. Elle se range avec la conversation qui la continue. */
function originOf(row: RecentSession, found: RecentSession | undefined): RecentSession | undefined {
  return found && (found[imported]?.original ?? found.folder) === row[originFolder] ? { ...found, folder: row.folder } : undefined;
}

/** Ancêtres importés ou venus d'autres dossiers que ces sessions continuent, de proche en proche. */
function relocatedOrigins(sessions: RecentSession[], listed: RecentSession[]): RecentSession[] {
  const byId = new Map(listed.map(row => [row.id, row])), own = new Set(sessions.map(row => row.id)), seen = new Set<string>();
  const origins: RecentSession[] = [];
  for (let row of sessions) while (row.resumedFrom && !seen.has(row.resumedFrom)) {
    const found = originOf(row, byId.get(row.resumedFrom));
    if (!found) break;
    seen.add(found.id);
    if (!own.has(found.id)) origins.push(found);
    row = found;
  }
  return origins;
}

/**
 * Sessions d'un dossier, lues dans son journal. Avec HARNESS_SESSION_LOG_DIR commun, seules celles qui lui sont rattachées.
 * `origins` : les ancêtres importés ou venus d'un autre dossier, pour le fil et le titre seulement.
 * `roots` : les dossiers de journaux déjà lus, pour ne lire qu'une fois celui que plusieurs dossiers partagent.
 */
export async function folderSessions(folder: string, environment: NodeJS.ProcessEnv = process.env, roots = new Map<string, RecentSession[]>()): Promise<{ root: string; sessions: RecentSession[]; origins: RecentSession[] }> {
  const root = sessionLogRoot(folder, environment), listed = roots.get(root) ?? await readSessions(root).catch(() => []);
  roots.set(root, listed);
  const sessions = listed.filter(item => item.folder === folder && (!item[imported] || item[imported].tip === item.id));
  return { root, sessions, origins: relocatedOrigins(sessions, listed) };
}

/** Une session de ce dossier, sans lire les autres, ou `undefined`. */
export async function folderSession(folder: string, id: string, environment: NodeJS.ProcessEnv = process.env): Promise<RecentSession | undefined> {
  if (!SESSION_ID.test(id)) return undefined;
  const session = await readSession(sessionLogRoot(folder, environment), id).catch(() => undefined);
  return session?.folder === folder ? session : undefined;
}

/** Un retour dans un worktree conserve l’UUID et laisse le journal de départ en lecture seule.
 * Le rattachement publié à l’import désigne le propriétaire, pas l’ordre d’ouverture des dossiers.
 * Après plusieurs retours, préférer le rattachement non reparti, sinon le dernier départ connu. */
function importedOwners(environment: NodeJS.ProcessEnv) {
  const owners = new Map<string, RecentSession>();
  const departure = (row: RecentSession) => {
    try {
      const moved = readMoved(join(sessionLogRoot(row.folder, environment), row.id), true);
      return moved ? Date.parse(moved.at) : Infinity;
    } catch { return -Infinity; }
  };
  function register(row: RecentSession) {
    if (!row[imported]) return;
    const previous = owners.get(row.id);
    if (previous) {
      const before = departure(previous), after = departure(row);
      if (before > after || (before === after && previous.folder <= row.folder)) return;
    }
    owners.set(row.id, row);
  }
  return { register, get: (id: string) => owners.get(id), owns: (row: RecentSession) => (owners.get(row.id)?.folder ?? row.folder) === row.folder };
}

/** Une session retrouvée parmi les dossiers connus. */
export async function knownSession(directory: string, id: unknown, environment: NodeJS.ProcessEnv = process.env): Promise<RecentSession> {
  if (typeof id === "string" && SESSION_ID.test(id)) {
    const folders = new Set(readFolders(directory).map(({ path }) => path));
    // A filed thread must remain readable with its full lineage, even outside recent folders.
    for (const { folder } of sessionCollections(directory).values()) folders.add(folder);
    const owners = importedOwners(environment), checked = new Set<string>();
    let first: RecentSession | undefined;
    for (const folder of folders) {
      const root = sessionLogRoot(folder, environment);
      if (checked.has(root)) continue;
      checked.add(root);
      const row = await readSession(root, id).catch(() => undefined);
      if (!row || !folders.has(row.folder) || sessionLogRoot(row.folder, environment) !== root) continue;
      first ??= row;
      owners.register(row);
    }
    if (first) return owners.get(id) ?? first;
    const roots = new Map<string, RecentSession[]>();
    for (const folder of folders) {
      const session = (await folderSessions(folder, environment, roots)).origins.find(row => row.id === id);
      if (session) return session;
    }
  }
  throw new Error("Unknown session.");
}

/** Reprises remontées au plus pour titrer une conversation, comme la page relit au plus 32 journaux. */
const CONVERSATION_DEPTH = 32;

const continues = (session: RecentSession) => session.resumedFrom !== undefined && session.resumedFrom !== session.id
  && (session[imported] !== undefined || session.lastActivityAt !== undefined || session.title !== undefined || session.status === "active");

function conversationEntry(session: RecentSession, byId: Map<string, RecentSession>, restorations?: ReadonlyMap<string, string>): RecentSession {
  let restored = restorations?.get(session.id);
  if (!continues(session)) return restored ? { ...session, [restoredAt]: restored } : session;
  let title = session.title, name = session.name, next = session.resumedFrom;
  let activity = session.lastActivityAt ? session : undefined, oldest = session;
  const seen = new Set([session.id]);
  while (next !== undefined && !seen.has(next) && seen.size <= CONVERSATION_DEPTH) {
    seen.add(next);
    const origin = byId.get(next);
    if (!origin) break;
    name ??= origin.name;
    if (origin.lastActivityAt) activity ??= origin;
    const restoredOrigin = restorations?.get(origin.id);
    if (restoredOrigin && (!restored || restoredOrigin > restored)) restored = restoredOrigin;
    oldest = origin;
    if (origin.title) title = origin.title;
    next = origin.resumedFrom;
  }
  const source = activity ?? oldest;
  return { ...session, ...(title ? { title } : {}), ...(name ? { name } : {}), lastActivityAt: sessionRecency(source), lineage: [...seen].slice(1),
    [activitySession]: source.id, ...(restored ? { [restoredAt]: restored } : {}) };
}

/**
 * Une ligne par conversation. Une reprise qui a reçu son premier message, ou dont le moteur tourne encore, continue la session
 * qu'elle a reprise : celle-ci s'efface, et la reprise prend le titre du premier message de la conversation. Une reprise
 * abandonnée avant tout message (rien à reprendre sur disque) ne masque rien : la session d'origine reste à reprendre.
 * `origins` : sessions d'un autre dossier. Elles relient une reprise à sa conversation, sans avoir de ligne ici.
 */
export function conversations(sessions: RecentSession[], restorations?: ReadonlyMap<string, string>, origins: RecentSession[] = []): RecentSession[] {
  const byId = new Map([...sessions, ...origins].map(session => [session.id, session]));
  const elsewhere = new Map(origins.map(session => [session.id, session])), continued = new Set<string>();
  for (const session of sessions) {
    let row: RecentSession | undefined = session;
    while (row?.resumedFrom && continues(row) && !continued.has(row.resumedFrom)) {
      continued.add(row.resumedFrom);
      row = elsewhere.get(row.resumedFrom);
    }
  }
  return sessions.filter(session => !continued.has(session.id)).map(session => conversationEntry(session, byId, restorations));
}

/** Ce que garde la conversation à rouvrir : tout ce qu'a reçu la session demandée, seulement ce qui la précède, ou rien. */
export interface ResumePoint { id: string; kept: "all" | "before" | "nothing" }
/**
 * Où reprendre la conversation de `id`, d'après ce qui est enregistré. D'abord la suite la plus récente : la personne a pu continuer
 * elle-même, et repartir de `id` perdrait ce qui s'est dit. Puis `id`, puis de la même façon les sessions d'où il vient : une
 * reprise coupée avant son premier tour n'a rien gardé. `open` : un moteur la sert encore, elle ne s'ouvre pas deux fois.
 */
export async function resumePoint(folder: string, id: string, state: { saved(directory: string): boolean; open(id: string): boolean }, environment: NodeJS.ProcessEnv = process.env): Promise<ResumePoint | undefined> {
  const { root, sessions, origins } = await folderSessions(folder, environment), byId = new Map([...sessions, ...origins].map(row => [row.id, row]));
  const rows = conversations(sessions, undefined, origins).sort(newestFirst), saved = (item: string) => state.saved(join(root, item)), seen = new Set<string>();
  const here = !saved(id) && state.open(id);
  for (let at: string | undefined = id; at !== undefined && !seen.has(at); at = byId.get(at)?.resumedFrom) {
    seen.add(at);
    const later = rows.flatMap(row => { const depth = row.lineage?.indexOf(at!) ?? -1; return depth < 0 ? [] : [row.id, ...row.lineage!.slice(0, depth)]; });
    // Une origine introuvable n'est pas une conversation vide : le lanceur dira ce qui manque.
    const found = [...later, at].find(item => saved(item) || !byId.has(item));
    if (found) return here ? { id, kept: "before" } : { id: found, kept: at === id ? "all" : "before" };
  }
  return here ? { id, kept: "nothing" } : undefined;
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

export function sessionName(directory: string, id: string): string | undefined {
  if (!SESSION_ID.test(id)) return;
  const path = join(directory, "noms-sessions", id);
  try { if (existsSync(path)) return readFileSync(path, "utf8"); } catch { /* Le titre automatique reste disponible. */ }
}

type StoredCollection = Exclude<SessionCollection, "sessions">;
type CollectionRecord = { collection: StoredCollection; folder: string } | { collection: "sessions"; folder: string; restoredAt: string };

/** Archive and Trash are launcher labels. Do not touch the journals: branches may share their resume history. */
function sessionCollections(directory: string): Map<string, CollectionRecord> {
  let entries: unknown;
  try { entries = JSON.parse(readFileSync(join(directory, COLLECTIONS_FILE), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map(); throw error; }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("Invalid session collections.");
  const collections = new Map<string, CollectionRecord>();
  for (const [id, entry] of Object.entries(entries)) {
    if (!SESSION_ID.test(id) || !entry || typeof entry.folder !== "string" || !isAbsolute(entry.folder)) throw new Error("Invalid session collections.");
    const { folder, collection, restoredAt } = entry;
    if (collection === "archived" || collection === "trashed") collections.set(id, { folder, collection });
    else if (collection === "sessions" && typeof restoredAt === "string" && Number.isFinite(Date.parse(restoredAt))) collections.set(id, { folder, collection, restoredAt });
    else throw new Error("Invalid session collections.");
  }
  return collections;
}

export function sessionCollection(directory: string, id: string): StoredCollection | undefined {
  const collection = sessionCollections(directory).get(id)?.collection;
  return collection === "sessions" ? undefined : collection;
}

export async function manageSessions(directory: string, action: SessionAction, ids: string[], environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!["archive", "restore", "delete"].includes(action) || !ids.length || ids.length > MAX_SESSION_SELECTION
    || ids.some(id => typeof id !== "string" || !SESSION_ID.test(id))) throw new Error("Invalid session selection.");
  const picked = await Promise.all([...new Set(ids)].map(id => knownSession(directory, id, environment)));
  const collections = sessionCollections(directory);
  if (action === "restore") {
    const recent = new Set(readFolders(directory).map(({ path }) => path)), restoredAt = new Date().toISOString();
    for (const { id, folder } of picked) {
      const collection = collections.get(id)?.collection;
      if (collection !== "archived" && collection !== "trashed") continue;
      if (!recent.has(folder)) { rememberFolder(directory, folder); recent.add(folder); }
      // A restored thread returns to the top of the normal list even if its journal is old.
      collections.set(id, { folder, collection: "sessions", restoredAt });
    }
  } else {
    for (const { id, folder } of picked) collections.set(id, { folder, collection: action === "archive" ? "archived" : "trashed" });
  }
  saveCollections(directory, collections);
}

function saveCollections(directory: string, collections: Map<string, CollectionRecord>): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, COLLECTIONS_FILE), temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(collections)), { mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
  } finally { rmSync(temporary, { force: true }); }
}

/** Dates des rangements, des noms et des dossiers : elles changent avec un geste fait depuis une autre fenêtre. */
export function homeStamp(directory: string): string {
  return [COLLECTIONS_FILE, "noms-sessions", FOLDERS_FILE].map(name => statSync(join(directory, name), { throwIfNoEntry: false })?.mtimeMs ?? 0).join(" ");
}

export async function readHome(directory: string, environment: NodeJS.ProcessEnv = process.env, currentId?: string, /** Sessions ouvertes, toujours listées. */ open?: ReadonlySet<string>): Promise<Home> {
  const folders: RecentFolder[] = [], sessions: RecentSession[] = [], archived: RecentSession[] = [], trashed: RecentSession[] = [];
  const roots = new Map<string, RecentSession[]>(), collections = sessionCollections(directory);
  const recentAt = (row: RecentSession): string => {
    const restored = row[restoredAt], at = sessionRecency(row);
    return restored && restored > at ? restored : at;
  };
  const compareRecent = (a: RecentSession, b: RecentSession) => recentAt(b).localeCompare(recentAt(a)) || newestFirst(a, b);
  const named = (row: RecentSession): RecentSession => {
    const name = sessionName(directory, row.id);
    return name ? { ...row, name } : row;
  };
  const recent = new Map<string, string | undefined>(readFolders(directory).map(({ path, openedAt }) => [path, openedAt]));
  const restorations = new Map<string, string>();
  for (const [id, record] of collections) if (record.collection === "sessions") {
    restorations.set(id, record.restoredAt);
    if (!recent.has(record.folder)) recent.set(record.folder, undefined);
  }
  const collect = (row: RecentSession, collection: StoredCollection) => (collection === "archived" ? archived : trashed).push(row);
  // Résoudre les imports avant de grouper les conversations : une reprise peut déjà masquer le journal importé.
  const owners = importedOwners(environment), projects = new Map<string, Awaited<ReturnType<typeof folderSessions>>>();
  for (const path of recent.keys()) {
    try { if (!statSync(path).isDirectory()) continue; } catch { continue; }
    projects.set(path, await folderSessions(path, environment, roots));
  }
  for (const [root, rows] of roots) for (const row of rows) {
    if (projects.get(row.folder)?.root === root) owners.register(row);
  }
  // Les archives et la corbeille survivent aux dossiers récents. Ne lire que les journaux classés et leurs ancêtres.
  const filed: { row: RecentSession; collection: StoredCollection; byId: Map<string, RecentSession> }[] = [];
  for (const [id, { folder, collection }] of collections) {
    if (collection === "sessions" || recent.has(folder)) continue;
    const row = await folderSession(folder, id, environment);
    if (!row) continue;
    owners.register(row);
    const byId = new Map([[id, named(row)]]);
    const root = sessionLogRoot(folder, environment);
    let child = row, next = continues(row) ? row.resumedFrom : undefined;
    while (next && !byId.has(next) && byId.size <= CONVERSATION_DEPTH) {
      const parent = originOf(child, await readSession(root, next).catch(() => undefined));
      if (!parent) break;
      owners.register(parent);
      byId.set(next, named(parent));
      child = parent;
      next = parent.resumedFrom;
    }
    filed.push({ row, collection, byId });
  }
  for (const [path, { sessions: rows, origins }] of projects) {
    const openedAt = recent.get(path);
    // Une copie de départ peut encore titrer une branche locale, mais n'a plus sa propre ligne.
    const namedRows: RecentSession[] = [], namedOrigins = origins.map(named);
    for (const row of rows) (owners.owns(row) ? namedRows : namedOrigins).push(named(row));
    const listed = conversations(namedRows, restorations, namedOrigins).filter(row => {
      const collection = collections.get(row.id)?.collection;
      return (collection === undefined || collection === "sessions") && (openedAt !== undefined || row[restoredAt] !== undefined);
    });
    if (collections.size) {
      const byId = new Map([...namedRows, ...namedOrigins].map(row => [row.id, row]));
      // Keep an explicitly restored ancestor reachable if all its continuations are still filed.
      const visible = new Set(listed.map(row => row.id));
      const candidates = namedRows.filter(row => restorations.has(row.id) && !visible.has(row.id));
      const continued = new Set<string>();
      for (const row of [...listed.filter(row => row[restoredAt]), ...candidates]) {
        let next = continues(row) ? row.resumedFrom : undefined;
        for (let depth = 0; next && depth < CONVERSATION_DEPTH; depth++) {
          continued.add(next);
          next = byId.get(next)?.resumedFrom;
        }
      }
      for (const row of candidates) if (!continued.has(row.id)) listed.push(conversationEntry(row, byId, restorations));
      for (const row of namedRows) {
        const stored = collections.get(row.id);
        if (stored && stored.collection !== "sessions") collect(conversationEntry(row, byId), stored.collection);
      }
    }
    listed.sort(compareRecent);
    if (openedAt !== undefined) folders.push({ path, openedAt, sessions: listed.length, ...(listed[0] ? { lastAt: recentAt(listed[0]) } : {}),
      active: listed.filter(item => item.status === "active").length });
    sessions.push(...listed);
  }
  for (const { row, collection, byId } of filed) {
    if (owners.owns(row)) collect(conversationEntry(byId.get(row.id)!, byId), collection);
  }
  sessions.sort(compareRecent);
  archived.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  trashed.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  // La session de la page peut être plus ancienne que les trente dernières.
  const currentCollection = currentId ? collections.get(currentId)?.collection : undefined;
  const currentRows = currentCollection === "archived" ? archived : currentCollection === "trashed" ? trashed : sessions;
  const currentName = currentId && (currentRows.find(row => row.id === currentId)?.name ?? sessionName(directory, currentId));
  // Keep imported and restored threads searchable even when their last message predates the recency window.
  const visible = sessions.filter((row, index) => index < MAX_SESSIONS || row[restoredAt] !== undefined || row[imported] !== undefined || open?.has(row.id));
  return { folders, sessions: visible, ...(archived.length ? { archived } : {}), ...(trashed.length ? { trashed } : {}),
    ...(currentCollection && currentCollection !== "sessions" ? { currentCollection } : {}), ...(currentName ? { currentName } : {}) };
}

/** Présence d'un point de reprise ou d'un premier message accepté, pas seulement d'un journal.
 * Comme le moteur, tenir compte de la génération précédente si le dernier pointeur manque.
 * Les recherches automatiques passent `unreadable` pour ne pas sauter un reçu illisible et reprendre
 * silencieusement un tour plus ancien. Le moteur indiquera alors l'erreur. */
export function resumable(directory: string, unreadable = false): boolean {
  if (existsSync(join(directory, "resume", "current.json")) || existsSync(join(directory, "resume", "previous.json"))) return true;
  try { return latestReceipt(directory) !== undefined; }
  catch { return unreadable; }
}

/** `moved` : la session a été déplacée sur un serveur, et `command` l'y rouvre. */
export interface PastJournal { session: RecentSession; resumable: boolean; events: unknown[]; truncated: boolean; moved?: { host: string; at: string; command: string } }

/** Au-delà, seuls les derniers événements d'un journal sont relus : la page reste rapide sur une longue session. */
export const JOURNAL_BYTES = 8 * 1024 * 1024;

/**
 * Événements d'une session passée, retrouvée parmi les dossiers connus : l'identifiant ne sert de chemin qu'une fois sa forme vérifiée.
 * Le journal ne garde que des extraits bornés et masqués ; rien d'autre n'en sort.
 */
export async function readJournal(directory: string, sessionId: unknown, environment: NodeJS.ProcessEnv = process.env): Promise<PastJournal> {
  const session = await knownSession(directory, sessionId, environment);
  return readJournalIn(sessionLogRoot(session.folder, environment), session.id);
}

/** Journal lu dans son dossier de journaux : celui d'un bot n'est dans aucun projet connu. */
export async function readJournalIn(root: string, id: string): Promise<PastJournal> {
  const session = await readSession(root, id), path = join(root, id, "events.jsonl");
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
  const moved = readMoved(join(root, id));
  return { session, events, resumable: !moved && resumable(join(root, id)), truncated: start > 0, ...(moved ? { moved: { host: moved.host, at: moved.at, command: resumeThere(moved, id) } } : {}) };
}
