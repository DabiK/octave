// Lanceur interne de la fenêtre Electron : sert l'interface sur 127.0.0.1 et lance le moteur avec cette origine autorisée.
// Le moteur garde tous ses contrôles (Host, Origin, jeton) : la page s'y connecte directement, sans relais.
// Depuis l'accueil, la page peut demander un moteur dans un autre dossier : le lanceur les supervise tous et les arrête avec lui.
import { removedGuiOption } from "../../desktop/rules.mjs";
import { readWorkflows } from "./workflows.ts";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { modelAuthDirectory } from "../../src/model-auth.ts";
import { EFFORT_LEVELS } from "../../src/models.ts";
import { SESSION_ID, folderSessions, readHome, readJournal, rememberFolder, resolveFolder, saveSessionName, sessionDefaults } from "./home.ts";
import { createFolderPicker } from "./pick-folder.ts";
import type { FolderPicker } from "./pick-folder.ts";
import { startGuiServer } from "./static.ts";
import type { EngineAccess, Supervisor } from "./static.ts";

const usage = `Usage: npm run gui -- [--cwd folder] [--choose-folder] [--port N] [engine options]
  --choose-folder  Open without a project and choose its folder in the window
  --port N    Local interface port (default: any available port)
  Engine options: --resume [id], --compaction on|off, --subagents on|off, --max-depth 1|2, --model provider/model, --effort level
  OCTAVE_WIDGETS=off disables agent widgets (enabled by default)`;

export function parseGuiArgs(args: string[]): { port?: number; chooseFolder?: true; engine: string[] } {
  const engine: string[] = [];
  let port: number | undefined, chooseFolder = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--port") {
      const value = args[++index];
      if (port !== undefined || !value || !/^\d+$/.test(value) || Number(value) > 65535) throw new Error(usage);
      port = Number(value);
    } else if (arg === "--choose-folder") chooseFolder = true;
    else if (removedGuiOption(arg) || arg === "--serve" || arg === "--allow-origin" || arg === "--widgets" || arg === "--chat" || arg === "--attach") throw new Error(usage);
    else engine.push(arg);
  }
  return { port, ...(chooseFolder ? { chooseFolder } : {}), engine };
}

/** Arguments d'un moteur du lanceur : la page s'y branche, il a donc les widgets de l'agent, que `OCTAVE_WIDGETS=off` coupe. */
export function engineArgs(envFile: string, cli: string, origins: readonly string[], flags: readonly string[]): string[] {
  return [`--env-file-if-exists=${envFile}`, cli, "--serve", "--widgets", "on", ...origins.flatMap(origin => ["--allow-origin", origin]), ...flags];
}

/** Options du moteur sans la reprise demandée, avec ou sans identifiant de session. */
export function withoutResume(flags: readonly string[]): string[] {
  return flags.filter((arg, index) => arg !== "--resume" && !(flags[index - 1] === "--resume" && !arg.startsWith("--")));
}

/** Lit l'adresse et le jeton publiés par le moteur. Le fichier est privé (0600) et n'est lu que par le même utilisateur. */
export function readEngineAccess(path: string): EngineAccess {
  const info = JSON.parse(readFileSync(path, "utf8")) as Partial<EngineAccess> | null;
  if (typeof info?.url !== "string" || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(info.url) || typeof info.token !== "string" || !/^[0-9a-f]{64}$/.test(info.token))
    throw new Error("Invalid engine.json file.");
  return { url: info.url, token: info.token };
}

/** Reprises relues au plus pour une conversation, comme `LINEAGE_LIMIT` de la page. */
const CONVERSATION_LIMIT = 32;

