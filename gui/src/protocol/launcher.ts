// Accueil et lancement de sessions : demandes au lanceur local (gui/server), authentifiées par le secret de cette page.
// Changer de session recharge la page sur un nouveau lien : chaque page n'est autorisée à joindre que son propre moteur.

import { parseWorkflows } from "./workflows.ts";
import type { Workflows } from "./workflows.ts";

/** `resumedFrom` : la session reprise par celle-ci, dont elle continue la conversation. */
export interface RecentSession { id: string; folder: string; startedAt: string; status: string; model: string; title?: string; resumedFrom?: string }
export interface RecentFolder { path: string; openedAt: string; sessions: number; lastAt?: string; active: number }
/** `defaults` : modèle et effort d'une nouvelle session lancée sans choix, tels que le lanceur les calcule. */
export interface Home { folders: RecentFolder[]; sessions: RecentSession[]; current?: string; currentSession?: string; live: string[]; defaults?: { model: string; effort: string } }

const text = (value: unknown): value is string => typeof value === "string";
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const fields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const sessionId = (value: unknown): value is string => text(value) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

/** Valide la réponse du lanceur ; une entrée mal formée est écartée, pas devinée. */
export function parseHome(value: unknown): Home | undefined {
  if (!fields(value) || !Array.isArray(value.folders) || !Array.isArray(value.sessions)) return;
  return {
    folders: value.folders.filter((item): item is RecentFolder => fields(item) && text(item.path) && text(item.openedAt) && count(item.sessions) && count(item.active)
      && (item.lastAt === undefined || text(item.lastAt))).map(({ path, openedAt, sessions, lastAt, active }) => ({ path, openedAt, sessions, active, ...(lastAt ? { lastAt } : {}) })),
    sessions: value.sessions.filter((item): item is RecentSession => fields(item) && text(item.id) && text(item.folder) && text(item.startedAt) && text(item.status) && text(item.model)
      && (item.title === undefined || text(item.title))).map(({ id, folder, startedAt, status, model, title, resumedFrom }) => ({ id, folder, startedAt, status, model,
        ...(title ? { title } : {}), ...(sessionId(resumedFrom) ? { resumedFrom } : {}) })),
    ...(text(value.current) ? { current: value.current } : {}),
    ...(text(value.currentSession) ? { currentSession: value.currentSession } : {}),
    live: Array.isArray(value.live) ? value.live.filter(text) : [],
    ...(fields(value.defaults) && text(value.defaults.model) && text(value.defaults.effort) ? { defaults: { model: value.defaults.model, effort: value.defaults.effort } } : {}),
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
  /**
   * Lance (ou rouvre) une session, puis ouvre sa page. Rejette avec la raison du lanceur.
   * `model` et `effort` ne valent que pour une nouvelle session : absents, le moteur prend ses réglages par défaut.
   */
  open(folder: string, options?: { resume?: string; message?: string; model?: string; effort?: string }): Promise<void>;
  /** Fenêtre de choix de dossier du système, ouverte par le lanceur. `undefined` : fenêtre annulée. `signal` abandonne la demande et ferme la fenêtre. */
  pickFolder(signal?: AbortSignal): Promise<string | undefined>;
}

export function createLauncher(secret: string, navigate = (link: string) => location.assign(link)): Launcher {
  const post = async (path: string, body: object, signal?: AbortSignal) => {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ launcher: secret, ...body }), cache: "no-store", ...(signal ? { signal } : {}) });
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
    async pickFolder(signal) {
      const reply = await post("api/pick-folder", {}, signal);
      if (fields(reply) && reply.cancelled === true) return undefined;
      if (!fields(reply) || !text(reply.folder)) throw new Error("Réponse du lanceur illisible.");
      return reply.folder;
    },
    async open(folder, options = {}) {
      const reply = await post("api/start", { folder, ...(options.resume ? { resume: options.resume } : {}),
        ...(options.model ? { model: options.model } : {}), ...(options.effort ? { effort: options.effort } : {}) });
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
