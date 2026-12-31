// Serveurs simulés du scénario : leur état est choisi par une étape, leurs étapes d'installation sont les vraies (src/move/check.ts).
// Un déplacement ferme le moteur de la page comme le service, puis avance quand le scénario le dit. Rien ne passe par SSH.
import { join } from "node:path";
import type { MovePlan, MoveView, SavedServer, ServerCheck, ServerRequest, ServerState, SetupStep } from "../../../gui/server-contract.ts";
import { operations, setupSteps } from "../../../src/move/check.ts";
import type { ServerFacts } from "../../../src/move/check.ts";
import { markMoved, resumeThere } from "../../../src/move/mark.ts";
import { PROTOCOL } from "../../../src/move/receive.ts";
import { homeLauncher } from "./home-launcher.ts";
import type { HomeLauncher } from "./home-launcher.ts";
import type { OctaveWorld } from "./world.ts";

const MODEL = "openai/gpt-essai", OCTAVE = "/home/octave/.local/bin/octave";
export const READY: ServerFacts = { linux: true, service: true, update: true, user: "octave", root: false, system: "Ubuntu 24.04 LTS", systemd: true, apt: true, octave: true, moves: true, linger: true, boot: true,
  account: false, accountOctave: false, tools: { git: "git version 2.43.0", node: "v24.13.0", uv: "uv 0.9.0" }, hello: { protocol: PROTOCOL, model: true } };

export class FakeServers {
  /** État de chaque serveur. Un nom absent n'est pas joignable. */
  readonly machines = new Map<string, ServerFacts>();
  readonly saved: SavedServer[] = [];
  /** Commandes ouvertes dans un terminal. */
  readonly terminals: string[] = [];
  /** Fichiers que la personne a ajoutés au dernier envoi. */
  readonly included: string[] = [];
  /** Lectures de l'avancement par la page. */
  reads = 0;
  /** Fichier que le service ne sait plus ajouter. */
  unreadable?: string;
  private readonly world: OctaveWorld;
  private readonly launcher: HomeLauncher;
  private readonly checks = new Map<string, SetupStep[]>();
  private move?: MoveView;

  constructor(world: OctaveWorld, launcher: HomeLauncher) { this.world = world; this.launcher = launcher; }

  /** Un serveur déjà vérifié : il est proposé dans le menu de la session. */
  ready(host: string): void {
    this.machines.set(host, READY);
    this.check(host);
  }

  async request(request: ServerRequest): Promise<unknown> {
    switch (request.action) {
      case "state": return this.state();
      case "check": return { check: this.check(request.host) };
      case "setup": {
        if (request.confirmed !== true || request.operation !== "install") throw new Error("Expected installation confirmation.");
        this.machines.set(request.host, READY);
        return { check: this.check(request.host) };
      }
      case "autoconnect": {
        if (request.enabled && request.confirmed !== true) throw new Error("Expected confirmation.");
        this.saved.find(item => item.host === request.host)!.enabled = request.enabled;
        return this.state();
      }
      case "forget": this.saved.splice(this.saved.findIndex(item => item.host === request.host), 1); return this.state();
      case "move": {
        const { session, host } = request, base = { id: crypto.randomUUID(), session, host };
        if (this.world.engine.log.identity.sessionId === session) await this.world.engine.stop();
        this.move = { ...base, phase: "review", plan: this.plan(session, host) };
        return { move: { ...base, phase: "working", step: `Connecting to ${host}…` } satisfies MoveView };
      }
      case "progress": this.reads++; return { move: this.move };
      case "confirm": {
        const shown = this.move as Extract<MoveView, { phase: "review" }>, gone = request.include.find(path => this.unreadable === path);
        if (gone) return { move: this.move = { ...shown, problem: `${gone} does not exist.` } };
        this.included.push(...request.include);
        const { plan } = shown, folder = request.include.find(path => path.endsWith("/"));
        if (folder) return { move: this.move = { ...shown, plan: { ...plan, goes: [...plan.goes, { name: "Changes", text: `1 modified or new file (1 KB): ${folder}prod.pem` }], left: plan.left.filter(item => item.path !== folder), notices: [`Now includes ${folder}. Check what goes, then accept.`] } } };
        return { move: this.move = { ...this.base(), phase: "working", step: "Sending the session…", sent: 20_000, total: 54_000 } };
      }
      case "cancel": return { move: this.move = { ...this.base(), phase: "cancelled", reason: "Nothing was moved.", closed: true } };
      case "dismiss": delete this.move; return {};
      case "terminal": this.terminals.push("session" in request ? `session ${request.session}` : this.checks.get(request.host)!.find(step => step.id === request.step)!.command!); return {};
    }
  }