/** La session du moteur et les sessions qu’elle reprend, lues dans `session.json`, sans boucle. */
export function conversationChain(sessionsRoot: string, sessionId: string | undefined): string[] {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return [];
  const chain: string[] = [], seen = new Set<string>();
  let next: unknown = sessionId;
  while (typeof next === "string" && SESSION_ID.test(next) && !seen.has(next) && chain.length < CONVERSATION_LIMIT) {
    seen.add(next);
    chain.push(next);
    try {
      const identity = JSON.parse(readFileSync(join(sessionsRoot, next, "session.json"), "utf8")) as { resumedFrom?: unknown } | null;
      next = identity?.resumedFrom;
    } catch { break; }
  }
  return chain;
}

/** Exécutions du dossier qui appartiennent à la conversation de `sessionId`, lue sous la racine des journaux réelle. */
export async function conversationWorkflows(folder: string, sessionId: string | undefined, sessionsRoot: string | undefined): Promise<unknown> {
  return readWorkflows(folder, sessionsRoot ? conversationChain(sessionsRoot, sessionId) : []);
}

/** `sessionId` : la session que le moteur écrit ; `sessionsRoot` : racine réelle de ses journaux ; `resumed` : celle qu'il a reprise, qui ne doit pas l'être une seconde fois. */
interface Engine { id: string; folder: string; process: ChildProcess; access?: EngineAccess; sessionId?: string; sessionsRoot?: string; resumed?: string; ready: Promise<EngineAccess>; exited: Promise<number>;
  /** Moteur d'attente : il sert la page tant qu'aucun dossier n'est choisi. */ waiting?: true }

/** Au-delà, une nouvelle session demande de relancer le lanceur : chaque moteur garde son Python jusqu'à l'arrêt. */
export const MAX_ENGINES = 8;

/** Sélecteur `fournisseur/modèle` : le moteur vérifie ensuite qu'il est au catalogue. Jamais une option (`--…`). */
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][\w.:/-]{0,127}$/;

/**
 * Choix de modèle et d'effort d'une nouvelle session, validés puis remplaçant ceux de la ligne de commande.
 * Une reprise garde son modèle et son effort : ni la page ni la ligne de commande n'en changent.
 */
export function choiceFlags(flags: string[], request: { resume?: string; model?: string; effort?: string }): string[] {
  const without = (names: string[]) => flags.filter((arg, index) => !names.includes(arg) && !names.includes(flags[index - 1] ?? ""));
  if (request.resume !== undefined) {
    if (request.model !== undefined || request.effort !== undefined) throw new Error("A resumed session keeps its model and effort.");
    return without(["--model", "--effort"]);
  }
  if (request.model === undefined && request.effort === undefined) return flags;
  if (request.model !== undefined && !MODEL_ID.test(request.model)) throw new Error("Invalid model.");
  if (request.effort !== undefined && !EFFORT_LEVELS.some(level => level === request.effort)) throw new Error("Invalid effort.");
  return [...without([...(request.model !== undefined ? ["--model"] : []), ...(request.effort !== undefined ? ["--effort"] : [])]),
    ...(request.model !== undefined ? ["--model", request.model] : []), ...(request.effort !== undefined ? ["--effort", request.effort] : [])];
}

/**
 * Moteurs lancés par l'interface : un par dossier ou reprise demandée. Chaque moteur reçoit les origines de l'interface
 * et le fichier `.env.local` d'Octave, jamais celui du projet ouvert : celui que nomme OCTAVE_ENV_FILE (la commande `octave`
 * le pose), sinon celui du dossier d'où le lanceur est parti.
 */
export class Engines implements Supervisor {
  private readonly engines = new Map<string, Engine>();
  private sequence = 0;
  private stopping = false;
  private readonly cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
  private readonly envFile: string;
  private readonly options: { origins: string[]; settings: string; flags?: string[]; say?: (line: string) => void; environment?: NodeJS.ProcessEnv; startMs?: number; envFile?: string; max?: number;
    picker?: FolderPicker };
  private readonly picker: FolderPicker;

