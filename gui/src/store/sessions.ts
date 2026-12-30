// Les sessions de la barre latérale et les agents de la session ouverte.
import type { SessionCollection } from "../../session-id.ts";
import { folderName } from "../lib/format.ts";
import type { Home, RecentSession } from "../protocol/launcher.ts";
import type { AgentInfo, AppState } from "./state.ts";

/** Statut d'une session du lanceur, tel que l'accueil et la barre latérale le disent. */
export const SESSION_STATUS: Record<string, string> = { active: "active", finished: "finished", error: "failed", cancelled: "interrupted",
  stale: "stopped", crashed: "stopped", log_error: "unreadable log" };

/** Sessions montrées par dossier, en plus de celle de la page ; les plus anciennes restent sur l'accueil et se trouvent par la recherche. */
export const SIDEBAR_SESSIONS = 15;

export interface SessionEntry {
  id: string;
  /** `current` : la session de cette page ; `live` : servie par un autre moteur du lanceur ; `past` : relue depuis son journal. */
  kind: "current" | "live" | "past";
  title: string;
  /** Dossier de la session, sans barre finale ; vide s'il n'est pas encore connu. */
  folder: string;
  session?: RecentSession;
  /** Un tour est en cours, dans une autre fenêtre ou un terminal. */
  running?: true;
}

/** Dossier de la barre latérale et ses sessions. `current` : le dossier de la session de cette page. */
export interface FolderGroup { path: string; name: string; current: boolean; entries: SessionEntry[] }

/** Texte comparé sans majuscules ni accents ; apostrophes typographiques et ligatures comptent comme leur forme tapée au clavier. */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US")
  .replace(/[’‘ʼ]/g, "'").replace(/œ/g, "oe").replace(/æ/g, "ae");
const searchWords = (query: string) => fold(query).split(/\s+/).filter(Boolean);
const containsAll = (text: string, words: string[]) => { const folded = fold(text); return words.every(word => folded.includes(word)); };
const trimFolder = (path: string) => path.length > 1 ? path.replace(/[\\/]+$/, "") : path;

/**
 * Titre de la conversation que continue la session de la page, reprise de `from` : le premier message de la plus ancienne
 * session de sa lignée encore listée. Le lanceur a déjà titré ainsi chaque reprise qu'il liste, et effacé les sessions reprises.
 */
function conversationTitle(home: Home | undefined, from: string): string | undefined {
  const byId = new Map((home?.sessions ?? []).map(session => [session.id, session]));
  const seen = new Set<string>();
  let title: string | undefined, next: string | undefined = from;
  while (next !== undefined && !seen.has(next)) {
    seen.add(next);
    const session = byId.get(next);
    if (!session) break;
    if (session.name) return session.name;
    if (session.title) title = session.title;
    next = session.resumedFrom;
  }
  return title;
}

/**
 * La session de la page continue-t-elle la conversation qu'elle a reprise ? Oui dès son premier message, ou tant que son moteur
 * tourne. Arrêtée avant, elle n'a rien sauvegardé : la session reprise reste à reprendre, et garde sa ligne et son titre.
 */
export function continuesConversation(state: AppState): boolean {
  return Boolean(state.session?.resumedFrom) && (Boolean(state.title) || state.session?.activity !== "closed");
}

export function sessionCollection(home: Home | undefined, id: string | undefined): SessionCollection {
  if (id && home?.currentSession === id && home.currentCollection) return home.currentCollection;
  if (id && home?.archived?.some(row => row.id === id)) return "archived";
  if (id && home?.trashed?.some(row => row.id === id)) return "trashed";
  return "sessions";
}

/** Keep the launcher order. The current session replaces its row (or its origin while the launcher catches up). */
export function sessionEntries(state: AppState, home: Home | undefined, limit = SIDEBAR_SESSIONS, query = "", collection: SessionCollection = "sessions"): SessionEntry[] {
  const currentId = home?.currentSession ?? state.session?.id;
  const words = searchWords(query);
  const matches = (entry: SessionEntry) => !words.length || containsAll(`${entry.title} ${folderName(entry.folder)}`, words);
  const out: SessionEntry[] = [];
  const rows = home?.[collection] ?? [];
  const currentRow = rows.find(session => session.id === currentId);
  let current: SessionEntry | undefined;
  const currentOrigin = continuesConversation(state) ? state.session?.resumedFrom : undefined;
  // Sans projet choisi, la session de la page n'est qu'une attente : elle ne se propose pas.
  if (currentId && !home?.choosing && sessionCollection(home, currentId) === collection) {
    // `cwd` reste vide tant que le moteur n'a pas annoncé sa session : le dossier du lanceur sert en attendant.
    const folder = trimFolder(state.session?.cwd || home?.current || currentRow?.folder || "");
    const title = home?.currentName || currentRow?.name || (currentOrigin ? conversationTitle(home, currentOrigin) ?? currentRow?.title : undefined) || state.title || "New session";
    const entry: SessionEntry = { id: currentId, kind: "current", title, folder };
    if (matches(entry)) current = entry;
  }
  const seen = new Set<string>();
  const live = new Set(home?.live), running = new Set(home?.running);
  const origin = collection === "sessions" && sessionCollection(home, currentId) === "sessions" ? currentOrigin : undefined;
  const replaces = currentRow?.id ?? origin;
  for (const session of rows) {
    if (session.id === replaces && current) { out.push(current); current = undefined; }
    if (session.id === currentId || session.id === origin || seen.has(session.id) || seen.size >= limit) continue;
    const entry: SessionEntry = { id: session.id, kind: live.has(session.id) ? "live" : "past", title: session.name ?? session.title ?? "Session without messages", folder: trimFolder(session.folder), session,
      ...(live.has(session.id) && running.has(session.id) ? { running: true } : {}) };
    if (!matches(entry)) continue;
    out.push(entry);
    seen.add(session.id);
  }
  if (current) out.push(current);
  return out;
}