  /** Le serveur a tout reçu : la session d'ici en garde la marque, comme après un vrai déplacement. */
  arrive(): void {
    const { session, host } = this.base(), moved = { host, folder: "/home/octave/projet", at: new Date().toISOString(), command: OCTAVE };
    markMoved(join(this.launcher.environment.HARNESS_SESSION_LOG_DIR, session), moved);
    this.move = { ...this.base(), phase: "done", resume: session, folder: "~/projet", command: resumeThere(moved, session), notes: [] };
  }

  /** La liaison est tombée à la dernière étape, sans fenêtre ouverte pour le dire. */
  lose(host: string): void { this.move = { id: crypto.randomUUID(), session: crypto.randomUUID(), host, phase: "failed", reason: `The connection to ${host} was lost. The session may already be there.`, closed: true, unsure: true }; }

  reviewReturn(source: string): void {
    const session = crypto.randomUUID(), host = "", plan = this.plan(session, host);
    plan.returnTo = { folder: "/project", changes: ["notes.txt"], conflicts: ["notes.txt"], worktree: "/project-back" };
    this.move = { id: crypto.randomUUID(), session, source, host, phase: "review", plan };
  }

  private base() { const { id, session, host } = this.move!; return { id, session, host }; }
  private state(): ServerState { return { servers: this.saved, aliases: [...this.machines.keys()], terminal: true, ...(this.move ? { move: this.move } : {}) }; }

  private check(host: string): ServerCheck {
    const facts = this.machines.get(host);
    const steps: SetupStep[] = facts ? setupSteps(host, facts, MODEL) : [{ id: "connect", state: "todo", detail: `No server is called ${host}.`, command: `ssh ${host}`, local: true }];
    const ready = steps.some(step => step.id === "octave" && step.state === "done"), known = this.saved.findIndex(item => item.host === host);
    this.checks.set(host, steps);
    const enabled = this.saved[known]?.enabled;
    if (known >= 0) this.saved.splice(known, 1);
    if (facts) this.saved.unshift({ host, ready, enabled, checkedAt: new Date().toISOString() });
    return { host, ready, steps, operations: facts ? operations(facts, steps) : [] };
  }

  private plan(session: string, host: string): MovePlan {
    return { session, host, folder: "~/projet", platform: "linux x64", free: 17e9, goes: [{ name: "Conversation", text: "1 turn, with its history and attachments (54 KB)" }, { name: "Code", text: "main at 1a2b3c4d, sent over SSH" }],
      restarts: ["Python restarts with its saved variables."], left: [{ path: ".env", secret: true }, { path: "config/", secret: false }], stays: ["Installed packages, browser tabs and logins, model connections"], notices: [], bytes: 0 };
  }
}

/** Serveurs simulés du scénario, branchés sur son lanceur. La session de la page y laisse un vrai journal. */
export function fakeServers(world: OctaveWorld): FakeServers {
  const launcher = homeLauncher(world);
  if (!launcher.machines) {
    const held = launcher.machines = new FakeServers(world, launcher);
    launcher.servers = request => held.request(request);
    launcher.track(world.engine);
  }
  return launcher.machines;
}
