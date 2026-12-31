// Accueil et lancement de sessions : demandes au lanceur local (gui/server), authentifiées par le secret de cette page.
// Chaque moteur reçoit un nouveau droit d'accès, même quand la barre des sessions reste montée.

import type { PreparedAttachment } from "../../attachments.ts";
import { parseSlash } from "../lib/commands.ts";
import { SESSION_ID } from "../../session-id.ts";
import type { SessionAction, SessionCollection } from "../../session-id.ts";
import { createBotsClient } from "./bots.ts";
import type { BotsClient } from "./bots.ts";
import { createServersClient } from "./servers.ts";
import type { ServersClient } from "./servers.ts";
import { parseWorkflows } from "./workflows.ts";
import type { Workflows } from "./workflows.ts";

/** `resumedFrom` : la session reprise par celle-ci, dont elle continue la conversation. */
export interface RecentSession { id: string; folder: string; startedAt: string; status: string; model: string; title?: string; name?: string; resumedFrom?: string; /** Sessions dont celle-ci continue la conversation. */ lineage?: string[]; lastActivityAt?: string }
export interface RecentFolder { path: string; openedAt: string; sessions: number; lastAt?: string; active: number }
/** `defaults` : modèle et effort d'une nouvelle session lancée sans choix, tels que le lanceur les calcule. */
export interface Home { folders: RecentFolder[]; sessions: RecentSession[]; archived?: RecentSession[]; trashed?: RecentSession[]; currentCollection?: Exclude<SessionCollection, "sessions">; currentName?: string; /** Page ouverte sans projet : il reste à choisir un dossier. */ choosing?: true; current?: string; currentSession?: string; live: string[]; /** Sessions ouvertes dont un tour est en cours. */ running?: string[]; /** Marque de cette lecture, à comparer à `Launcher.changes`. */ changes?: string; defaults?: { model: string; effort: string } }

const text = (value: unknown): value is string => typeof value === "string";
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const fields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const sessionId = (value: unknown): value is string => text(value) && SESSION_ID.test(value);

/** Valide la réponse du lanceur ; une entrée mal formée est écartée, pas devinée. */
export function parseHome(value: unknown): Home | undefined {
  if (!fields(value) || !Array.isArray(value.folders) || !Array.isArray(value.sessions)) return;
  const sessions = (items: unknown[]): RecentSession[] => items.filter((item): item is RecentSession => fields(item) && text(item.id) && text(item.folder)
    && text(item.startedAt) && text(item.status) && text(item.model) && (item.title === undefined || text(item.title)))
    .map(({ id, folder, startedAt, status, model, title, name, resumedFrom, lineage, lastActivityAt }) => ({ id, folder, startedAt, status, model,
      ...(text(lastActivityAt) && lastActivityAt ? { lastActivityAt } : {}),
      ...(title ? { title } : {}), ...(text(name) && name ? { name } : {}), ...(sessionId(resumedFrom) ? { resumedFrom } : {}), ...(Array.isArray(lineage) ? { lineage: lineage.filter(sessionId) } : {}) }));
  return {
    folders: value.folders.filter((item): item is RecentFolder => fields(item) && text(item.path) && text(item.openedAt) && count(item.sessions) && count(item.active)
      && (item.lastAt === undefined || text(item.lastAt))).map(({ path, openedAt, sessions, lastAt, active }) => ({ path, openedAt, sessions, active, ...(lastAt ? { lastAt } : {}) })),
    sessions: sessions(value.sessions),
    ...(Array.isArray(value.archived) ? { archived: sessions(value.archived) } : {}),
    ...(Array.isArray(value.trashed) ? { trashed: sessions(value.trashed) } : {}),
    ...(value.currentCollection === "archived" || value.currentCollection === "trashed" ? { currentCollection: value.currentCollection } : {}),
    ...(value.choosing === true ? { choosing: true as const } : {}),
    ...(text(value.current) ? { current: value.current } : {}),
    ...(text(value.currentName) ? { currentName: value.currentName } : {}),
    ...(text(value.currentSession) ? { currentSession: value.currentSession } : {}),
    live: Array.isArray(value.live) ? value.live.filter(text) : [],
    ...(Array.isArray(value.running) ? { running: value.running.filter(text) } : {}),
    ...(text(value.changes) ? { changes: value.changes } : {}),
    ...(fields(value.defaults) && text(value.defaults.model) && text(value.defaults.effort) ? { defaults: { model: value.defaults.model, effort: value.defaults.effort } } : {}),
  };
}

