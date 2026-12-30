// Serveurs de la personne et déplacements de sessions, pour la page. Le service les tient : un déplacement continue si la page se recharge.
// Aucun mot de passe ni clé ne passe ici. ssh lit lui-même les siens, et ce qui demande une réponse s'ouvre dans un vrai terminal.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { rememberFolder } from "./home.ts";
import { RemoteFleet } from "./remote.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { globSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Uncertain, moveSession } from "../../bin/move.ts";
import type { MoveResult, MoveSteps, ReturnChoice } from "../../bin/move.ts";
import type { Maintenance } from "../server-contract.ts";
import { checkServer } from "../../src/move/check.ts";
import { readMoved, resumeThere } from "../../src/move/mark.ts";
import { checkHost, moveRestriction, requireMoveSupport } from "../../src/move/ssh.ts";
import { sessionLogRoot } from "../../src/session-log.ts";
import { shellQuote } from "../../bin/update.ts";
import { savedId } from "../../src/move/export.ts";
import { moveFrom } from "../../src/move/mobility.ts";
import { newFolder } from "../../src/move/incoming.ts";
import type { MoveView, SavedServer, ServerCheck, ServerReply, ServerRequest, ServerState, SetupStep } from "../server-contract.ts";
import { SESSION_ID } from "../session-id.ts";

const SERVERS_FILE = "serveurs.json", MAX_SERVERS = 12, CHECK_MS = 90_000, UNREAD_MS = 5 * 60_000;
/** Forges : on y pousse du code, on n'y ouvre pas de session. */
const FORGE = /(^|\.)(github|gitlab|bitbucket|codeberg)\.(com|org)$/i;

/** Raccourcis de ~/.ssh/config, `Include` compris. Seuls les noms sont lus : ni adresse, ni clé. */
export function sshAliases(home = homedir()): string[] {
  const names = new Set<string>(), read = (path: string, depth: number) => {
    let text: string;
    try { text = readFileSync(path, "utf8"); } catch { return; }
    for (const line of text.split("\n")) {
      const [, key, value] = /^\s*(host|include)(?:\s*=\s*|\s+)(.+?)\s*$/i.exec(line) ?? [];
      if (!key || !value) continue;
      const items = value.split(/\s+/).map(item => item.replace(/^"(.*)"$/, "$1"));
      if (key.toLowerCase() === "include") {
        if (depth < 4) for (const item of items) for (const file of globSync(item.startsWith("~/") ? join(home, item.slice(2)) : isAbsolute(item) ? item : join(home, ".ssh", item)).sort()) read(file, depth + 1);
      } else for (const item of items) if (/^[A-Za-z0-9_][\w.-]*$/.test(item) && !FORGE.test(item)) names.add(item);
    }
  };
  read(join(home, ".ssh/config"), 0);
  return [...names];
}

export interface TerminalScript { /** Ce que la personne lit avant que la commande parte. */ shown: string; run: string }
/** Ouvre le terminal de la personne sur un script. Un fichier `.command` : macOS le lance sans demander de droit d'automatisation. */
function openTerminal(directory: string): ((script: TerminalScript) => Promise<void>) | undefined {
  if (process.platform !== "darwin") return undefined;
  return async ({ shown, run }) => {
    const path = join(directory, `terminal-${randomUUID()}.command`);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(path, `#!/bin/sh\nrm -f -- "$0"\ncd "$HOME"\nprintf '%s\\n\\n' ${shellQuote(shown)}\n${run}\n`, { mode: 0o700, flag: "wx" });
    const code = await new Promise<number | null>((done, fail) => { spawn("/usr/bin/open", [path], { stdio: "ignore" }).once("error", fail).once("close", done); });
    if (code !== 0) throw new Error("Could not open a terminal. Copy the command instead.");
  };
}

