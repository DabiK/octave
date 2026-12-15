// Arbre de la barre latérale : une seule liste de sessions, chacune avec son principal et ses sous-agents.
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

/** Principal puis sous-agents, dans l'ordre de création, chacun avec sa profondeur pour l'indentation. */
export function agentRows(state: AppState): AgentInfo[] {
  return state.agentOrder.map(id => state.agents[id]).filter((agent): agent is AgentInfo => Boolean(agent));
}