/** Message saisi sur l'accueil, à envoyer une fois la nouvelle page connectée à son moteur. */
export const PENDING = "octave:premier-message";
export interface DraftAttachment extends PreparedAttachment { size: number; type: string }
export type FirstMessage = string | { text: string; attachments: DraftAttachment[] };
const inMemory = new Map<string, { engine: string; message: FirstMessage }>();

/** Le nom du moteur peut resservir après un redémarrage du lanceur. Vérifier aussi le journal quand le lien le nommait.
 * Le message attend le direct, puis quitte le stockage avant l'envoi pour qu'un rechargement ne le double pas. */
export function takePending(engine: string, session: string): FirstMessage | undefined {
  const pending = inMemory.get(session);
  if (pending?.engine === engine) {
    inMemory.delete(session);
    return pending.message;
  }
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
    if (!fields(saved) || !text(saved.text) || saved.engine !== engine || (saved.session && saved.session !== session)) return;
    sessionStorage.removeItem(PENDING);
    return saved.text;
  } catch { return; }
}

/** Journal d'une session passée, relu sans moteur. */
export interface Journal { continuation?: string; session: RecentSession; resumable?: boolean; events: unknown[]; truncated: boolean; /** Déplacée sur un serveur : `command` l'y rouvre. */ moved?: { host: string; at: string; command: string } }

export type FileContent = { text: string; version: string } | { image: string };
export interface Change { path: string; status: string; staged: boolean }
export interface Project {
  list(path: string): Promise<{ entries: { name: string; directory: boolean }[] }>;
  read(path: string): Promise<FileContent>;
  save(path: string, text: string, version: string): Promise<{ version: string }>;
  changes(): Promise<{ git: boolean; changes: Change[] }>;
  diff(path: string, staged: boolean): Promise<{ patch: string }>;
}

/** Refus du serveur local : sa phrase, et son statut HTTP. */
export class Refusal extends Error {
  readonly status: number;
  constructor(reason: string, status: number) { super(reason); this.status = status; }
}

export interface Launcher {
  /** Une vue par machine. Changer de vue ne déplace et n'ouvre aucune session. */
  host?: string;
  at?(host: string): Launcher;
  past?(session: string): Promise<void>;
  attach?(restore?: boolean): Promise<void>;
  project: Project;
  /** Bots persistants, tenus par le même service. */
  bots: BotsClient;
  /** Serveurs de la personne, et déplacement d'une session vers l'un d'eux. */
  servers: ServersClient;
  /** Démarre le bot au besoin, puis remplace la page courante par sa conversation. */
  openBot(bot: string): Promise<void>;
  home(): Promise<Home>;
  rename(sessionId: string, name: string): Promise<void>;
  manageSessions(action: SessionAction, ids: string[]): Promise<void>;
  /** Sauvegarde et ferme une session ouverte. Refusé pendant un tour. */
  close(sessionId: string): Promise<void>;
  /** Marque des sessions : différente dès que l'une s'ouvre, se ferme, travaille ou est rangée, d'où que vienne le geste. */
  changes(): Promise<string>;
  workflows(): Promise<Workflows>;
  journal(sessionId: string): Promise<Journal>;
  viewed?(sessionId: string, signal: AbortSignal): void;
  retain?(signal: AbortSignal): Promise<string> | undefined;
  /**
   * Lance (ou rouvre) une session, puis ouvre sa page. Rejette avec la raison du lanceur.
   * `model` et `effort` ne valent que pour une nouvelle session : absents, le moteur prend ses réglages par défaut.
   * `onOpened` : juste avant de présenter le fil, avec son identifiant (vide sur un ancien lien sans journal).
   */
  open(folder: string | { live: string }, options?: { continuation?: "review" | { generation: string; text: string }; resume?: string; here?: boolean; restoreView?: boolean; onOpened?(sessionId: string): void; message?: string; attachments?: DraftAttachment[]; model?: string; effort?: string }): Promise<void>;
  /** Fenêtre de choix de dossier du système, ouverte par le lanceur. `undefined` : fenêtre annulée. `signal` abandonne la demande et ferme la fenêtre. */
  pickFolder(signal?: AbortSignal): Promise<string | undefined>;
}

export interface LaunchAccess { host: string; secret: string; url?: string; token?: string; waiting?: true; worker?: string }
export type OpenSession = (link: string, replace: boolean, engine: string, signal: AbortSignal, remember: () => void, bot?: string, access?: LaunchAccess, first?: { from: string; text: string }) => void | Promise<void>;

