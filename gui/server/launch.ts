// Moteurs de l'interface, lancés avec l'origine de la page autorisée. Un moteur garde tous ses contrôles (Host, Origin, jeton) :
// la page s'y connecte directement, sans relais. Le service d'arrière-plan (service.ts) les possède tous et les arrête avec lui.
// Lancé par Electron, ce fichier relie sa fenêtre à ce service (window.ts) : fermer la fenêtre laisse les moteurs tourner.
import { checkConnectionSandbox } from "../../src/preferences.ts";
import { removedGuiOption } from "../../desktop/rules.mjs";
import { readWorkflows } from "./workflows.ts";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { privateEntry } from "../../src/private-entry.ts";
import { killWindowsTree } from "../../src/infra/kill-windows-tree.ts";
import { engineCommand } from "../../src/engine/command.ts";
import type { CommandGuard, EngineControl } from "../../src/engine/command.ts";
import type { EngineMessage } from "../../src/engine/protocol.ts";
import { EFFORT_LEVELS } from "../../src/models.ts";
import { SESSION_ID, folderSession, homeStamp, knownSession, manageSessions, readHome, readJournal, rememberFolder, resolveFolder, resumable, resumePoint, saveSessionName, sessionCollection, sessionDefaults, sessionName } from "./home.ts";
import type { Home, PastJournal, ResumePoint, SessionDefaults } from "./home.ts";
import { sessionLogRoot } from "../../src/session-log.ts";
import { readAttachment } from "../../src/move/attachment.ts";
import { readMoved } from "../../src/move/mark.ts";
import { withMovePaths } from "../../src/move/project.ts";
import { NOTHING_SAVED } from "../../src/session-resume.ts";
import { createFolderPicker } from "./pick-folder.ts";
import type { FolderPicker } from "./pick-folder.ts";
import { latestReceipt } from "../../src/execution-store.ts";
import { HOME } from "./release.ts";
import { DISPLAY_VARIABLES, serviceDirectory, withoutResume } from "./service-client.ts";
import type { OpenSession, OpenedSession, ServiceSession } from "./service-client.ts";
import type { SessionAction } from "../session-id.ts";
import type { EngineAccess, Supervisor } from "./static.ts";