/** Lance `command` sur `host`, puis y laisse la personne : elle lit le résultat et peut continuer. */
export function stepScript(host: string, step: SetupStep): TerminalScript {
  const command = step.command!;
  if (step.local) return { shown: command, run: command };
  const target = step.on ?? host, there = `PATH="$PATH:$HOME/.local/bin:/usr/local/bin"; export PATH; ${command}; exec "\${SHELL:-/bin/sh}" -l`;
  return { shown: `${target}: ${command}`, run: `ssh -t ${shellQuote(target)} ${shellQuote(`exec sh -c ${shellQuote(there)}`)}` };
}

/** Ce que le service sait d'une session : son dossier, et l'environnement de qui la demande. */
export interface SessionPlace { id: string; folder: string; environment: NodeJS.ProcessEnv }
export interface ServersOptions {
  /** Seul le service de l’app pilote le pont ; les clients historiques envoient sans l’ouvrir. */
  preflight?: boolean;
  settings: string;
  /** Dossier du service, qui peut garder la session ouverte. */ service: string;
  locate(session: string, window?: string): Promise<SessionPlace>;
  environment(window?: string): NodeJS.ProcessEnv;
  /** Modèle d'une nouvelle session : celui dont on vérifie la connexion là-bas. */ model(window?: string): string;
  /** Session ouverte ici. */ open(session: string): boolean;
  terminal?: (script: TerminalScript) => Promise<void>;
  home?: string;
  /** Au-delà, une revue que plus aucune page ne lit se referme : elle tient le verrou de la session. */ unreadMs?: number;
}

interface Job {
  view: MoveView; controller: AbortController; ended: Promise<void>; /** Résultat lu : aucune page qui s'ouvre ne le montrera. */ dismissed?: true;
  /** Pendant la revue. `answer` : les fichiers à ajouter, ou un refus ; `view` dit aussitôt la suite. `read` : une page la montre encore. */
  review?: { answer(include: string[] | undefined, choice?: ReturnChoice): void; read(): void };
}

export class Servers {
  private readonly options: ServersOptions;
  private readonly terminal?: (script: TerminalScript) => Promise<void>;
  private readonly checks = new Map<string, ServerCheck>();
  private readonly inspecting = new Map<string, AbortController>();
  private readonly fleet = new RemoteFleet();
  private job?: Job;

