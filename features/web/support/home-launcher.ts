// Lanceur simulé de l'accueil et des sessions : dossiers retenus et journaux réels sur disque (gui/server/home.ts),
// lignes de session aux dates choisies par le scénario, et moteurs simulés servis sous leur identifiant.
// Il répond à une demande de lancement par un moteur simulé réglé sur cette demande ; la fenêtre de choix de dossier rend le dossier prévu.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { After } from "@cucumber/cucumber";
import { ExecutionStore } from "../../../src/execution-store.ts";
import { manageSessions, readHome, readJournal, rememberFolder, saveSessionName } from "../../../gui/server/home.ts";
import type { RecentFolder, RecentSession } from "../../../gui/server/home.ts";
import { conversationWorkflows } from "../../../gui/server/launch.ts";
import type { Supervisor } from "../../../gui/server/static.ts";
import { SessionLog } from "../../../src/session-log.ts";
import { FakeControl, connectionsOf } from "./fake-control.ts";
import { FakeEngine } from "./fake-engine.ts";
import type { FakeServers } from "./fake-servers.ts";
import type { OctaveWorld } from "./world.ts";

const MODEL = "openai/gpt-essai";
/** Nom réservé, dans les tableaux des scénarios, au dossier de la session de la page. */
export const PAGE_FOLDER = "dossier de la page";

/** Émetteur d'événements Pi vers un journal réel, comme le moteur pour chacun de ses agents. */
export function agentEmitter(log: SessionLog, agentId = "main"): (event: unknown) => void {
  let listener: (value: unknown) => void = () => {};
  log.onAgent({ subscribe(next: (value: unknown) => void) { listener = next; return () => {}; } } as never, agentId);
  return event => listener(event);
}

/**
 * Tour terminé d'un moteur simulé, comme la session réelle l'écrit : message, travail éventuel, réponse, puis `turn_settled`.
 * La session est ensuite au repos.
 */
export function settledTurn(engine: FakeEngine, message: string, work?: () => void): void {
  engine.userMessage(message);
  work?.();
  engine.assistantMessage(`Réponse à ${message}`);
  engine.trace({ type: "turn_settled", agentId: "main", durationMs: 0, resultStatus: null, reusable: true } as never);
}

/** Ce qu'un scénario écrit dans le journal d'une session passée. */
export interface PastWork {
  message?: string;
  answer?: string;
  /** Moteur arrêté pendant une cellule de la session et pendant ce worker : le journal s'arrête là, sans fin de session. */
  stoppedDuring?: { worker: string };
  /** Session reprise par celle-ci, comme `--resume` : son journal s'ouvre sur le bilan de la reprise. */
  resumed?: Resumed;
  /** Cellule terminée du principal, entre le message et la réponse. */
  cell?: string;
  /** Widget montré sous la cellule, comme `ui.show` : le journal n'en garde que le titre et les tailles, jamais le HTML. */
  widget?: { id: string; title: string; html: string; data?: unknown };
}

/** Bilan d'une reprise, tel que la session l'écrit à son ouverture. */
export interface Resumed { from: string; turns: number; messages: number; restored: number; widgets?: number }

/** Trace `session_resumed` d'une reprise, comme la session réelle l'émet. */
export function resumedTrace(resumed: Resumed) {
  return { type: "session_resumed", from: resumed.from, lineageId: resumed.from, messages: resumed.messages, turns: resumed.turns,
    restored: resumed.restored, failed: [], python: "python", ms: 1, lastUser: "", lastAssistant: "",
    ...(typeof resumed.widgets === "number" ? { widgets: resumed.widgets } : {}) } as never;
}

/** Ligne de session choisie par le scénario : dossier, date et titre ; `live` quand un autre moteur la sert. */
export interface ListedSession { title?: string; folder: string; startedAt: string; live?: boolean; running?: boolean; status?: string }

/** Demande de lancement reçue de la page, telle que le lanceur la lit. */
export interface StartRequest { folder: string; resume?: string; continuation?: string; model?: string; effort?: string }