const usage = `Usage: npm run gui -- [--cwd folder] [--choose-folder] [--port N] [engine options]
  --choose-folder  Open without a project and choose its folder in the window
  --port N    Local interface port (default: any available port)
  Engine options: --resume [id], --resume id --here, --compaction on|off, --subagents on|off, --max-depth 1|2, --model provider/model, --effort level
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
    else if (removedGuiOption(arg) || arg === "--serve" || arg === "--allow-origin" || arg === "--widgets" || arg === "--stop-with-stdin" || arg === "--chat" || arg === "--attach") throw new Error(usage);
    else engine.push(arg);
  }
  const resumed = engine[engine.indexOf("--resume") + 1];
  if (engine.includes("--here") && (!engine.includes("--resume") || !resumed || resumed.startsWith("--"))) throw new Error(usage);
  return { port, ...(chooseFolder ? { chooseFolder } : {}), engine };
}

/**
 * Arguments d'un moteur du lanceur : la page s'y branche, il a donc les widgets de l'agent, que `OCTAVE_WIDGETS=off` coupe.
 * `--stop-with-stdin` : si le lanceur est tué, son entrée se ferme et le moteur s'arrête proprement au lieu de rester sans propriétaire.
 */
export function engineArgs(envFile: string, cli: string, origins: readonly string[], flags: readonly string[]): string[] {
  // La base d'un bot dépend du module SQLite de Node, qui s'annonce encore comme expérimental.
  return [...(flags.includes("--bot") ? ["--disable-warning=ExperimentalWarning"] : []), `--env-file-if-exists=${envFile}`, cli, "--serve", "--stop-with-stdin", "--widgets", "on", ...origins.flatMap(origin => ["--allow-origin", origin]), ...flags];
}

export { withoutResume };

/** Lit l'adresse et le jeton publiés par le moteur. Le fichier est privé (0600) et n'est lu que par le même utilisateur. */
export function readEngineAccess(path: string): EngineAccess {
  if (process.platform === "win32") { privateEntry(dirname(path), true); privateEntry(path, false); }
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
interface Engine { pluginProfile?: string; id: string; folder: string; process: ChildProcess; access?: EngineAccess; sessionId?: string; sessionsRoot?: string; resumed?: string; /** Début d'identifiant demandé à `--resume`, tant que le moteur n'a pas dit quelle session il reprend. */ resuming?: string; ready: Promise<EngineAccess>; exited: Promise<number>;
  /** Moteur d'attente : il sert la page tant qu'aucun dossier n'est choisi. */ waiting?: true;
  /** Moteur d'un bot persistant : le service le garde ouvert. Une fenêtre qui s'ouvre ne le choisit jamais. */ bot?: true;
  /** Arrêt demandé : il sauvegarde, puis sort. Aucune fenêtre ne doit plus le choisir. */ closing?: true;
  /** Rang de la dernière ouverture dans une page : une fenêtre rouverte retrouve la session la plus récente. */ opened: number;
  /** Fenêtre qui a demandé cette session, tant qu'aucune autre ne l'a montrée. */ creator?: string;
  /** Session lancée par un bot, qu'aucune fenêtre n'a encore montrée : il la ferme quand elle a fini, et une fenêtre qui s'ouvre ne la choisit pas. */ errand?: true;
  /** Empreinte des clés et réglages reçus au lancement. */ settings: string;
  /** De quoi relancer ce moteur ailleurs que dans sa fenêtre, sans clé. */ context: Pick<OpenSession, "environment" | "envFile">;
  /** Session rouverte par `reopen`, tant que son moteur n'a pas dit la sienne. */ reopening?: OpenSession }

/** Sous Windows SIGTERM tue sans préavis. Fermer le tube privé déclenche le même arrêt propre que la perte du service. */
function stopEngine(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
  if (process.platform === "win32") {
    if (signal !== "SIGKILL") { child.stdin!.destroy(); return; }
    if (child.pid && child.exitCode === null && child.signalCode === null && killWindowsTree(child.pid)) return;
  }
  child.kill(signal);
}

/**
 * Ce qui vient de la fenêtre qui lance un moteur : son environnement, son fichier de clés et ses options ne servent qu'aux
 * sessions qu'elle demande. `say` reçoit les lignes de ses moteurs, pour le terminal qui l'a ouverte ; `notice`, ce que le
 * lanceur lui dit lui-même, avec les autres lignes par défaut.
 */
export interface LaunchContext { environment: NodeJS.ProcessEnv; envFile: string; flags: readonly string[]; say?: (line: string) => void; notice?: (line: string) => void }

/**
 * Empreinte des clés et réglages qu'un moteur lit au démarrage : le fichier de clés et les variables d'Octave et des fournisseurs.
 * Elle dit si une session ouverte plus tôt les ignore. Seule l'empreinte est gardée, jamais une valeur.
 */
export function launchSettings({ environment, envFile }: LaunchContext): string {
  let keys = "";
  try { keys = readFileSync(envFile, "utf8"); } catch { /* Aucun fichier de clés. */ }
  const variables = Object.entries(environment).filter(([name]) => /_API_KEY$|^HF_TOKEN$|^OLLAMA_HOST$|^(PI|HARNESS|OCTAVE)_/.test(name) && !/^OCTAVE_(HOME|NODE|ENV_FILE|ASCII|THEME|DESKTOP_.*)$/.test(name));
  return createHash("sha256").update(JSON.stringify([keys, variables.sort(([a], [b]) => a < b ? -1 : 1)])).digest("hex");
}

/**
 * Ce qu'une session garde de sa fenêtre pour être rouverte sans elle : où sont ses programmes et Ollama, sa langue et les réglages d'Octave.
 * Ni clé, ni variable d'un projet, ni `PI_MODEL` : une session rouverte garde son modèle.
 */
export function reopenEnvironment(environment: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Record<string, string> {
  // Dans Windows la casse du PATH varie ; ne pas perdre celui de la fenêtre en rouvrant sa session.
  const entries = Object.entries(environment).map(([name, value]) => [platform === "win32" && name.toUpperCase() === "PATH" ? "PATH" : name, value] as [string, string | undefined]);
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== undefined
    && /^(PATH|LANG|LANGUAGE|TZ|LC_[A-Z]+|OLLAMA_HOST|(OCTAVE|HARNESS)_[A-Z_]+)$/.test(entry[0]) && !/KEY|TOKEN|SECRET|PASS|CREDENTIAL/.test(entry[0])));
}

export { resumable };

/** La fermeture normale du service est un SIGTERM (« cancelled »). Exiger aussi un dernier tour
 * terminé et une publication complète. Une coupure, même après sauvegarde, reste à examiner. */
function continuation(journal: PastJournal): string | undefined {
  if (!journal.resumable || journal.moved || !["finished", "cancelled"].includes(journal.session.status)) return;
  let turn = false, settled = false, generation: string | undefined;
  for (const row of journal.events) {
    const event = row as { type?: string; agentId?: string; data?: { generation?: string; state?: string } } | null;
    if (!event || event.agentId && event.agentId !== "main") continue;
    switch (event.type) {
      case "turn_started": case "turn_interrupted": case "turn_failed":
        turn = event.type === "turn_started"; settled = false; generation = undefined; break;
      case "turn_settled": settled = turn; break;
      case "resume_save_failed": case "resume_checkpoint": generation = undefined; break;
      case "resume_saved": generation = settled && event.data?.state === "complete" ? event.data.generation : undefined; break;
    }
  }
  return generation && /^[1-9]\d*$/.test(generation) ? generation : undefined;
}

const unanswered = (directory: string): boolean => { try { return latestReceipt(directory)?.unanswered === true; } catch { return false; } };

/** Ce que l'accueil reçoit : `live`, les sessions ouvertes ; `running`, celles qui ont un tour en cours ; `changes`, la marque du moment. */
export interface LauncherHome extends Home { changes: string; choosing?: true; current?: string; currentSession?: string; live: string[]; running: string[]; defaults: SessionDefaults }

/** Session d'un bot vue du service qui la suit. `leave` rend `true` si elle se ferme. `kept` : ce que la conversation a gardé de ce que le bot y a écrit. */
export interface BotSessionEngine { session: string; access: EngineAccess; kept: ResumePoint["kept"]; leave(): boolean }

/** Au-delà, une page doit d'abord faire fermer une session : chaque moteur garde son Python jusqu'à l'arrêt. */
export const MAX_ENGINES = 8;

/** Sélecteur `fournisseur/modèle` : le moteur vérifie ensuite qu'il est au catalogue. Jamais une option (`--…`). */
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9~][\w.:/-]{0,127}$/;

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
 * Moteurs lancés par l'interface : un par dossier ou reprise demandée. Chaque moteur reçoit les origines de l'interface,
 * l'environnement de la fenêtre qui le demande et le fichier `.env.local` d'Octave, jamais celui du projet ouvert.
 */
export class Engines implements Supervisor {
  private readonly engines = new Map<string, Engine>();
  private sequence = 0;
  private botSequence = 0;
  private stopping = false;
  private openings = 0;
  private readonly cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
  private readonly options: { origins: string[]; settings: string; flags?: string[]; say?: (line: string) => void; environment?: NodeJS.ProcessEnv; startMs?: number; envFile?: string; max?: number;
    picker?: FolderPicker; /** Suivi des moteurs : identifiants et codes de sortie, jamais leur texte. */ trace?: (event: "started" | "stopped", engine: { id: string; sessionId?: string; resumed?: string }, code?: number) => void;
    /** La liste des sessions ouvertes a changé, hors arrêt du lanceur. */ changed?: () => void };
  private readonly picker: FolderPicker;
  /** Contexte d'une demande qui ne vient d'aucune fenêtre ouverte. */
  private readonly base: LaunchContext;
  // Seuls les chemins privés restent protégés jusqu’à l’arrêt du lanceur, jamais les variables de la fenêtre.
  private readonly protectedPaths = new Set<string>();
  private readonly protectedLogs = new Set<string>();
  private protect(context: Pick<LaunchContext, "envFile" | "environment">) {
    this.protectedPaths.add(context.envFile);
    const auth = context.environment.HARNESS_AUTH_DIR?.trim(), logs = context.environment.HARNESS_SESSION_LOG_DIR;
    if (auth) this.protectedPaths.add(auth);
    if (logs) this.protectedLogs.add(logs);
  }
  private readonly windows = new Map<string, { context: LaunchContext; engine?: string }>();

  constructor(options: Engines["options"]) {
    this.options = options;
    const environment = options.environment ?? process.env;
    this.base = { environment, envFile: resolve(options.envFile ?? (environment.OCTAVE_ENV_FILE || ".env.local")), flags: options.flags ?? [],
      ...(options.say ? { say: options.say } : {}) };
    this.picker = options.picker ?? createFolderPicker();
  }

  addWindow(id: string, context: LaunchContext): void { this.protect(context); this.windows.set(id, { context }); }
  removeWindow(id: string): void { this.windows.delete(id); }
  private context(window?: string): LaunchContext { return (window !== undefined ? this.windows.get(window)?.context : undefined) ?? this.base; }

  // Une reconnexion peut éviter complètement la CLI : vérifier la demande avant de réutiliser un moteur local.
  checkSandbox(window?: string) {
    const { environment, envFile } = this.context(window);
    checkConnectionSandbox(this.options.settings, environment, envFile);
  }

  /** Dernier fil local montré, y compris si le moteur ou la fenêtre se ferme ensuite. */
  view?: string;

  /** La page d'une fenêtre vient d'ouvrir ce moteur. */
  opened(id: string, window?: string): void {
    const engine = this.engines.get(id), shown = window === undefined ? undefined : this.windows.get(window);
    if (engine) engine.opened = ++this.openings;
    if (engine?.errand) { delete engine.errand; this.changed(); }
    if (engine && engine.creator !== window) delete engine.creator;
    if (shown) shown.engine = id;
  }

  access(id?: string): EngineAccess | undefined {
    if (id !== undefined) return this.engines.get(id)?.access;
    // Sans identifiant (réglages, accueil, introduction), une session ouverte passe avant le moteur d'attente.
    const principal = this.engines.get("principal"), open = [...this.engines.values()].find(item => item.access && !item.waiting && !item.bot && !item.errand);
    return (principal?.access && !principal.waiting ? principal : open ?? principal)?.access;
  }

  private get live(): Engine[] {
    return [...this.engines.values()].filter(item => item.process.exitCode === null && item.process.signalCode === null);
  }

  private serving(sessionId: string): Engine | undefined {
    const live = this.live;
    return live.find(item => item.sessionId === sessionId) ?? live.find(item => item.resumed === sessionId);
  }

  pluginSessions() {
    return this.live.flatMap(e => e.pluginProfile && e.access && e.sessionId && !e.bot && !e.waiting && !e.closing && !e.errand
      ? [{ id: e.sessionId, name: sessionName(this.options.settings, e.sessionId) || basename(e.folder) }] : []);
  }

  engineForSession(sessionId: string): string | undefined {
    return this.serving(sessionId)?.access?.id;
  }

  /** Lance un moteur : `principal` pour le premier. Un identifiant ne sert qu'une fois : une page restée ouverte sur un moteur arrêté ne doit pas en atteindre un autre. */
  launch(folder: string, flags: readonly string[] = [], context = this.base, bot = false, continuation?: string): Engine {
    if (this.stopping) throw new Error("The launcher is shutting down.");
    // Un bot ne prend jamais la place du premier moteur : c'est vers lui que va une page sans session.
    const id = bot ? `b${++this.botSequence}` : this.sequence ? `m${this.sequence}` : "principal";
    if (!bot) this.sequence++;
    const profile = resolve(this.options.settings), auth = context.environment.HARNESS_AUTH_DIR?.trim();
    const pluginProfile = !bot && !context.environment.HARNESS_NETWORK_MODE && (!auth || resolve(auth) === profile) ? profile : "";
    const child = spawn(process.execPath, engineArgs(context.envFile, this.cli, this.options.origins, flags),
      { cwd: folder, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...context.environment, OCTAVE_PLUGIN_PROFILE: pluginProfile, OCTAVE_JOURNAL_RESUME: continuation } });
    child.stdin!.on("error", () => { /* Moteur déjà sorti. */ });
    // Les erreurs du moteur vont au terminal ; la dernière explique à la page un démarrage refusé.
    // Seule cette fonction est retenue : l'environnement de la fenêtre ne survit pas au lancement.
    const relay = context.say, say = relay ?? ((line: string) => { process.stderr.write(`${line}\n`); });
    let reason: string | undefined;
    createInterface({ input: child.stderr! }).on("line", line => {
      say(line);
      const error = /^\[(?:error|erreur)\] (.+)$/.exec(line)?.[1];
      if (error) reason = error.slice(0, 300);
    });
    const exited = new Promise<number>(done => {
      child.once("error", error => {
        // Le service vit des semaines : une mise à jour de Node peut effacer le binaire qui le fait tourner.
        reason = existsSync(process.execPath) ? error.message : "Node.js was removed or moved since Octave started. Run octave service restart, then open Octave again.";
        done(1);
      });
      child.once("exit", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
    });
    let resolveReady!: (access: EngineAccess) => void, rejectReady!: (error: Error) => void;
    const ready = new Promise<EngineAccess>((ok, fail) => { resolveReady = ok; rejectReady = fail; });
    const resumeAt = flags.indexOf("--resume"), resumed = resumeAt >= 0 && SESSION_ID.test(flags[resumeAt + 1] ?? "") ? flags[resumeAt + 1] : undefined;
    const engine: Engine = { pluginProfile, id, folder, process: child, ready, exited, opened: ++this.openings, settings: launchSettings(context),
      context: { environment: reopenEnvironment(context.environment), envFile: context.envFile }, ...(resumed ? { resumed } : {}),
      ...(resumeAt >= 0 && !resumed && !flags[resumeAt + 1]?.startsWith("--") ? { resuming: flags[resumeAt + 1] } : {}) };
    this.protect(engine.context);
    this.engines.set(id, engine);
    ready.catch(() => { /* Chaque demande lit ce refus ; sans demande, il ne doit pas arrêter le processus. */ });
    void exited.then(code => {
      rejectReady(new Error(reason ? `Engine stopped: ${reason}` : "The engine stopped before it was ready."));
      this.ended(engine, code);
    });
    createInterface({ input: child.stdout! }).on("line", line => {
      if (relay) say(line);
      const path = /^(?:Connection file:|Fichier de connexion :) (.+)$/.exec(line)?.[1];
      if (!path || engine.access) return;
      try {
        const access = readEngineAccess(path);
        // Le fichier de connexion est `<racine des journaux>/<session>/engine.json`.
        const sessionDirectory = dirname(path);
        const sessionId = basename(sessionDirectory);
        engine.sessionsRoot = dirname(sessionDirectory);
        this.protectedPaths.add(engine.sessionsRoot);
        if (SESSION_ID.test(sessionId)) engine.sessionId = sessionId;
        // Avec --resume sans identifiant, seul le journal sait quelle session le moteur a choisie.
        if (resumeAt >= 0 && !engine.resumed) {
          try {
            const { resumedFrom } = JSON.parse(readFileSync(join(sessionDirectory, "session.json"), "utf8"));
            if (typeof resumedFrom === "string" && SESSION_ID.test(resumedFrom)) engine.resumed = resumedFrom;
          } catch { /* Journal absent : seule la session courante est connue. */ }
        }
        engine.access = { ...access, id, sessionId: engine.sessionId, ...(engine.waiting ? { waiting: true } : {}) };
        this.options.trace?.("started", engine);
        this.changed();
        resolveReady(engine.access);
      }
      catch { rejectReady(new Error("Could not read the engine connection file.")); stopEngine(child); }
    });
    return engine;
  }

  /**
   * Seul endroit où un moteur sorti quitte la liste, arrêté à la demande (`this.stopping`, `stopSession`) ou mort de lui-même.
   * Relancer un moteur mort par `--resume` se brancherait ici : son dossier et sa session sont encore connus.
   */
  private ended(engine: Engine, code: number): void {
    if (this.engines.get(engine.id) === engine) this.engines.delete(engine.id);
    this.options.trace?.("stopped", engine, code);
    this.changed();
  }

  /** Pendant l'arrêt, la liste reste celle des sessions qui étaient ouvertes. */
  private changed(): void { if (!this.stopping) this.options.changed?.(); }

  /** Sessions ouvertes et de quoi les rouvrir, de la moins à la plus récemment montrée. Celle qui se ferme n'en est plus. Un bot revient avec le service, et décide
   * lui-même de ce que deviennent celles qu'il a lancées, sauf si une fenêtre les a montrées. */
  openList(): OpenSession[] {
    return this.live.filter(item => !item.closing && !item.waiting && !item.bot && !item.errand).sort((a, b) => a.opened - b.opened).flatMap(item => item.sessionId && item.sessionsRoot
      ? [{ id: item.sessionId, ...(item.resumed ? { resumed: item.resumed } : {}), folder: item.folder, root: item.sessionsRoot, ...item.context }] : item.reopening ?? []);
  }

  /**
   * Rouvre une session restée ouverte à l'arrêt de la machine, sans fenêtre et sans attendre qu'elle soit prête : une fenêtre qui
   * arrive la trouve déjà. Rend la raison si elle ne peut pas l'être. Une session où rien n'a été dit n'a rien à rouvrir.
   */
  reopen(session: OpenSession): string | undefined {
    const { id, resumed, folder, root, environment, envFile } = session;
    const saved = [id, resumed].find(item => item !== undefined && resumable(join(root, item), true));
    // Les sauvegardes sont le plus souvent dans le dossier : s'il manque, c'est lui la raison.
    if (!existsSync(folder)) return "its folder is missing";
    if (!saved) return "nothing was saved";
    if (sessionCollection(this.options.settings, saved)) return "it is archived or in the trash";
    const engine = this.launch(folder, ["--resume", saved, "--here"], { ...this.base, environment: { ...this.base.environment, ...environment },
      // Octave a pu changer de dossier : son fichier de clés aussi.
      envFile: existsSync(envFile) ? envFile : this.base.envFile });
    engine.reopening = session;
    return undefined;
  }

  /**
   * Moteur que montre une fenêtre qui s'ouvre. Sans option, elle retrouve la session vivante la plus récente de son dossier (ou, sans
   * dossier, de tous) qu'aucune autre fenêtre ne montre : rouvrir la fenêtre ne crée pas de session de plus. Des options ou deux
   * fenêtres sur le même dossier donnent une nouvelle session. `--resume id` rejoint le moteur vivant qui sert déjà cette session.
   * Si les clés ou les réglages ont changé depuis, une session encore vierge est remplacée ; une autre, ou une reprise, est rouverte, et le terminal le dit.
   */
  async open(window: string, request: { folder?: string; flags: readonly string[]; waitingOnly?: boolean }): Promise<Engine> {
    const context = this.context(window), folder = request.folder === undefined ? undefined : await resolveFolder(request.folder);
    this.checkSandbox(window);
    const notice = context.notice ?? context.say;
    const at = request.flags.indexOf("--resume"), wanted = at >= 0 && !request.flags[at + 1]?.startsWith("--") ? request.flags[at + 1] : undefined;
    const serves = (item: Engine) => item.folder === folder && ([item.sessionId, item.resumed].some(id => id?.startsWith(wanted!))
      || !item.resumed && item.resuming !== undefined && (item.resuming.startsWith(wanted!) || wanted!.startsWith(item.resuming)));
    // Reprendre une session qui se ferme lit sa dernière sauvegarde : il faut d'abord la laisser finir.
    const closing = wanted ? this.live.filter(item => item.closing && serves(item)) : [];
    if (closing.length) {
      notice?.("This session is still being saved. It will open when that ends.");
      await Promise.all(closing.map(item => item.exited));
    }
    if (!this.windows.has(window)) throw new Error("The window closed before its session opened.");
    // Du choix à `opened`, aucune attente : deux fenêtres ouvertes ensemble ne choisissent pas le même moteur.
    if (this.stopping) throw new Error("The launcher is shutting down.");
    const shown = new Set([...this.windows].filter(([id]) => id !== window).map(([, item]) => item.engine));
    const free = this.live.filter(item => !item.closing && !item.bot && !item.errand && !shown.has(item.id)).sort((a, b) => b.opened - a.opened);
    let engine: Engine | undefined;
    // Le pont SSH ne choisit jamais une session à la place de la page qui le rejoint.
    if (folder === undefined) engine = (request.waitingOnly ? undefined : free.find(item => !item.waiting)) ?? free.find(item => item.waiting);
    else if (wanted) engine = this.live.find(item => !item.closing && serves(item));
    else if (withoutResume(request.flags).length === 0) engine = free.find(item => !item.waiting && item.folder === folder);
    if (engine && engine.settings !== launchSettings(context)) {
      if (!wanted && !engine.resumed && this.activity(engine) === "starting") {
        this.close(engine);
        engine = engine.waiting ? undefined : Object.assign(this.launch(engine.folder, request.flags, context), { creator: window });
      } else notice?.("This session keeps the keys and settings it started with. New sessions use the current ones.");
    }
    engine ??= folder === undefined ? this.launchWaiting(request.flags, context) : Object.assign(this.launch(folder, request.flags, context), { creator: window });
    this.opened(engine.id, window);
    await engine.ready;
    if (!engine.waiting) this.remember(engine.folder);
    return engine;
  }

  private remember(folder: string): void {
    try { rememberFolder(this.options.settings, folder); } catch { /* Dossier des réglages indisponible : la session est lancée sans historique. */ }
  }

  /** Activité lue dans `presence.json`, que chaque journal tient à jour : « starting » avant le premier tour, puis « running » ou « idle ». */
  private activity(engine: Engine): string | undefined {
    try { return JSON.parse(readFileSync(join(engine.sessionsRoot!, engine.sessionId!, "presence.json"), "utf8")).activity; }
    catch { return undefined; /* Moteur en démarrage, ou journal illisible. */ }
  }

  sessions(): ServiceSession[] {
    return this.live.map(item => ({ ...(item.sessionId ? { id: item.sessionId } : {}), folder: item.folder, pid: item.process.pid ?? 0,
      running: !item.closing && this.activity(item) === "running", ...(item.closing ? { closing: true as const } : {}), ...(item.waiting ? { waiting: true as const } : {}), ...(item.bot ? { bot: true as const } : {}) }));
  }

  /** Session d'un moteur prêt, et le dossier privé où il publie son accès : un terminal le lit lui-même, le jeton ne voyage pas. */
  openedSession(id: string): OpenedSession {
    const engine = this.engines.get(id);
    if (!engine?.sessionId || !engine.sessionsRoot) throw new Error("Session unavailable.");
    // Une reprise garde le nom de la conversation, comme dans la liste.
    const name = conversationChain(engine.sessionsRoot, engine.sessionId).map(session => sessionName(this.options.settings, session)).find(Boolean);
    return { id: engine.sessionId, folder: engine.folder, directory: join(engine.sessionsRoot, engine.sessionId), ...(name ? { name } : {}) };
  }

  /**
   * Un terminal quitte la session qu'il a créée. Sans message, sans nom et sans autre fenêtre, elle ne ferait qu'occuper une place.
   * Celle qu'une autre fenêtre a créée ou montrée reste : l'app peut y garder un message commencé, que le service ne voit pas.
   * Rend `true` si elle se ferme.
   */
  leaveBlank(sessionId: string, window: string): boolean {
    const engine = this.live.find(item => item.sessionId === sessionId && !item.closing);
    const blank = engine && engine.creator === window && !engine.resumed && this.activity(engine) === "starting" && !sessionName(this.options.settings, sessionId)
      && ![...this.windows.values()].some(item => item.engine === engine.id && item !== this.windows.get(window));
    if (blank) this.close(engine);
    return !!blank;
  }

  /** Marque des sessions ouvertes et de leur activité, des rangements et des noms. Aucun journal n'est relu. */
  changes(): string {
    return createHash("sha256").update(JSON.stringify([this.sessions().map(({ id, running, closing, waiting }) => [id, running, closing, waiting]), homeStamp(this.options.settings)])).digest("hex");
  }

  /** Fermeture demandée par une page : la session est sauvegardée, jamais interrompue. */
  async closeSession(sessionId: string): Promise<void> {
    const engine = this.live.find(item => item.sessionId === sessionId);
    if (!engine) throw new Error("This session is already closed.");
    if (this.activity(engine) === "running") throw new Error("This session is running a turn. Open it and stop the turn first.");
    await this.stopSession(sessionId);
  }

  private close(engine: Engine): void { engine.closing = true; stopEngine(engine.process); this.changed(); }

  /** Arrête le moteur d'une session, qui la sauvegarde. `false` si aucun ne la sert. */
  async stopSession(sessionId: string): Promise<boolean> {
    const engine = this.live.find(item => item.sessionId === sessionId);
    if (!engine) return false;
    this.close(engine);
    await engine.exited;
    return true;
  }

  /**
   * Moteur d'attente d'une app ouverte sans projet, dans un dossier vide des réglages privés : la bienvenue, la connexion et les
   * réglages marchent avant le choix d'un dossier. Ni son dossier ni sa session ne sont proposés à la page. Il ne reprend rien :
   * une session se reprend dans son dossier, qui reste à choisir.
   */
  launchWaiting(flags: readonly string[] = [], context = this.base): Engine {
    const folder = join(this.options.settings, "sans-dossier");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return Object.assign(this.launch(folder, withoutResume(flags), context), { waiting: true as const });
  }

  /**
   * Moteur d'un bot, avec l'environnement neutre du service : il doit pouvoir repartir sans fenêtre. Il ne compte pas dans la limite
   * des sessions ouvertes. `ended` reçoit `true` si l'arrêt a été demandé par `stopSession`.
   */
  async startBot(folder: string, flags: readonly string[], ended: (requested: boolean) => void): Promise<{ id: string; stop(): Promise<void>; command(command: EngineControl, guard?: CommandGuard): Promise<EngineMessage[]> }> {
    const engine = Object.assign(this.launch(folder, flags, this.base, true), { bot: true as const });
    void engine.exited.then(() => ended(engine.closing === true));
    const timeout = setTimeout(() => this.close(engine), this.options.startMs ?? 60_000);
    try { await engine.ready; } finally { clearTimeout(timeout); }
    return { id: engine.id, stop: async () => { this.close(engine); await engine.exited; }, command: (command, guard) => engineCommand(engine.access!, command, { guard }) };
  }

  /**
   * Session ordinaire demandée par un bot, avec l'environnement neutre du service. Elle compte dans la limite, la personne la voit et peut
   * l'ouvrir. `leave` la ferme, sauf si une fenêtre l'a montrée : elle est alors à la personne. `ended` : comme `startBot`.
   */
  async startFor(request: { folder: string; resume?: string; model?: string; effort?: string; name: string }, ended: (requested: boolean) => void): Promise<BotSessionEngine> {
    const { name, resume, ...wanted } = request, folder = await resolveFolder(request.folder);
    const from = resume === undefined ? undefined : await resumePoint(folder, resume, { saved: directory => resumable(directory, true), open: id => this.serving(id) !== undefined }, this.base.environment);
    if (resume !== undefined && !from) throw new Error(`${NOTHING_SAVED}.`);
    if (from && sessionCollection(this.options.settings, from.id)) throw new Error("The person archived or deleted this session. Only they can restore it, from the session list.");
    const engine = this.engines.get(await this.start({ ...wanted, folder, ...(from ? { resume: from.id } : {}) }, undefined, true));
    if (!engine?.access || !engine.sessionId || !engine.sessionsRoot) throw new Error("The engine stopped before it was ready.");
    const { sessionId } = engine;
    // Le nom que la personne lui a donné reste.
    if (!conversationChain(engine.sessionsRoot, sessionId).some(id => sessionName(this.options.settings, id))) try { saveSessionName(this.options.settings, sessionId, name); } catch { /* Elle garde le début de sa mission pour titre. */ }
    void engine.exited.then(() => ended(engine.closing === true));
    // Un message refusé avant tout travail est noté dans son reçu, mais il a quitté la conversation.
    const kept = from?.kept === "all" && unanswered(join(engine.sessionsRoot, from.id)) ? "before" : from?.kept ?? "nothing";
    return { session: sessionId, access: engine.access, kept, leave: () => { if (engine.errand && !engine.closing) this.close(engine); return !!engine.closing; } };
  }

  /** Session à déplacer ou déplacée : son dossier, et l'environnement de la fenêtre avec les réglages du moteur qui la sert. */
  async locate(sessionId: string, window?: string): Promise<{ id: string; folder: string; environment: NodeJS.ProcessEnv }> {
    const environment = this.environment(window), engine = this.live.find(item => item.sessionId === sessionId);
    if (engine?.bot || engine?.waiting) throw new Error("This session cannot be moved.");
    if (engine) {
      // Garder l’objet local auquel sont rattachées les exclusions, pas une copie des seules variables.
      Object.assign(environment, engine.context.environment, { OCTAVE_ENV_FILE: engine.context.envFile });
      return { id: sessionId, folder: engine.folder, environment };
    }
    const { id, folder } = await knownSession(this.options.settings, sessionId, environment);
    return { id, folder, environment };
  }

  environment(window?: string): NodeJS.ProcessEnv {
    // La fenêtre a déjà résolu le chemin du fichier passé à Node, parfois depuis un autre dossier.
    const { environment, envFile } = this.context(window);
    const current = { ...environment, HARNESS_AUTH_DIR: environment.HARNESS_AUTH_DIR?.trim() || this.options.settings, OCTAVE_ENV_FILE: envFile };
    return withMovePaths(current, (paths, logs) => {
      this.protect(this.base);
      paths.add(this.options.settings);
      for (const path of this.protectedPaths) paths.add(path);
      for (const log of this.protectedLogs) logs.add(log);
      for (const engine of this.engines.values()) {
        paths.add(engine.context.envFile);
        paths.add(sessionLogRoot(engine.folder, engine.context.environment));
        if (engine.sessionsRoot) paths.add(engine.sessionsRoot);
      }
    });
  }
  defaultModel(window?: string): string {
    const { environment, envFile, flags } = this.context(window);
    return sessionDefaults({ flags: [...flags], environment, envFile, settings: this.options.settings }).model;
  }

  projectFolder(engine: string) { return this.engines.get(engine)?.folder; }

  async workflows(engine: string): Promise<unknown> {
    const current = this.engines.get(engine);
    if (!current) throw new Error("Session unavailable.");
    return conversationWorkflows(current.folder, current.sessionId, current.sessionsRoot);
  }

  /** `engine` : celui de la page qui demande. Un terminal sait déjà quelle session il montre. */
  async home(engine?: string, window?: string): Promise<LauncherHome> {
    const current = engine === undefined ? undefined : this.engines.get(engine), { environment, envFile, flags } = this.context(window);
    // Prise avant la lecture : un changement fait pendant celle-ci en demandera une autre.
    const changes = this.changes();
    return { changes, ...await readHome(this.options.settings, environment, current?.sessionId, new Set(this.openSessions().live)),
      ...(current?.waiting ? { choosing: true } : { current: current?.folder, currentSession: current?.sessionId }),
      ...this.openSessions(),
      defaults: sessionDefaults({ flags: [...flags], environment, envFile, settings: this.options.settings }) };
  }

  private openSessions(): { live: string[]; running: string[] } {
    const open = this.live.filter(item => item.access && item.sessionId && !item.waiting && !item.closing);
    return { live: open.map(item => item.sessionId!), running: open.filter(item => this.activity(item) === "running").map(item => item.sessionId!) };
  }

  /** Fenêtre de choix de dossier du système, ouverte sur le dossier et sur l'écran de la page qui la demande. */
  pickFolder(engine: string, signal?: AbortSignal, window?: string): Promise<string | undefined> {
    // Une fenêtre ouverte pendant l'arrêt retiendrait le serveur jusqu'à son délai.
    if (this.stopping) return Promise.reject(new Error("The launcher is shutting down."));
    const current = this.engines.get(engine);
    // Le service a pu démarrer sans écran, ou sur un autre : celui de la fenêtre fait foi.
    const { environment } = this.context(window), pick = (from: NodeJS.ProcessEnv, display: boolean) =>
      Object.fromEntries(Object.entries(from).filter(([name]) => DISPLAY_VARIABLES.includes(name) === display));
    return this.picker.pick(current?.waiting ? undefined : current?.folder, signal, { ...pick(process.env, false), ...pick(environment, true) });
  }

  async rename(sessionId: string, name: string, window?: string): Promise<void> {
    const { settings } = this.options, { environment } = this.context(window);
    if (!this.serving(sessionId)) await knownSession(settings, sessionId, environment);
    saveSessionName(settings, sessionId, name);
  }

  manageSessions(action: SessionAction, ids: string[], window?: string): Promise<void> {
    return manageSessions(this.options.settings, action, ids, this.context(window).environment);
  }

  async journal(sessionId: string, window?: string): Promise<unknown> {
    const journal = await readJournal(this.options.settings, sessionId, this.context(window).environment);
    return { ...journal, continuation: continuation(journal) };
  }

  /** Après une mise à jour : retrouver le fil, sans passer par --resume (ni réveil, ni nouvelle branche). */
  async restoreView(window: string, id: string, folder?: string): Promise<{ engine: string; address?: string } | undefined> {
    this.checkSandbox(window);
    const { environment } = this.context(window);
    const row = await knownSession(this.options.settings, id, environment).catch(() => undefined);
    if (!row || folder && row.folder !== await resolveFolder(folder) || sessionCollection(this.options.settings, id)) return;
    const live = this.serving(id);
    if (live && !live.closing && !live.bot && !live.errand && live.folder === row.folder) {
      await live.ready;
      this.opened(live.id, window);
      return { engine: live.id };
    }
    const engine = await this.anchor(window);
    this.view = id;
    return { engine, address: `/sessions/${id}?moteur=${engine}` };
  }

  async anchor(window?: string): Promise<string> {
    const context = this.context(window);
    const engine = this.live.find(item => item.waiting && !item.closing && item.settings === launchSettings(context)) ?? this.launchWaiting(context.flags, context);
    await engine.ready;
    return engine.id;
  }

  async start(request: { folder: string; resume?: string; continuation?: string; here?: true; model?: string; effort?: string }, window?: string, errand = false): Promise<string> {
    const folder = await resolveFolder(request.folder), context = this.context(window);
    this.checkSandbox(window);
    // Les nouvelles sessions d'une fenêtre reprennent ses options de délégation et de compaction, pas sa reprise.
    const flags = choiceFlags(withoutResume(context.flags), request);
    if (request.resume !== undefined) {
      // La reprise ne vise qu'une session connue de ce dossier : l'identifiant ne sert de chemin qu'une fois sa forme vérifiée.
      if (!SESSION_ID.test(request.resume)) throw new Error("Unknown session in this folder.");
      const directory = join(sessionLogRoot(folder, context.environment), request.resume);
      const attachment = readAttachment(directory);
      if (attachment && (attachment.folder !== folder || attachment.tip !== request.resume)) throw new Error("Unknown session in this folder.");
      const here = request.here || attachment !== undefined;
      if (here ? !resumable(directory, errand) : !await folderSession(folder, request.resume, context.environment)) throw new Error("Unknown session in this folder.");
      if (readMoved(directory, true)) throw new Error("This session has moved. Open it at its destination instead.");
      if (request.continuation && request.continuation !== "review") {
        const point = await resumePoint(folder, request.resume, { saved: resumable, open: id => !!this.serving(id) }, context.environment);
        const journal = await readJournal(this.options.settings, request.resume, context.environment);
        if (here || journal.session.folder !== folder || point?.id !== request.resume || point.kept !== "all"
          || continuation(journal) !== request.continuation || this.serving(request.resume) || readMoved(directory, true))
          throw new Error("This thread changed or is already open. Check the latest session before sending.");
      }
      // Une session servie ou reprise par un moteur vivant de ce lanceur, même encore en démarrage, s'ouvre telle quelle :
      // deux moteurs ne reprennent jamais la même. La recherche et le lancement se suivent sans attente entre eux.
      // Celle qui se ferme finit d'abord sa sauvegarde.
      for (let running = this.serving(request.resume); running; running = this.serving(request.resume)) {
        if (!running.closing) { await running.ready; return running.id; }
        await running.exited;
      }
      if (sessionCollection(this.options.settings, request.resume)) throw new Error("Restore this session before resuming it.");
      // Un moteur vivant peut ne rien avoir sauvegardé. Après sa fermeture, revérifier avant tout lancement.
      if (!resumable(directory, errand)) throw new Error(`${NOTHING_SAVED}.`);
      flags.push("--resume", request.resume);
      if (here) flags.push("--here");
    }
    const max = this.options.max ?? MAX_ENGINES;
    if ([...this.engines.values()].filter(item => item.id !== "principal" && !item.bot).length >= max)
      throw new Error(`Octave already has ${max} sessions open. Close one from the session list, or run octave service stop SESSION.`);
    const engine = Object.assign(this.launch(folder, flags, context, errand, request.continuation), window === undefined ? {} : { creator: window }, errand ? { errand: true as const } : {});
    const timeout = setTimeout(() => this.close(engine), this.options.startMs ?? 60_000);
    try { await engine.ready; } finally { clearTimeout(timeout); }
    this.remember(folder);
    return engine.id;
  }

  /** Arrête tous les moteurs et attend leur sortie. */
  async stop(signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
    this.stopping = true;
    this.picker.close();
    const running = [...this.engines.values()].filter(engine => engine.process.exitCode === null && engine.process.signalCode === null);
    for (const engine of running) stopEngine(engine.process, signal);
    await Promise.all(running.map(engine => engine.exited));
  }

  /** Dernier recours : tue les moteurs restants sans attendre leur sauvegarde. Rend leur nombre. */
  kill(): number {
    this.stopping = true;
    const left = this.live;
    for (const engine of left) stopEngine(engine.process, "SIGKILL");
    return left.length;
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.send || !process.connected) throw new Error("This launcher is internal to Electron. Use npm run gui or octave --gui.");
    const { runWindow } = await import("./window.ts");
    const { unitCommand, unitLauncher, userUnits } = await import("./boot-unit.ts");
    process.exitCode = await runWindow({ ...parseGuiArgs(process.argv.slice(2)),
      launch: unitLauncher(userUnits(), unitCommand({ home: HOME, node: process.execPath, environment: process.env, directory: serviceDirectory() })) });
  } catch (error) {
    process.stderr.write(`[error] ${error instanceof Error ? error.message : "Could not launch the interface."}\n`);
    process.exitCode = 1;
  }
}
