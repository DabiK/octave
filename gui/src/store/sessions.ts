// Arbre de la barre latérale : les sessions rangées par dossier, chacune avec les sous-agents qu’elle a lancés.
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
}

/** Dossier de la barre latérale et ses sessions. `current` : le dossier de la session de cette page. */
export interface FolderGroup { path: string; name: string; current: boolean; entries: SessionEntry[] }

/** Texte comparé sans majuscules ni accents ; apostrophes typographiques et ligatures comptent comme leur forme tapée au clavier. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US")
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
 * La session de cette page d'abord, puis les autres, les plus récentes en premier, sans doublon. Le lanceur ne liste qu'une
 * ligne par conversation ; la session reprise par celle de la page s'efface aussi, la page montrant son fil au-dessus du sien.
 * `query` garde les sessions dont le titre ou le nom du dossier contient chacun de ses mots ; la limite s'applique après.
 */
/**
 * La session de la page continue-t-elle la conversation qu'elle a reprise ? Oui dès son premier message, ou tant que son moteur
 * tourne. Arrêtée avant, elle n'a rien sauvegardé : la session reprise reste à reprendre, et garde sa ligne et son titre.
 */
export function continuesConversation(state: AppState): boolean {
  return Boolean(state.session?.resumedFrom) && (Boolean(state.title) || state.session?.activity !== "closed");
}

export function sessionEntries(state: AppState, home: Home | undefined, limit = SIDEBAR_SESSIONS, query = ""): SessionEntry[] {
  const currentId = home?.currentSession ?? state.session?.id;
  const words = searchWords(query);
  const matches = (entry: SessionEntry) => containsAll(`${entry.title} ${folderName(entry.folder)}`, words);
  const out: SessionEntry[] = [];
  const currentRow = home?.sessions.find(session => session.id === currentId);
  const currentOrigin = continuesConversation(state) ? state.session?.resumedFrom : undefined;
  if (currentId) {
    // `cwd` reste vide tant que le moteur n'a pas annoncé sa session : le dossier du lanceur sert en attendant.
    const folder = trimFolder(state.session?.cwd || home?.current || currentRow?.folder || "");
    const title = home?.currentName || currentRow?.name || (currentOrigin ? conversationTitle(home, currentOrigin) ?? currentRow?.title : undefined) || state.title || "New session";
    const current: SessionEntry = { id: currentId, kind: "current", title, folder };
    if (matches(current)) out.push(current);
  }
  let others = 0;
  for (const session of home?.sessions ?? []) {
    if (others >= limit) break;
    if (session.id === currentId || session.id === currentOrigin || out.some(entry => entry.id === session.id)) continue;
    const entry: SessionEntry = { id: session.id, kind: home!.live.includes(session.id) ? "live" : "past", title: session.name ?? session.title ?? "Session without messages", folder: trimFolder(session.folder), session };
    if (!matches(entry)) continue;
    out.push(entry);
    others++;
  }
  return out;
}

/**
 * Sessions rangées par dossier : le dossier de la page d'abord, puis les autres du plus récemment actif au plus ancien.
 * Un dossier ouvert sans session récente reste listé, pour en lancer une. `limit` vaut par dossier, en plus de la session de la page
 * et de `keep`, la session relue, qui reste visible au-delà. Avec `query`, seuls restent les dossiers qui ont une session trouvée
 * ou dont le nom contient chacun des mots.
 */
export function folderGroups(state: AppState, home: Home | undefined, { query = "", limit = SIDEBAR_SESSIONS, keep }: { query?: string; limit?: number; keep?: string } = {}): FolderGroup[] {
  const words = searchWords(query);
  const groups = new Map<string, FolderGroup & { at: string }>();
  const group = (path: string, at = "") => {
    let found = groups.get(path);
    if (!found) groups.set(path, found = { path, name: folderName(path) || "Unknown folder", current: false, entries: [], at });
    if (at > found.at) found.at = at;
    return found;
  };
  for (const folder of home?.folders ?? []) group(trimFolder(folder.path), [folder.openedAt, folder.lastAt ?? ""].sort().at(-1));
  for (const session of home?.sessions ?? []) group(trimFolder(session.folder), session.startedAt);
  for (const entry of sessionEntries(state, home, Infinity, query)) {
    const target = group(entry.folder);
    if (entry.kind === "current") target.current = true;
    if (entry.kind === "current" || entry.id === keep || target.entries.filter(item => item.kind !== "current").length < limit) target.entries.push(entry);
  }
  // Le dossier de la page vient en tête même quand la recherche écarte sa session.
  const currentFolder = trimFolder(state.session?.cwd || home?.current || "");
  if (currentFolder && groups.has(currentFolder)) groups.get(currentFolder)!.current = true;
  return [...groups.values()]
    .filter(found => !words.length || found.entries.length > 0 || containsAll(found.name, words))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.at.localeCompare(a.at) || a.path.localeCompare(b.path))
    .map(({ at: _at, ...found }) => found);
}

/** Dossier déplié : le choix de l'utilisateur d'abord ; sinon pendant une recherche, ou s'il contient la session de la page ou la session relue. */
export function folderOpen(group: FolderGroup, { folds, searching, pastOpen }: { folds: Record<string, boolean>; searching: boolean; pastOpen?: string }): boolean {
  return folds[group.path] ?? (searching || group.current || (pastOpen !== undefined && group.entries.some(entry => entry.id === pastOpen)));
}

/** Agents lancés par la session, dans l'ordre de création, chacun avec sa profondeur pour l'indentation : la session elle-même est la ligne au-dessus. */
export function agentRows(state: AppState): AgentInfo[] {
  return state.agentOrder.filter(id => id !== "main").map(id => state.agents[id]).filter((agent): agent is AgentInfo => Boolean(agent));
}

/**
 * Flèche et surbrillance d'une ligne de session. `agents` : nombre de sous-agents connus (inconnu tant qu'une session passée n'est pas relue) ;
 * `selected` : l'agent lu dans cette session, `main` pour son propre fil, absent si elle n'est pas affichée.
 */
export function sessionRow(entry: SessionEntry, { agents, selected, folded }: { agents?: number; selected?: string; folded: boolean }): { foldable: boolean; on: boolean } {
  // Une flèche seulement s'il y a des agents à montrer, ou à découvrir dans le journal d'une session passée.
  const foldable = entry.kind === "live" ? false : agents === undefined ? entry.kind === "past" : agents > 0;
  // Repliée, la session porte la surbrillance de l'agent choisi, devenu invisible.
  const on = selected === "main" || (Boolean(selected) && (folded || !foldable));
  return { foldable, on };
}