  remote(name: string, path: string, body: Record<string, unknown>, session?: string, window?: string): Promise<unknown> {
    const target = host(name);
    if (this.closing || !this.saved().some(item => item.host === target && !item.root && item.enabled))
      throw new Error("Enable this server in Settings → Servers first.");
    return this.fleet.request(target, this.options.environment(window), path, body, session);
  }

  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.fleet.upgrade(request, socket, head);
  }
  private closing = false;

  constructor(options: ServersOptions) {
    this.options = options;
    this.terminal = options.terminal ?? openTerminal(options.service);
  }

  async request<R extends ServerRequest>(request: R, window?: string): Promise<ServerReply<R["action"]>>;
  async request(request: ServerRequest, window?: string): Promise<unknown> {
    // Pendant l'arrêt, la page lit encore comment finit son déplacement.
    if (this.closing && request.action !== "progress") throw new Error("Octave is shutting down.");
    switch (request.action) {
      case "state": return this.state();
      case "check": return { check: await this.check(host(request.host), window) };
      case "setup": {
        const name = host(request.host), { operation } = request;
        if (request.confirmed !== true) throw new Error("Confirm the operation first.");
        if (typeof operation !== "string" || !this.checks.get(name)?.operations?.includes(operation)) throw new Error("Check the server and choose an available operation.");
        if (this.job && !finished(this.job.view)) throw new Error("Wait for the move to finish before changing the server.");
        return { check: await this.check(name, window, operation) };
      }
      case "autoconnect": {
        const name = host(request.host), saved = this.saved(), item = saved.find(server => server.host === name);
        if (!item || typeof request.enabled !== "boolean") throw new Error("Check this server first.");
        if (request.enabled && (request.confirmed !== true || !item.ready || item.root || !this.checks.get(name)?.ready || this.inspecting.has(name)))
          throw new Error("Check a ready, non-root account and confirm automatic connections first.");
        item.enabled = request.enabled;
        this.save(saved);
        if (!item.enabled) this.fleet.close(name);
        return this.state();
      }
      case "forget": {
        const name = host(request.host);
        if (this.inspecting.has(name)) throw new Error("Wait until the server check finishes.");
        this.checks.delete(name);
        this.save(this.saved().filter(item => item.host !== name));
        this.fleet.close(name);
        return this.state();
      }
      case "move": return { move: await this.move(request, window) };
      case "progress": {
        const job = this.current(request.move);
        job.review?.read();
        return { move: job.view };
      }
      case "confirm": {
        const job = this.current(request.move), include = Array.isArray(request.include) ? request.include.filter(path => typeof path === "string") : [];
        if (!job.review) throw new Error("This move is not waiting for an answer.");
        if (job.view.phase !== "review" || (request.revision ?? request.move) !== job.view.revision)
          throw new Error("The review changed. Read the new plan before continuing.");
        job.review.answer(include, request);
        return { move: job.view };
      }
      case "cancel": {
        const job = this.current(request.move);
        if (job.review) job.review.answer(undefined); else job.controller.abort();
        await job.ended;
        return { move: job.view };
      }
      case "dismiss": {
        const job = this.current(request.move);
        if (!finished(job.view)) throw new Error("This move is still running.");
        // Une autre fenêtre qui le suit encore peut lire sa fin.
        job.dismissed = true;
        return {};
      }
      case "terminal": await this.openTerminal(request, window); return {};
      default: throw new Error("Unknown server request.");
    }
  }

  private state(): ServerState {
    const moveBlocked = moveRestriction();
    return { ...(moveBlocked ? { moveBlocked } : {}), servers: this.saved(), aliases: sshAliases(this.options.home), terminal: this.terminal !== undefined, ...(this.job && !this.job.dismissed ? { move: this.job.view } : {}) };
  }

  private saved(): SavedServer[] {
    try {
      const value = JSON.parse(readFileSync(join(this.options.settings, SERVERS_FILE), "utf8")) as unknown;
      return Array.isArray(value) ? value.filter((item): item is SavedServer => typeof item?.host === "string" && typeof item.ready === "boolean" && typeof item.checkedAt === "string" && (item.enabled === undefined || typeof item.enabled === "boolean")) : [];
    } catch { return []; }
  }

  private save(servers: SavedServer[]): void {
    const { settings } = this.options, target = join(settings, SERVERS_FILE), temporary = `${target}.${process.pid}.tmp`;
    mkdirSync(settings, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, `${JSON.stringify(servers.slice(0, MAX_SERVERS), null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, target);
  }

  private async check(name: string, window?: string, operation?: Maintenance): Promise<ServerCheck> {
    if (this.inspecting.has(name)) throw new Error("A server check or installation is already in progress.");
    const controller = new AbortController();
    this.inspecting.set(name, controller);
    this.checks.delete(name); // Pas de double action après une erreur ou une interruption : nouvelle vérification obligatoire.
    const address = (value: string) => value.slice(value.lastIndexOf("@") + 1);
    const admin = this.saved().find(item => item.root && item.host !== name && address(item.host) === address(name))?.host;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(operation ? 20 * 60_000 : CHECK_MS)]);
    let check: ServerCheck;
    try {
      check = await checkServer(name, this.options.model(window), { environment: this.options.environment(window), unattended: true }, { signal, admin, operation });
    } catch (error) {
      if (signal.aborted) throw new Error(`${name} took too long to answer. Check the server before trying again.`);
      throw error;
    } finally { this.inspecting.delete(name); }
    this.checks.set(name, check);
    // Un nom mal tapé ou un serveur jamais joint n'entre pas dans la liste.
    const known = this.saved(), rest = known.filter(item => item.host !== name);
    const previous = known.find(item => item.host === name);
    const enabled = check.root ? false : previous?.enabled;
    if (check.root) this.fleet.close(name);
    else if (operation === "restart") this.fleet.disconnect(name);
    if (check.steps[0]!.state === "done" || previous) {
      for (const evicted of rest.slice(MAX_SERVERS - 1)) this.fleet.close(evicted.host);
      this.save([{ host: name, ready: check.ready, checkedAt: new Date().toISOString(), ...(enabled === undefined ? {} : { enabled }), ...(check.root ? { root: true as const } : {}) }, ...rest]);
    }
    return check;
  }

  private current(id: string): Job {
    if (!this.job || this.job.view.id !== id) throw new Error("This move is no longer known. Check the server before you move the session again.");
    return this.job;
  }

  private async move(request: Extract<ServerRequest, { action: "move" }>, window?: string): Promise<MoveView> {
    requireMoveSupport();
    const { session: asked, folder } = request;
    if (typeof asked !== "string" || !SESSION_ID.test(asked)) throw new Error("Invalid session.");
    const name = request.host === "" ? "" : host(request.host);
    const source = request.source === undefined || request.source === "" ? "" : host(request.source);
    if (source === name) throw new Error("Choose another environment.");
    const known = this.saved(), enabled = (value: string) => known.some(item => item.host === value && !item.root && item.enabled);
    if (source && (!enabled(source) || name && !enabled(name))) throw new Error("Connect this server in Settings before moving the session.");
    if (name && known.some(item => item.host === name && item.root)) throw new Error("This server is not enabled.");
    if (source && (typeof folder !== "string" || !isAbsolute(folder))) throw new Error("Missing remote session folder.");
    const { options } = this, place = source ? { folder: folder!, environment: options.environment(window) } : await options.locate(asked, window);
    if (this.inspecting.has(source) || this.inspecting.has(name)) throw new Error("Wait for the server check or maintenance to finish.");
    const session = source ? asked : savedId(sessionLogRoot(place.folder, place.environment), asked);
    if (this.closing) throw new Error("Octave is shutting down.");
    if (this.job && !finished(this.job.view)) {
      if (this.job.view.session === session && this.job.view.host === name && (this.job.view.source ?? "") === source) return this.job.view;
      throw new Error(`Another session is being moved to ${this.job.view.host}. Wait until it finishes.`);
    }
    const base = { id: randomUUID(), session, host: name, ...(source ? { source } : {}) }, controller = new AbortController(), wasOpen = !source && options.open(asked);
    const job: Job = { controller, ended: Promise.resolve(), view: { ...base, phase: "working", step: "Reading the project…" } };
    const work = (step: string, bytes: { sent?: number; total?: number } = {}) => { job.view = { ...base, phase: "working", step, ...bytes }; };
    let reviews = 0;
    let remoteSave: string | undefined;
    let step = "", nothing = "Nothing was moved.";
    const notes: string[] = [];
    const steps: MoveSteps = { managed: true, here: true, cwd: place.folder, environment: place.environment, service: options.service, signal: controller.signal,
      ssh: { environment: place.environment, unattended: true },
      say: line => { if (/^(A temporary folder|.* could not clone it)/.test(line)) notes.push(line); else work(step = line); },
      sending: (_label, sent, total) => work(step, { sent, ...(total === undefined ? {} : { total }) }),
      // La page l'a demandé avant d'appeler : fermer la session est le premier geste d'un déplacement.
      close: async () => { work(step = "Saving and closing the session…"); return true; },
      review: (plan, include, choice) => new Promise<boolean>(done => {
        if (source) remoteSave = plan.session;
        let shown = plan, unread: ReturnType<typeof setTimeout>;
        // Les anciennes pages connaissent uniquement l’identifiant initial : il ne valide jamais une deuxième revue.
        let revision: string = "";
        const show = (problem?: string) => {
          if (!problem || !revision) revision = reviews++ === 0 ? base.id : randomUUID();
          job.view = { ...base, phase: "review", revision, plan: shown, ...(problem ? { problem } : {}) }; };
        const end = (accepted: boolean) => { clearTimeout(unread); delete job.review; done(accepted); };
        const read = () => { clearTimeout(unread); unread = setTimeout(() => { nothing = "Nothing was moved: no window answered for five minutes."; end(false); }, options.unreadMs ?? UNREAD_MS); };
        const answer = (chosen: string[] | undefined, response?: ReturnChoice) => {
          if (!chosen) return end(false);
          try {
            const back = shown.returnTo;
            if (back && choice) {
              if (!back.folder) choice.to = newFolder(response?.to);
              else {
                choice.worktree = response?.worktree === true;
                choice.overwriteConflicts = response?.overwriteConflicts === true;
                if (choice.worktree && !back.worktree) return show("No separate worktree is available.");
                if (back.conflicts.length && !choice.worktree && !choice.overwriteConflicts) return show("Confirm how to resolve the conflicts first.");
              }
            }
            if (chosen.length) shown = include(chosen);
          }
          catch (error) { return show(error instanceof Error ? error.message : "Could not add these files."); }
          // Un dossier ajouté peut contenir n'importe quoi : la personne relit ce qui part avant d'accepter.
          const folders = chosen.filter(path => path.endsWith("/"));
          if (folders.length && !source) { shown = { ...shown, notices: [`Now includes ${folders.join(", ")}. Check what goes, then accept.`, ...plan.notices] }; return show(); }
          work(step = "Preparing…");
          end(true);
        };
        if (controller.signal.aborted) return done(false);
        controller.signal.addEventListener("abort", () => job.review?.answer(undefined), { once: true });
        job.review = { answer, read };
        show();
        read();
      }) };
    // Un reste sur le serveur se dit toujours, même après une annulation.
    const reason = (text: string) => [text, ...notes.filter(note => note.startsWith("A temporary folder"))].join(" ");
    const recovery = () => source && remoteSave
      ? { closed: true, reopen: { session: remoteSave, folder: place.folder } }
      : { closed: wasOpen && !options.open(asked) };
    const moving = (async () => {
      if (options.preflight && name && enabled(name)) {
        work("Checking the destination launcher…");
        await this.remote(name, "/api/home", {}, undefined, window);
        controller.signal.throwIfAborted();
      }
      return source ? moveFrom(source, name, session, steps) : moveSession({ host: name, session, with: [] }, steps);
    })();
    job.ended = moving.then((moved: MoveResult | undefined) => {
      if (moved && !moved.host) try { rememberFolder(options.settings, moved.folder, new Date(), moved.resume); }
      catch { notes.push("Could not add this project to recent folders. Keep the path below."); }
      job.view = moved ? { ...base, phase: "done", folder: moved.folder, resume: moved.resume, command: moved.command, notes } : { ...base, phase: "cancelled", reason: reason(nothing), ...recovery() };
    }, (error: unknown) => {
      const unsure = error instanceof Uncertain;
      job.view = controller.signal.aborted && !unsure ? { ...base, phase: "cancelled", reason: reason(nothing), ...recovery() }
        : { ...base, phase: "failed", reason: reason(error instanceof Error ? error.message : "The move failed."), ...recovery(), ...(unsure ? { unsure: true as const } : {}) };
    });
    this.job = job;
    return job.view;
  }

  private async openTerminal(request: Extract<ServerRequest, { action: "terminal" }>, window?: string): Promise<void> {
    if (!this.terminal) throw new Error("Octave cannot open a terminal on this system. Copy the command instead.");
    if ("session" in request) {
      const { folder, environment, id } = await this.options.locate(request.session, window), moved = readMoved(join(sessionLogRoot(folder, environment), id));
      if (!moved) throw new Error("This session was not moved to a server.");
      const command = resumeThere(moved, id);
      return this.terminal({ shown: command, run: command });
    }
    const step = this.checks.get(host(request.host))?.steps.find(item => item.id === request.step);
    if (!step?.command) throw new Error("Check this server again first.");
    await this.terminal(stepScript(request.host, step));
  }

  /** Interrompt un déplacement et attend son nettoyage. Une dernière étape commencée se termine sur le serveur. */
  async close(): Promise<void> {
    this.closing = true;
    this.fleet.close();
    for (const controller of this.inspecting.values()) controller.abort();
    this.job?.controller.abort();
    await this.job?.ended;
  }
}

const finished = (view: MoveView) => view.phase === "done" || view.phase === "failed" || view.phase === "cancelled";
const host = (value: unknown): string => { if (typeof value !== "string" || value.length > 255) throw new Error("Invalid server."); return checkHost(value.trim()); };