/**
 * Sessions rangées par dossier, du plus récemment actif au plus ancien.
 * Un dossier ouvert sans session récente reste listé, pour en lancer une. `limit` vaut par dossier, en plus de la session de la page
 * et de `keep`, la session relue, qui reste visible au-delà. Avec `query`, seuls restent les dossiers qui ont une session trouvée
 * ou dont le nom contient chacun des mots. Sans regroupement, une liste unique conserve l’ordre global du lanceur.
 * Le tri par titre précède la limite pour ne pas écarter les premiers titres de l’alphabet.
 */
export function folderGroups(state: AppState, home: Home | undefined, { query = "", limit = SIDEBAR_SESSIONS, keep, editing, collection = "sessions", grouped = true, sort = "recent", hidden }: {
  query?: string; limit?: number; keep?: string; editing?: string; collection?: SessionCollection; grouped?: boolean; sort?: "recent" | "title";
  /** Sessions rangées ailleurs : les conversations des bots. */
  hidden?: Record<string, unknown>;
} = {}): FolderGroup[] {
  const words = searchWords(query);
  const visible = (row: { id: string }) => !hidden || !Object.hasOwn(hidden, row.id);
  const entries = sessionEntries(state, home, Infinity, query, collection).filter(visible);
  if (sort === "title") {
    const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
    entries.sort((a, b) => collator.compare(a.title, b.title));
  }
  if (!grouped) return entries.length ? [{ path: "", name: "", current: false, entries }] : [];
  const groups = new Map<string, FolderGroup & { at: string }>();
  const group = (path: string, at = "") => {
    let found = groups.get(path);
    if (!found) groups.set(path, found = { path, name: folderName(path) || "Unknown folder", current: false, entries: [], at });
    if (at > found.at) found.at = at;
    return found;
  };
  if (collection === "sessions") {
    for (const folder of home?.folders ?? []) group(trimFolder(folder.path), folder.lastAt ?? folder.openedAt);
  }
  for (const session of home?.[collection] ?? []) if (visible(session)) group(trimFolder(session.folder), session.lastActivityAt ?? session.startedAt);
  for (const entry of entries) {
    const target = group(entry.folder);
    if (entry.kind === "current") target.current = true;
    if (entry.kind === "current" || entry.id === keep || entry.id === editing || target.entries.length < limit + Number(target.current)) target.entries.push(entry);
  }
  // Le dossier de la page reste déplié par défaut même quand la recherche écarte sa session.
  const currentFolder = home?.choosing ? "" : trimFolder(state.session?.cwd || home?.current || "");
  if (currentFolder && groups.has(currentFolder)) groups.get(currentFolder)!.current = true;
  return [...groups.values()]
    .filter(found => !words.length || found.entries.length > 0 || containsAll(found.name, words))
    .sort((a, b) => b.at.localeCompare(a.at) || a.path.localeCompare(b.path))
    .map(({ at: _at, ...found }) => found);
}

/** Dossier déplié : le choix de l'utilisateur d'abord ; sinon pendant une recherche, ou s'il contient la session de la page ou la session relue. */
export function folderOpen(group: FolderGroup, { folds, searching, pastOpen }: { folds: Record<string, boolean>; searching: boolean; pastOpen?: string }): boolean {
  return folds[group.path] ?? (searching || group.current || (pastOpen !== undefined && group.entries.some(entry => entry.id === pastOpen)));
}

/** Agents lancés par la session, dans l’ordre de création, sans le principal. */
export function agentRows(state: AppState): AgentInfo[] {
  return state.agentOrder.filter(id => id !== "main").map(id => state.agents[id]).filter((agent): agent is AgentInfo => Boolean(agent));
}