export class HomeLauncher implements Supervisor {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "octave-bdd-lanceur-")));
  readonly settings = join(this.root, "reglages");
  readonly environment = { HARNESS_SESSION_LOG_DIR: join(this.root, "journaux") };
  /** Service des bots, quand le scénario branche le vrai (support/real-bots.ts). */
  bots?: Supervisor["bots"];
  /** Serveurs où déplacer une session, quand le scénario en a (support/fake-servers.ts). */
  servers?: Supervisor["servers"];
  machines?: FakeServers;
  private readonly world: OctaveWorld;
  /** Journaux hors des dossiers retenus : seule leur ligne choisie les fait connaître du lanceur. */
  private readonly loose = join(this.root, "journaux-isoles");
  private readonly folders: RecentFolder[] = [];
  private readonly rows: { session: RecentSession; live: boolean; running?: boolean; log?: SessionLog }[] = [];
  private readonly served = new Map<string, { engine: FakeEngine; session: RecentSession }>();
  private readonly open: SessionLog[] = [];
  private readonly tracked = new Set<string>();
  /** La sauvegarde est simulée, le journal et le protocole sont réels. */
  saved?: string;
  refuseContinuation = false;
  denyResumedModel = false;
  /** Sessions passées écrites par le scénario, par premier message. */
  private readonly byMessage = new Map<string, string>();
  /** Journaux retenus par le scénario : leur lecture ou leur renommage attend `release`, et la page reste « en lecture ». */
  private readonly held = new Map<string, { answered: Promise<void>; answer(): void }>();
  /** Modèle et effort annoncés pour une nouvelle session lancée sans choix. */
  defaults?: { model: string; effort: string };
  /** Dossier que rendra la fenêtre de choix de dossier du système ; sans lui, la fenêtre est annulée. */
  picked?: string;
  /** Vrai tant que le lanceur n'a pas fini de lire les dossiers : l'accueil attend. */
  silent = false;
  /** Vrai tant que la lecture des dossiers échoue. */
  failing = false;

  constructor(world: OctaveWorld) { this.world = world; }

  /** Chemin d'un dossier de projet ; le dossier de la page est celui de son moteur. */
  path(name: string): string {
    if (name === PAGE_FOLDER) return this.world.engine.log.identity.cwd;
    const path = join(this.root, "projets", name);
    mkdirSync(path, { recursive: true });
    return path;
  }

  /** Dossier ouvert maintenant par le lanceur, retenu comme le vrai dans `dossiers.json`. */
  remember(name: string): string {
    const path = this.path(name);
    rememberFolder(this.settings, path);
    return path;
  }

  /** Dossier listé avec sa date d'ouverture, sans journal. */
  folder(name: string, openedAt: string): void {
    this.folders.push({ path: this.path(name), openedAt, sessions: 0, active: 0 });
  }

  /** Journal réel d'une session dans un dossier retenu : l'accueil et la barre latérale la trouvent par ce journal. */
  pastSession(folder: string, work: PastWork): string {
    const log = new SessionLog({ cwd: this.remember(folder), mode: "chat", model: MODEL, environment: this.environment,
      ...(work.resumed ? { resumedFrom: work.resumed.from } : {}) });
    this.write(log, work);
    if (work.message && !work.resumed) this.byMessage.set(work.message, log.identity.sessionId);
    return log.identity.sessionId;
  }

  /** Un message accepté, avant même la première sauvegarde du moteur. */
  async accept(message: string): Promise<void> {
    const sessionId = this.pastId(message);
    const store = await ExecutionStore.open(join(this.environment.HARNESS_SESSION_LOG_DIR, sessionId));
    try {
      store.admit(crypto.randomUUID(), message, { schemaVersion: 1, sessionId, providerSessionId: crypto.randomUUID(), model: MODEL,
        effort: "medium", subagents: "enabled", maxDepth: 2 }, 1);
    } finally { await store.close(); }
  }

  /** Identifiant de la session passée ouverte par le message `message`. */
  pastId(message: string): string {
    const id = this.byMessage.get(message);
    if (!id) throw new Error(`Aucune session passée ouverte par « ${message} » dans ce scénario.`);
    return id;
  }

  /** Ligne choisie par le scénario ; avec `work`, un journal réel que la page relit quand on ouvre la session. */
  list(row: ListedSession, work?: PastWork): string {
    const log = work ? new SessionLog({ root: this.loose, cwd: this.path(row.folder), mode: "chat", model: MODEL, environment: {} }) : undefined;
    if (log && work) this.write(log, work);
    const session: RecentSession = { id: log?.identity.sessionId ?? crypto.randomUUID(), folder: this.path(row.folder), startedAt: row.startedAt,
      status: row.status ?? "finished", model: MODEL, ...(row.title ? { title: row.title } : {}) };
    this.rows.push({ session, live: row.live ?? false, ...(row.running ? { running: true } : {}), ...(log ? { log } : {}) });
    return session.id;
  }

  /** Session servie par un autre moteur simulé de ce lanceur, sous l'identifiant `id`. Il démarre avec la page. */
  serve(id: string, engine: FakeEngine, row: Omit<ListedSession, "startedAt" | "live">): void {
    if (this.world.gui) throw new Error("Un moteur du lanceur se prépare avant l'ouverture de l'interface.");
    this.world.engines.set(id, engine);
    this.served.set(id, { engine, session: { id: engine.log.identity.sessionId, folder: this.path(row.folder), startedAt: engine.log.identity.startedAt,
      status: "active", model: MODEL, ...(row.title ? { title: row.title } : {}) } });
    const previous = this.world.beforeOpen;
    this.world.beforeOpen = async page => {
      await previous?.(page);
      await engine.start(this.world.gui!.origins);
    };
  }

  /** Identifiant du moteur qui sert la session titrée `title`. */
  servedId(title: string): string {
    for (const [id, item] of this.served) if (item.session.title === title) return id;
    throw new Error(`Aucun moteur du lanceur ne sert la session « ${title} ».`);
  }

  /** Identifiant de la session titrée `title`, ouverte ou passée. */
  sessionNamed(title: string): string | undefined {
    return [...this.served.values()].find(item => item.session.title === title)?.session.id ?? this.byMessage.get(title);
  }

  /** Expose a live journal to the real home reader instead of using a fixed launcher row. */
  track(engine: FakeEngine): void {
    const { identity, directory } = engine.log;
    rememberFolder(this.settings, identity.cwd, new Date(identity.startedAt));
    const target = join(this.environment.HARNESS_SESSION_LOG_DIR, identity.sessionId);
    mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const file of ["session.json", "events.jsonl", "presence.json"]) symlinkSync(join(directory, file), join(target, file));
    this.tracked.add(identity.sessionId);
  }

  /** Session tenue par un terminal, titrée `title` : le scénario change son état sans passer par la page. */
  elsewhere(title: string): { live: boolean; running?: boolean } {
    const row = this.rows.find(item => item.session.title === title);
    if (!row) throw new Error(`Aucune session « ${title} » dans ce scénario.`);
    return row;
  }

  changes(): string { return JSON.stringify([this.world.engine.stopped, ...this.rows.map(({ session, live, running }) => [session.id, live, running])]); }

  private waiting?: FakeEngine;
  async anchor(): Promise<string> {
    if (!this.waiting) {
      this.waiting = new FakeEngine({ cwd: this.root });
      this.world.engines.set("attente", this.waiting);
      const access = await this.waiting.start(this.world.gui!.origins);
      access.waiting = true;
    }
    return "attente";
  }

  async closeSession(id: string): Promise<void> {
    const row = this.rows.find(item => item.session.id === id && item.live);
    if (!row) throw new Error("This session is already closed.");
    if (row.running) throw new Error("This session is running a turn. Open it and stop the turn first.");
    row.live = false;
  }

  async home(engine: string): Promise<unknown> {
    if (this.silent) await new Promise(() => {});
    if (this.failing) throw new Error("lecture impossible");
    const current = engine === "principal" ? this.world.engine.log.identity.sessionId : this.served.get(engine)?.session.id;
    const real = await readHome(this.settings, this.environment, current);
    const served = [...this.served.values()].map(item => item.session);
    const simulated = [...served.filter(session => !this.tracked.has(session.id)), ...this.rows.map(row => row.session)];
    const recency = (session: RecentSession) => session.lastActivityAt ?? session.startedAt;
    const sessions = simulated.length ? [...real.sessions, ...simulated].sort((a, b) => recency(b).localeCompare(recency(a))) : real.sessions;
    const folders = [...real.folders, ...this.folders.filter(folder => !real.folders.some(item => item.path === folder.path))];
    if (engine === "principal" && this.world.withoutProject) return { ...real, folders, sessions, choosing: true, live: [], ...(this.defaults ? { defaults: this.defaults } : {}) };
    const folder = engine === "principal" ? this.world.engine.log.identity.cwd : this.served.get(engine)?.session.folder;
    return { ...real, folders, sessions, ...(folder ? { current: folder } : {}), ...(current ? { currentSession: current } : {}),
      live: [...(this.world.engine.stopped ? [] : [this.world.engine.log.identity.sessionId]), ...served.map(session => session.id), ...this.rows.filter(row => row.live).map(row => row.session.id)],
      running: this.rows.filter(row => row.running).map(row => row.session.id), changes: this.changes(),
      ...(this.defaults ? { defaults: this.defaults } : {}) };
  }

  /** Le journal de la session `sessionId` ne répond plus avant `release`. */
  hold(sessionId: string): void {
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    this.held.set(sessionId, { answered, answer });
  }

  /** Le journal retenu répond, aux lectures en attente comme aux suivantes. */
  release(sessionId: string): void {
    this.held.get(sessionId)?.answer();
    this.held.delete(sessionId);
  }

  async rename(id: string, name: string): Promise<void> {
    await this.held.get(id)?.answered;
    saveSessionName(this.settings, id, name);
  }

  async manageSessions(action: "archive" | "restore" | "delete", ids: string[]): Promise<void> {
    await manageSessions(this.settings, action, ids, this.environment);
  }

  async journal(sessionId: string): Promise<unknown> {
    await this.held.get(sessionId)?.answered;
    const row = this.rows.find(item => item.session.id === sessionId);
    if (sessionId === this.saved) return { ...await readJournal(this.settings, sessionId, this.environment), resumable: true, continuation: "1" };
    if (!row?.log) return readJournal(this.settings, sessionId, this.environment);
    const events = readFileSync(row.log.path, "utf8").split("\n").filter(line => line.trim()).map(line => JSON.parse(line) as unknown);
    return { session: row.session, events, truncated: false };
  }

  projectFolder(engine: string): string {
    const active = this.world.engines.get(engine);
    if (!active) throw new Error("Session unavailable.");
    return active.log.identity.cwd;
  }

  /** Le vrai lecteur lit le dossier réel de la session servie ; sa lignée est celle du lanceur, lue dans les journaux. */
  async workflows(engine: string): Promise<unknown> {
    const active = this.world.engines.get(engine);
    if (!active) throw new Error("Session unavailable.");
    const identity = active.log.identity;
    const sessionsRoot = this.environment.HARNESS_SESSION_LOG_DIR;
    const directory = join(sessionsRoot, identity.sessionId);
    if (!existsSync(join(directory, "session.json"))) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(join(directory, "session.json"), readFileSync(join(active.log.directory, "session.json")), { mode: 0o600 });
    }
    return conversationWorkflows(identity.cwd, identity.sessionId, sessionsRoot);
  }

  /** La fenêtre de choix reste ouverte jusqu'à ce que la page y renonce. */
  picking = false;
  /** La fenêtre de choix ne s'ouvre pas, comme sur un serveur sans écran. */
  pickerMissing = false;
  async pickFolder(_engine: string, signal: AbortSignal): Promise<string | undefined> {
    if (this.pickerMissing) throw new Error("The folder picker requires a graphical display. Enter the path.");
    if (this.picking) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    return this.picked;
  }

  /**
   * Une session servie par un moteur de ce lanceur s'ouvre dans sa page. Une nouvelle session démarre un moteur simulé,
   * réglé comme le ferait le vrai lanceur : le modèle et l'effort choisis, sinon ceux annoncés. Une session suivie par `track` se reprend ainsi.
   */
  beforeStart?: () => Promise<void>;
  async start(request: StartRequest): Promise<string> {
    await this.beforeStart?.();
    if (request.resume) {
      const id = this.world.engineForSession(request.resume);
      if (id && request.continuation && request.continuation !== "review") throw new Error("This thread changed. Check the latest session before sending.");
      if (id) return id;
    }
    if (request.resume && request.resume === this.saved && this.refuseContinuation) throw new Error("This thread changed. Check the latest session before sending.");
    if (request.resume !== undefined && request.resume !== this.saved && !this.tracked.has(request.resume)) throw new Error(`Aucun moteur à lancer dans ${basename(request.folder)} pour ce scénario.`);
    const engine = new FakeEngine({ cwd: request.folder, ...(request.resume ? { resumedFrom: request.resume } : {}) });
    if (request.resume) engine.trace(resumedTrace({ from: request.resume, turns: 1, messages: 2, restored: 0 }));
    const control = new FakeControl(this.world, request.model ?? this.defaults?.model ?? MODEL, { ...connectionsOf(this.world) ?? { openai: "oauth", "opencode-go": "key" } });
    if (request.resume && this.denyResumedModel) control.denied.add("openai");
    control.effort = request.effort ?? this.defaults?.effort ?? control.effort;
    engine.hub.bindControl(control);
    const id = `m${this.served.size + 1}`;
    this.world.engines.set(id, engine);
    this.served.set(id, { engine, session: { id: engine.log.identity.sessionId, folder: request.folder, startedAt: engine.log.identity.startedAt,
      status: "active", model: control.model } });
    await engine.start(this.world.gui!.origins);
    return id;
  }

  private write(log: SessionLog, work: PastWork): void {
    if (work.resumed) log.onTrace(resumedTrace(work.resumed));
    const emit = agentEmitter(log);
    if (work.message) emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: work.message }] } });
    if (work.cell) {
      emit({ type: "tool_execution_start", toolCallId: "outil-1", toolName: "python_repl", args: { code: work.cell } });
      log.onTrace({ type: "cell_start", agentId: "main", toolCallId: "outil-1", cellId: "cellule-1", code: work.cell } as never);
      log.onTrace({ type: "cell_end", agentId: "main", toolCallId: "outil-1", cellId: "cellule-1", result: { status: "ok", stdout: "" } } as never);
      emit({ type: "tool_execution_end", toolCallId: "outil-1", toolName: "python_repl", isError: false });
    }
    if (work.widget) {
      const widget = work.widget;
      log.onTrace({ type: "widget_shown", agentId: "main", widgetId: widget.id, cellId: work.cell ? "cellule-1" : null,
        title: widget.title, htmlChars: widget.html.length, dataChars: JSON.stringify(widget.data ?? null).length } as never);
    }
    if (work.answer) emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: work.answer }], stopReason: "stop" } });
    if (work.stoppedDuring) {
      emit({ type: "tool_execution_start", toolCallId: "outil-1", toolName: "python_repl", args: { code: "analyser()" } });
      log.onTrace({ type: "cell_start", agentId: "main", toolCallId: "outil-1", cellId: "cellule-1", code: "analyser()" } as never);
      log.onTrace({ type: "child_admitted", agentId: "child:1", parentAgentId: "main", depth: 1, name: work.stoppedDuring.worker, kind: "spawn",
        model: MODEL, objective: "Tester le parseur" } as never);
      // Pas de fin de session : le moteur s'est arrêté là. Le journal se ferme seulement à la fin du scénario.
      this.open.push(log);
      return;
    }
    log.finish("finished");
  }

  async close(): Promise<void> {
    for (const id of [...this.held.keys()]) this.release(id);
    for (const log of this.open) try { log.finish("cancelled"); } catch { /* Journal déjà fermé. */ }
    await this.waiting?.close();
    for (const { engine } of this.served.values()) await engine.close().catch(() => {});
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Lanceur simulé du scénario, branché avant l'ouverture : la page s'ouvre alors avec son secret de lanceur. */
export function homeLauncher(world: OctaveWorld): HomeLauncher {
  if (world.supervisor instanceof HomeLauncher) return world.supervisor;
  if (world.supervisor) throw new Error("Un autre lanceur simulé est déjà branché sur ce scénario.");
  const launcher = new HomeLauncher(world);
  world.supervisor = launcher;
  return launcher;
}

After(async function (this: OctaveWorld) {
  if (this.supervisor instanceof HomeLauncher) await this.supervisor.close();
});