export function createLauncher(secret: string, navigate: OpenSession, begin = () => new AbortController().signal, active = "", session?: string, retain?: Launcher["retain"]): Launcher {
  const local = async (path: string, body: object, signal?: AbortSignal) => {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ launcher: secret, ...body }), cache: "no-store", ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Refusal((await response.text().catch(() => "")) || "Launcher unavailable.", response.status);
    return response.json() as Promise<unknown>;
  };
  const servers = createServersClient(local);
  const views = new Map<string, Launcher>();
  const at = (host: string): Launcher => {
    const known = views.get(host);
    if (known) return known;
    const scoped = view(host);
    views.set(host, scoped);
    return scoped;
  };
  const view = (host: string): Launcher => {
    const context = host && host === active ? session : undefined;
    const post = (path: string, body: object, signal?: AbortSignal) => host
      ? local("/api/remote", { host, path, body, session: context }, signal) : local(path, body, signal);
    // Les adresses de navigation sont toujours formées ici, jamais par l'hôte distant.
    const remote = (reply: unknown, waiting = false) => {
      if (!fields(reply) || !text(reply.url) || !/^\/remote\/[a-f0-9]{32}$/.test(reply.url) || !text(reply.token) || !/^[a-f0-9]{64}$/.test(reply.token)
        || !text(reply.engine) || !(waiting ? reply.session === "" : sessionId(reply.session))) throw new Error("Invalid remote launcher response.");
      return { engine: `${host}:${reply.engine}`, link: `${location.origin}/sessions/${reply.session}`,
        access: { host, secret, url: `ws://${location.host}${reply.url}`, token: reply.token, ...(waiting ? { waiting: true as const } : {}) } };
    };
    const attach = async (past?: string, restore = false) => {
      const signal = begin();
      const reply = host ? await local("/api/remote", { host, path: "/api/attach", body: {} }, signal) : await local("/api/anchor", {}, signal);
      if (signal.aborted) return;
      const target = host ? remote(reply, true) : fields(reply) && text(reply.engine) && text(reply.link) && reply.link.startsWith(`${location.origin}/`)
        ? { engine: reply.engine, link: reply.link, access: { host, secret, waiting: true as const, worker: new URL(reply.link).pathname.split("/")[2] } } : undefined;
      if (!target || past && !sessionId(past)) throw new Error("Invalid launcher response.");
      const address = new URL(restore ? location.href : past ? `/sessions/${past}` : "/settings/providers", location.origin);
      address.hash = new URL(target.link).hash;
      await navigate(address.href, restore, target.engine, signal, () => {}, undefined, target.access);
    };
    const sessionLink = (link: unknown): link is string => text(link) && (link.startsWith(`${location.origin}/sessions/`) || link.startsWith(`${location.origin}/?moteur=`));
    const bots = createBotsClient(post);
    const project = <T>(op: string, params = {}) => post("/api/project", { op, ...params }) as Promise<T>;
    return {
      bots, host, at, servers, retain, attach: restore => attach(undefined, restore), past: attach,
      async openBot(bot) {
        const signal = begin();
        if (host) {
          const target = remote(await post("/api/bots", { action: "open", bot }, signal));
          if (!signal.aborted) await navigate(target.link, true, target.engine, signal, () => {}, bot, target.access);
          return;
        }
        const reply = await bots.call({ action: "open", bot }, signal).catch(cause => { if (!signal.aborted) throw cause; });
        if (signal.aborted || !reply) return;
        if (!sessionLink(reply.link)) throw new Error("Invalid launcher response.");
        await navigate(reply.link, true, reply.engine, signal, () => {}, bot);
      },
      project: {
        list: path => project("list", { path }),
        read: path => project("read", { path }),
        save: (path, text, version) => project("save", { path, text, version }),
        changes: () => project("changes"),
        diff: (path, staged) => project("diff", { path, staged }),
      },
      async workflows() { return parseWorkflows(await post("/api/workflows", {})); },
      async home() {
        const home = parseHome(await post("/api/home", {}));
        if (!home) throw new Error("Invalid launcher response.");
        return home;
      },
      async rename(sessionId, name) { await post("/api/rename", { session: sessionId, name }); },
      async manageSessions(operation, sessions) { await post("/api/manage-sessions", { operation, sessions }); },
      async close(session) { await post("/api/close", { session }); },
      async changes() {
        const reply = await post("/api/changes", {});
        if (!fields(reply) || !text(reply.changes)) throw new Error("Invalid launcher response.");
        return reply.changes;
      },
      viewed(sessionId, signal) {
        if (!host) void post("/api/view", { session: sessionId }, signal).catch(() => { /* Lanceur ancien ou déjà fermé. */ });
      },
      async journal(sessionId) {
        const reply = await post("/api/journal", { session: sessionId });
        const session = fields(reply) ? parseHome({ folders: [], sessions: [reply.session] })?.sessions[0] : undefined;
        if (!fields(reply) || !session || session.id !== sessionId || !Array.isArray(reply.events)) throw new Error("Invalid launcher response.");
        const { moved } = reply;
        return { session, ...(text(reply.continuation) ? { continuation: reply.continuation } : {}),
          ...(typeof reply.resumable === "boolean" ? { resumable: reply.resumable } : {}), events: reply.events, truncated: reply.truncated === true,
          ...(fields(moved) && text(moved.host) && text(moved.at) && text(moved.command) ? { moved: { host: moved.host, at: moved.at, command: moved.command } } : {}) };
      },
      async pickFolder(signal) {
        const reply = await post("/api/pick-folder", {}, signal);
        if (fields(reply) && reply.cancelled === true) return undefined;
        if (!fields(reply) || !text(reply.folder)) throw new Error("Invalid launcher response.");
        return reply.folder;
      },
      async open(folder, options = {}) {
        const signal = begin();
        const current = options.restoreView ? location.href : undefined;
        const first = options.continuation !== "review" ? options.continuation : undefined;
        if (first && (host || !options.resume || !first.text.trim() || parseSlash(first.text))) throw new Error("Resume this session before sending.");
        if (options.continuation && !host) {
          await retain?.(signal);
          if (signal.aborted) return;
        }
        const reply = await post("/api/start", typeof folder === "object" ? folder : { folder, ...(options.resume ? { resume: options.resume } : {}), ...(options.continuation ? { continuation: first?.generation ?? "review" } : {}), ...(options.here ? { here: true } : {}),
          ...(options.model ? { model: options.model } : {}), ...(options.effort ? { effort: options.effort } : {}) }, signal)
          .catch(cause => { if (!signal.aborted) throw cause; });
        if (signal.aborted) return;
        const opened = host ? remote(reply) : undefined;
        const link = opened?.link ?? (fields(reply) ? reply.link : undefined);
        if (!sessionLink(link)) throw new Error("Invalid launcher response.");
        const target = new URL(link);
        const engine = opened?.engine ?? (fields(reply) && text(reply.engine) ? reply.engine : target.searchParams.get("moteur"));
        if (!engine) throw new Error("Invalid launcher response.");
        const remember = () => {
          const session = target.pathname.split("/")[2];
          const { message = "", attachments } = options;
          // Un ancien moteur n'indique pas le journal : laisser l'accueil refuser une navigation qui perdrait la saisie.
          if (!session && attachments?.length) throw new Error("Open this session first, then attach files.");
          if (!session && parseSlash(message)?.name === "btw") throw new Error("Open this session first, then use /btw.");
          options.onOpened?.(session ?? "");
          // Ni les fichiers ni les apartés ne transitent par le lanceur ou le stockage du navigateur.
          if (session && attachments?.length) {
            inMemory.set(session, { engine, message: { text: message.trim(), attachments } });
            return;
          }
          if (!message.trim()) return;
          if (session && parseSlash(message)?.name === "btw") {
            inMemory.set(session, { engine, message });
            return;
          }
          try { sessionStorage.setItem(PENDING, JSON.stringify({ engine, session, text: message })); }
          catch {
            if (!session) throw new Error("Open this session first, then send your message.");
            inMemory.set(session, { engine, message });
          }
        };
        // Précédent ou Suivant : conserver la vue et remplacer l'entrée sans effacer le reste de l'historique.
        if (current) {
          if (location.href !== current) return;
          if (target.pathname === `/sessions/${typeof folder === "string" ? options.resume : folder.live}`) {
            target.pathname = location.pathname;
            target.search = location.search;
          }
        }
        // Le texte ne passe ni par le service ni par la file de messages de l'accueil.
        await navigate(target.href, !!current, engine, signal, remember, undefined, opened?.access,
          first && options.resume ? { from: options.resume, text: first.text } : undefined);
      },
    };
  };
  return at(active);
}
