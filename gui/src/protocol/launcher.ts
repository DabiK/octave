// Accueil et lancement de sessions : demandes au lanceur local (gui/server), authentifiées par le secret de cette page.
// Changer de session recharge la page sur un nouveau lien : chaque page n'est autorisée à joindre que son propre moteur.

import { parseWorkflows } from "./workflows.ts";
import type { Workflows } from "./workflows.ts";

export interface RecentSession { id: string; folder: string; startedAt: string; status: string; model: string; title?: string }
export interface RecentFolder { path: string; openedAt: string; sessions: number; lastAt?: string; active: number }
export interface Home { folders: RecentFolder[]; sessions: RecentSession[]; current?: string; currentSession?: string; live: string[] }

const text = (value: unknown): value is string => typeof value === "string";
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const fields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Valide la réponse du lanceur ; une entrée mal formée est écartée, pas devinée. */
export function parseHome(value: unknown): Home | undefined {
  if (!fields(value) || !Array.isArray(value.folders) || !Array.isArray(value.sessions)) return;
  return {
    folders: value.folders.filter((item): item is RecentFolder => fields(item) && text(item.path) && text(item.openedAt) && count(item.sessions) && count(item.active)
      && (item.lastAt === undefined || text(item.lastAt))).map(({ path, openedAt, sessions, lastAt, active }) => ({ path, openedAt, sessions, active, ...(lastAt ? { lastAt } : {}) })),
    sessions: value.sessions.filter((item): item is RecentSession => fields(item) && text(item.id) && text(item.folder) && text(item.startedAt) && text(item.status) && text(item.model)
      && (item.title === undefined || text(item.title))).map(({ id, folder, startedAt, status, model, title }) => ({ id, folder, startedAt, status, model, ...(title ? { title } : {}) })),
    ...(text(value.current) ? { current: value.current } : {}),
    ...(text(value.currentSession) ? { currentSession: value.currentSession } : {}),
    live: Array.isArray(value.live) ? value.live.filter(text) : [],
  };
}

/** Message saisi sur l'accueil, à envoyer une fois la nouvelle page connectée à son moteur. */
export const PENDING = "octave:premier-message";

/** Journal d'une session passée, relu sans moteur. */
export interface Journal { session: RecentSession; events: unknown[]; truncated: boolean }

export interface Launcher {
  home(): Promise<Home>;
  workflows(): Promise<Workflows>;
  journal(sessionId: string): Promise<Journal>;
  /** Lance (ou rouvre) une session, puis ouvre sa page. Rejette avec la raison du lanceur. */
  open(folder: string, options?: { resume?: string; message?: string }): Promise<void>;
}

export function createLauncher(secret: string, navigate = (link: string) => location.assign(link)): Launcher {
  const post = async (path: string, body: object) => {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ launcher: secret, ...body }), cache: "no-store" });
    if (!response.ok) throw new Error((await response.text().catch(() => "")) || "Lanceur indisponible.");
    return response.json() as Promise<unknown>;
  };
  return {
    async workflows() { return parseWorkflows(await post("api/workflows", {})); },
    async home() {
      const home = parseHome(await post("api/home", {}));
      if (!home) throw new Error("Réponse du lanceur illisible.");
      return home;
    },
    async journal(sessionId) {
      const reply = await post("api/journal", { session: sessionId });
      const session = fields(reply) ? parseHome({ folders: [], sessions: [reply.session] })?.sessions[0] : undefined;
      if (!fields(reply) || !session || !Array.isArray(reply.events)) throw new Error("Réponse du lanceur illisible.");
      return { session, events: reply.events, truncated: reply.truncated === true };
    },
    async open(folder, options = {}) {
      const reply = await post("api/start", { folder, ...(options.resume ? { resume: options.resume } : {}) });
      const link = fields(reply) && text(reply.link) ? reply.link : undefined;
      if (!link || !link.startsWith(`${location.origin}/?moteur=`)) throw new Error("Réponse du lanceur illisible.");
      const engine = new URL(link).searchParams.get("moteur");
      if (options.message?.trim() && engine) {
        try { sessionStorage.setItem(PENDING, JSON.stringify({ engine, text: options.message })); } catch { /* Sans stockage, le message reste à renvoyer. */ }
      }
      navigate(link);
    },
  };
}
