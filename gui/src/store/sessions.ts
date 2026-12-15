// Arbre de la barre latérale : une seule liste de sessions, chacune avec les sous-agents qu’elle a lancés.
import type { Home, RecentSession } from "../protocol/launcher.ts";
import type { AgentInfo, AppState } from "./state.ts";

/** Au-delà, les sessions plus anciennes restent sur l'accueil. */
export const SIDEBAR_SESSIONS = 15;

export interface SessionEntry {
  id: string;
  /** `current` : la session de cette page ; `live` : servie par un autre moteur du lanceur ; `past` : relue depuis son journal. */
  kind: "current" | "live" | "past";
  title: string;
  session?: RecentSession;
}

/** La session de cette page d'abord, puis les autres, les plus récentes en premier, sans doublon. */
export function sessionEntries(state: AppState, home: Home | undefined, limit = SIDEBAR_SESSIONS): SessionEntry[] {
  const currentId = home?.currentSession ?? state.session?.id;
  const out: SessionEntry[] = [];
  if (currentId) out.push({ id: currentId, kind: "current", title: state.title || "Nouvelle session" });
  for (const session of home?.sessions ?? []) {
    if (out.length >= limit + (currentId ? 1 : 0)) break;
    if (session.id === currentId || out.some(entry => entry.id === session.id)) continue;
    out.push({ id: session.id, kind: home!.live.includes(session.id) ? "live" : "past", title: session.title ?? "Session sans message", session });
  }
  return out;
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
