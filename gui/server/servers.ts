// Serveurs de la personne et déplacements de sessions, pour la page. Le service les tient : un déplacement continue si la page se recharge.
// Aucun mot de passe ni clé ne passe ici. ssh lit lui-même les siens, et ce qui demande une réponse s'ouvre dans un vrai terminal.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { globSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Uncertain, moveSession, resumedFrom } from "../../bin/move.ts";
import type { MoveResult, MoveSteps } from "../../bin/move.ts";
import { checkServer } from "../../src/move/check.ts";
import { readMoved, resumeThere } from "../../src/move/mark.ts";
import { checkHost } from "../../src/move/ssh.ts";
import { sessionLogRoot } from "../../src/session-log.ts";
import { shellQuote } from "../../bin/update.ts";
import { resumable } from "./launch.ts";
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
  review?: { answer(include: string[] | undefined): void; read(): void };
}

export class Servers {
  private readonly options: ServersOptions;
  private readonly terminal?: (script: TerminalScript) => Promise<void>;
  private readonly checks = new Map<string, ServerCheck>();
  private job?: Job;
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
      case "forget":
        this.checks.delete(request.host);
        this.save(this.saved().filter(item => item.host !== request.host));
        return this.state();
      case "move": return { move: await this.move(request.session, host(request.host), window) };
      case "progress": {
        const job = this.current(request.move);
        job.review?.read();
        return { move: job.view };
      }
      case "confirm": {
        const job = this.current(request.move), include = Array.isArray(request.include) ? request.include.filter(path => typeof path === "string") : [];
        if (!job.review) throw new Error("This move is not waiting for an answer.");
        job.review.answer(include);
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
    return { servers: this.saved(), aliases: sshAliases(this.options.home), terminal: this.terminal !== undefined, ...(this.job && !this.job.dismissed ? { move: this.job.view } : {}) };
  }

  private saved(): SavedServer[] {
    try {
      const value = JSON.parse(readFileSync(join(this.options.settings, SERVERS_FILE), "utf8")) as unknown;
      return Array.isArray(value) ? value.filter((item): item is SavedServer => typeof item?.host === "string" && typeof item.ready === "boolean" && typeof item.checkedAt === "string") : [];
    } catch { return []; }
  }