  constructor(options: Engines["options"]) {
    this.options = options;
    this.envFile = resolve(options.envFile ?? ((options.environment ?? process.env).OCTAVE_ENV_FILE || ".env.local"));
    this.picker = options.picker ?? createFolderPicker();
  }

  access(id?: string): EngineAccess | undefined {
    if (id !== undefined) return this.engines.get(id)?.access;
    // Sans identifiant (réglages, accueil, introduction), une session ouverte passe avant le moteur d'attente.
    const principal = this.engines.get("principal"), open = [...this.engines.values()].find(item => item.access && !item.waiting);
    return (principal?.access && !principal.waiting ? principal : open ?? principal)?.access;
  }

  private serving(sessionId: string): Engine | undefined {
    const live = [...this.engines.values()].filter(item => item.process.exitCode === null && item.process.signalCode === null);
    return live.find(item => item.sessionId === sessionId) ?? live.find(item => item.resumed === sessionId);
  }

  engineForSession(sessionId: string): string | undefined {
    return this.serving(sessionId)?.access?.id;
  }
  get first(): Engine | undefined { return this.engines.values().next().value; }

  /** Lance un moteur : `principal` pour le premier, qui reprend les options de la ligne de commande. */
  launch(folder: string, flags: string[] = []): Engine {
    if (this.stopping) throw new Error("The launcher is shutting down.");
    const id = this.engines.size ? `m${++this.sequence}` : "principal";
    const child = spawn(process.execPath, engineArgs(this.envFile, this.cli, this.options.origins, flags),
    { cwd: folder, stdio: ["ignore", "pipe", "pipe"], env: this.options.environment ?? process.env });
    // Les erreurs du moteur restent au terminal ; la dernière explique à la page un démarrage refusé.
    let reason: string | undefined;
    createInterface({ input: child.stderr! }).on("line", line => {
      process.stderr.write(`${line}\n`);
      const error = /^\[(?:error|erreur)\] (.+)$/.exec(line)?.[1];
      if (error) reason = error.slice(0, 300);
    });
    const exited = new Promise<number>(done => {
      child.once("error", () => done(1));
      child.once("exit", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
    });
    let resolveReady!: (access: EngineAccess) => void, rejectReady!: (error: Error) => void;
    const ready = new Promise<EngineAccess>((ok, fail) => { resolveReady = ok; rejectReady = fail; });
    const resumeAt = flags.indexOf("--resume"), resumed = resumeAt >= 0 && SESSION_ID.test(flags[resumeAt + 1] ?? "") ? flags[resumeAt + 1] : undefined;
    const engine: Engine = { id, folder, process: child, ready, exited, ...(resumed ? { resumed } : {}) };
    this.engines.set(id, engine);
    void exited.then(() => { rejectReady(new Error(reason ? `Engine stopped: ${reason}` : "The engine stopped before it was ready.")); if (this.engines.get(id) === engine) this.engines.delete(id); });
    createInterface({ input: child.stdout! }).on("line", line => {
      if (id === "principal") this.options.say?.(line);
      const path = /^(?:Connection file:|Fichier de connexion :) (.+)$/.exec(line)?.[1];
      if (!path || engine.access) return;
      try {
        const access = readEngineAccess(path);
        // Le fichier de connexion est `<racine des journaux>/<session>/engine.json`.
        const sessionDirectory = dirname(path);
        const sessionId = basename(sessionDirectory);
        engine.sessionsRoot = dirname(sessionDirectory);
        if (SESSION_ID.test(sessionId)) engine.sessionId = sessionId;
        // Avec --resume sans identifiant, seul le journal sait quelle session le moteur a choisie.
        if (resumeAt >= 0 && !engine.resumed) {
          try {
            const { resumedFrom } = JSON.parse(readFileSync(join(sessionDirectory, "session.json"), "utf8"));
            if (typeof resumedFrom === "string" && SESSION_ID.test(resumedFrom)) engine.resumed = resumedFrom;
          } catch { /* Journal absent : seule la session courante est connue. */ }
        }
        engine.access = { ...access, id, sessionId: engine.sessionId, ...(engine.waiting ? { waiting: true } : {}) };
        resolveReady(engine.access);
      }
      catch { rejectReady(new Error("Could not read the engine connection file.")); child.kill("SIGTERM"); }
    });
    return engine;
  }

  /**
   * Moteur d'attente d'une app ouverte sans projet, dans un dossier vide des réglages privés : la bienvenue, la connexion et les
   * réglages marchent avant le choix d'un dossier. Ni son dossier ni sa session ne sont proposés à la page. Il ne reprend rien :
   * une session se reprend dans son dossier, qui reste à choisir.
   */
  launchWaiting(flags: string[] = []): Engine {
    const folder = join(this.options.settings, "sans-dossier");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return Object.assign(this.launch(folder, withoutResume(flags)), { waiting: true as const });
  }

  projectFolder(engine: string) { return this.engines.get(engine)?.folder; }

  async workflows(engine: string): Promise<unknown> {
    const current = this.engines.get(engine);
    if (!current) throw new Error("Session unavailable.");
    return conversationWorkflows(current.folder, current.sessionId, current.sessionsRoot);
  }

  async home(engine: string): Promise<unknown> {
    const current = this.engines.get(engine);
    return { ...await readHome(this.options.settings, this.options.environment, current?.sessionId),
      ...(current?.waiting ? { choosing: true } : { current: current?.folder, currentSession: current?.sessionId }),
      live: [...this.engines.values()].filter(item => item.access && item.sessionId && !item.waiting).map(item => item.sessionId),
      defaults: sessionDefaults({ flags: this.options.flags, environment: this.options.environment, envFile: this.envFile, settings: this.options.settings }) };
  }

  /** Fenêtre de choix de dossier du système, ouverte sur le dossier de la page qui la demande. */
  pickFolder(engine: string, signal?: AbortSignal): Promise<string | undefined> {
    // Une fenêtre ouverte pendant l'arrêt retiendrait le serveur jusqu'à son délai.
    if (this.stopping) return Promise.reject(new Error("The launcher is shutting down."));
    const current = this.engines.get(engine);
    return this.picker.pick(current?.waiting ? undefined : current?.folder, signal);
  }

  async rename(sessionId: string, name: string): Promise<void> {
    const { settings, environment } = this.options;
    if (!this.serving(sessionId) && !(await readHome(settings, environment)).sessions.some(row => row.id === sessionId)) {
      throw new Error("Unknown session.");
    }
    saveSessionName(settings, sessionId, name);
  }

  journal(sessionId: string): Promise<unknown> { return readJournal(this.options.settings, sessionId, this.options.environment); }

  async start(request: { folder: string; resume?: string; model?: string; effort?: string }): Promise<string> {
    const folder = await resolveFolder(request.folder);
    const flags = choiceFlags([...(this.options.flags ?? [])], request);
    if (request.resume !== undefined) {
      // La reprise ne vise qu'une session connue de ce dossier : l'identifiant ne sert jamais de chemin.
      if (!SESSION_ID.test(request.resume) || !(await folderSessions(folder, this.options.environment)).sessions.some(item => item.id === request.resume))
        throw new Error("Unknown session in this folder.");
      // Une session servie ou reprise par un moteur vivant de ce lanceur, même encore en démarrage, s'ouvre telle quelle :
      // deux moteurs ne reprennent jamais la même. La recherche et le lancement se suivent sans attente entre eux.
      const running = this.serving(request.resume);
      if (running) { await running.ready; return running.id; }
      flags.push("--resume", request.resume);
    }
    const max = this.options.max ?? MAX_ENGINES;
    if ([...this.engines.values()].filter(item => item.id !== "principal").length >= max)
      throw new Error(`This launcher already has ${max} sessions open. Run npm run gui again to open more.`);
    const engine = this.launch(folder, flags);
    const timeout = setTimeout(() => engine.process.kill("SIGTERM"), this.options.startMs ?? 60_000);
    try { await engine.ready; } finally { clearTimeout(timeout); }
    try { rememberFolder(this.options.settings, folder); } catch { /* Dossier des réglages indisponible : la session est lancée sans historique. */ }
    return engine.id;
  }

  /** Arrête tous les moteurs et attend leur sortie. */
  async stop(signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
    this.stopping = true;
    this.picker.close();
    const running = [...this.engines.values()].filter(engine => engine.process.exitCode === null && engine.process.signalCode === null);
    for (const engine of running) engine.process.kill(signal);
    await Promise.all(running.map(engine => engine.exited));
  }
}

async function main(): Promise<number> {
  if (!process.send || !process.connected) throw new Error("This launcher is internal to Electron. Use npm run gui or octave --gui.");
  const options = parseGuiArgs(process.argv.slice(2));
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  if (!existsSync(`${dist}index.html`)) throw new Error("The interface has not been built. Run npm run gui or npm run gui:build.");
  let engines: Engines | undefined, stopping = false;
  const server = await startGuiServer({ root: dist, port: options.port, engine: id => engines?.access(id),
    engineForSession: session => engines?.engineForSession(session), supervisor: {
    projectFolder: engine => engines!.projectFolder(engine),
    rename: (id, name) => engines!.rename(id, name),
    home: engine => engines!.home(engine), workflows: engine => engines!.workflows(engine), start: request => engines!.start(request), journal: id => engines!.journal(id),
    pickFolder: (engine, signal) => engines!.pickFolder(engine, signal) } });
  const say = (text: string) => process.stderr.write(`${text}\n`);
  // Les nouvelles sessions reprennent les options de délégation et de compaction, pas une reprise.
  const flags = withoutResume(options.engine);
  if (options.chooseFolder && options.engine.includes("--resume")) say("--resume needs a project folder. Choose one, then open the session from the sidebar.");
  // OCTAVE_ENV_FILE (commande octave, app de bureau) : les clés du dépôt, même quand le lanceur tourne dans un autre projet.
  engines = new Engines({ origins: server.origins, settings: modelAuthDirectory(), flags, say, envFile: process.env.OCTAVE_ENV_FILE?.trim() || undefined });
  try {
    const first = options.chooseFolder ? engines.launchWaiting(options.engine) : engines.launch(process.cwd(), options.engine);
    const stop = (signal: NodeJS.Signals) => { stopping = true; void engines!.stop(signal); };
    process.on("SIGINT", () => stop("SIGINT"));
    process.on("SIGTERM", () => stop("SIGTERM"));
    process.on("SIGHUP", () => stop("SIGTERM"));
    process.once("disconnect", () => stop("SIGTERM"));
    if (!process.connected) stop("SIGTERM");
    void first.ready.then(() => {
      if (stopping) return;
      if (!first.waiting) try { rememberFolder(modelAuthDirectory(), process.cwd()); } catch { /* Dossier des réglages indisponible : pas d'historique. */ }
      process.send!(server.mintLink(first.id, first.waiting && "/sessions/new"), error => { if (error) stop("SIGTERM"); });
    }, error => { say(error instanceof Error ? error.message : "Engine unavailable."); });
    // Chaque moteur a sa propre durée de vie. Le serveur reste joignable tant qu’il en reste un.
    let code = await first.exited;
    while (engines.first) code = await engines.first.exited;
    return stopping && (code === 130 || code === 143) ? 0 : code;
  } finally {
    await engines.stop();
    await server.close();
    if (process.connected) process.disconnect();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) {
    process.stderr.write(`[error] ${error instanceof Error ? error.message : "Could not launch the interface."}\n`);
    process.exitCode = 1;
  }
}