  private save(servers: SavedServer[]): void {
    const { settings } = this.options, target = join(settings, SERVERS_FILE), temporary = `${target}.${process.pid}.tmp`;
    mkdirSync(settings, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, `${JSON.stringify(servers.slice(0, MAX_SERVERS), null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, target);
  }

  private async check(name: string, window?: string): Promise<ServerCheck> {
    const address = (value: string) => value.slice(value.lastIndexOf("@") + 1);
    const admin = this.saved().find(item => item.root && item.host !== name && address(item.host) === address(name))?.host;
    const check = await checkServer(name, this.options.model(window), { environment: this.options.environment(window), unattended: true }, { signal: AbortSignal.timeout(CHECK_MS), ...(admin ? { admin } : {}) })
      .catch(error => { throw (error as Error).name === "AbortError" || (error as Error).name === "TimeoutError" ? new Error(`${name} took too long to answer.`) : error; });
    this.checks.set(name, check);
    // Un nom mal tapé ou un serveur jamais joint n'entre pas dans la liste.
    const known = this.saved(), rest = known.filter(item => item.host !== name);
    if (check.steps[0]!.state === "done" || rest.length < known.length) this.save([{ host: name, ready: check.ready, checkedAt: new Date().toISOString(), ...(check.root ? { root: true as const } : {}) }, ...rest]);
    return check;
  }

  private current(id: string): Job {
    if (!this.job || this.job.view.id !== id) throw new Error("This move is no longer known. Check the server before you move the session again.");
    return this.job;
  }

  private async move(asked: string, name: string, window?: string): Promise<MoveView> {
    if (typeof asked !== "string" || !SESSION_ID.test(asked)) throw new Error("Invalid session.");
    const { options } = this, place = await options.locate(asked, window), root = sessionLogRoot(place.folder, place.environment);
    // Rouverte et laissée sans nouveau message, une session n'a rien à elle : c'est celle qu'elle reprend qui part.
    const source = resumable(join(root, asked)) ? undefined : resumedFrom(root, asked), session = typeof source === "string" ? source : asked;
    if (this.closing) throw new Error("Octave is shutting down.");
    if (this.job && !finished(this.job.view)) {
      if (this.job.view.session === session && this.job.view.host === name) return this.job.view;
      throw new Error(`Another session is being moved to ${this.job.view.host}. Wait until it finishes.`);
    }
    const base = { id: randomUUID(), session, host: name }, controller = new AbortController(), wasOpen = options.open(asked);
    const job: Job = { controller, ended: Promise.resolve(), view: { ...base, phase: "working", step: "Reading the project…" } };
    const work = (step: string, bytes: { sent?: number; total?: number } = {}) => { job.view = { ...base, phase: "working", step, ...bytes }; };
    let step = "", nothing = "Nothing was moved.";
    const notes: string[] = [];
    const steps: MoveSteps = { cwd: place.folder, environment: place.environment, service: options.service, signal: controller.signal,
      ssh: { environment: place.environment, unattended: true },
      say: line => { if (/^(A temporary folder|.* could not clone it)/.test(line)) notes.push(line); else work(step = line); },
      sending: (_label, sent, total) => work(step, { sent, ...(total === undefined ? {} : { total }) }),
      // La page l'a demandé avant d'appeler : fermer la session est le premier geste d'un déplacement.
      close: async () => { work(step = "Saving and closing the session…"); return true; },
      review: (plan, include) => new Promise<boolean>(done => {
        let shown = plan, unread: ReturnType<typeof setTimeout>;
        const show = (problem?: string) => { job.view = { ...base, phase: "review", plan: shown, ...(problem ? { problem } : {}) }; };
        const end = (accepted: boolean) => { clearTimeout(unread); delete job.review; done(accepted); };
        const read = () => { clearTimeout(unread); unread = setTimeout(() => { nothing = "Nothing was moved: no window answered for five minutes."; end(false); }, options.unreadMs ?? UNREAD_MS); };
        const answer = (chosen: string[] | undefined) => {
          if (!chosen) return end(false);
          try { if (chosen.length) shown = include(chosen); }
          catch (error) { return show(error instanceof Error ? error.message : "Could not add these files."); }
          // Un dossier ajouté peut contenir n'importe quoi : la personne relit ce qui part avant d'accepter.
          const folders = chosen.filter(path => path.endsWith("/"));
          if (folders.length) { shown = { ...shown, notices: [`Now includes ${folders.join(", ")}. Check what goes, then accept.`, ...plan.notices] }; return show(); }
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
    const closed = () => wasOpen && !options.open(asked);
    job.ended = moveSession({ host: name, session, with: [] }, steps).then((moved: MoveResult | undefined) => {
      job.view = moved ? { ...base, phase: "done", folder: moved.shown, command: moved.command, notes } : { ...base, phase: "cancelled", reason: reason(nothing), closed: closed() };
    }, (error: unknown) => {
      const unsure = error instanceof Uncertain;
      job.view = controller.signal.aborted && !unsure ? { ...base, phase: "cancelled", reason: reason(nothing), closed: closed() }
        : { ...base, phase: "failed", reason: reason(error instanceof Error ? error.message : "The move failed."), closed: closed(), ...(unsure ? { unsure: true as const } : {}) };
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
    this.job?.controller.abort();
    await this.job?.ended;
  }
}

const finished = (view: MoveView) => view.phase === "done" || view.phase === "failed" || view.phase === "cancelled";
const host = (value: unknown): string => { if (typeof value !== "string" || value.length > 255) throw new Error("Invalid server."); return checkHost(value.trim()); };
