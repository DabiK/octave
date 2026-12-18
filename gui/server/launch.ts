// `npm run gui` : sert l'interface sur 127.0.0.1, lance le moteur détaché avec cette origine autorisée, puis ouvre la page.
// Le moteur garde tous ses contrôles (Host, Origin, jeton) : la page s'y connecte directement, sans relais.
// Depuis l'accueil, la page peut demander un moteur dans un autre dossier : le lanceur les supervise tous et les arrête avec lui.
import { readWorkflows } from "./workflows.ts";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { modelAuthDirectory } from "../../src/model-auth.ts";
import { EFFORT_LEVELS } from "../../src/models.ts";
import { SESSION_ID, folderSessions, readHome, readJournal, rememberFolder, resolveFolder, sessionDefaults } from "./home.ts";
import { createFolderPicker } from "./pick-folder.ts";
import type { FolderPicker } from "./pick-folder.ts";
import { startGuiServer } from "./static.ts";
import type { EngineAccess, Supervisor } from "./static.ts";

const usage = `Usage : npm run gui -- [--port N] [--no-open] [--link-json] [options du moteur]
  --port N    Port local de l’interface (défaut : un port libre)
  --no-open   Afficher le lien au lieu d’ouvrir le navigateur
  --link-json Pour un programme : chaque lien sur une ligne JSON {"link": …} de la sortie standard, le reste sur la sortie d’erreur ;
              le lanceur s’arrête quand son entrée standard se ferme (l’app de bureau, desktop/)
  Options transmises au moteur : --resume [id], --compaction on|off, --subagents on|off, --max-depth 1|2, --model fournisseur/modèle, --effort niveau
  OCTAVE_WIDGETS=off : moteurs sans widgets de l'agent (actifs par défaut)`;

export function parseGuiArgs(args: string[]): { port?: number; open: boolean; linkJson: boolean; engine: string[] } {
  const engine: string[] = [];
  let port: number | undefined, open = true, linkJson = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--no-open") open = false;
    else if (arg === "--link-json") linkJson = true;
    else if (arg === "--port") {
      const value = args[++index];
      if (port !== undefined || !value || !/^\d+$/.test(value) || Number(value) > 65535) throw new Error(usage);
      port = Number(value);
    } else if (arg === "--serve" || arg === "--allow-origin" || arg === "--widgets" || arg === "--chat" || arg === "--attach") throw new Error(usage);
    else engine.push(arg);
  }
  return { port, open, linkJson, engine };
}

/** Arguments d'un moteur du lanceur : la page s'y branche, il a donc les widgets de l'agent, que `OCTAVE_WIDGETS=off` coupe. */
export function engineArgs(envFile: string, cli: string, origins: readonly string[], flags: readonly string[]): string[] {
  return [`--env-file-if-exists=${envFile}`, cli, "--serve", "--widgets", "on", ...origins.flatMap(origin => ["--allow-origin", origin]), ...flags];
}

/** Lit l'adresse et le jeton publiés par le moteur. Le fichier est privé (0600) et n'est lu que par le même utilisateur. */
export function readEngineAccess(path: string): EngineAccess {
  const info = JSON.parse(readFileSync(path, "utf8")) as Partial<EngineAccess> | null;
  if (typeof info?.url !== "string" || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(info.url) || typeof info.token !== "string" || !/^[0-9a-f]{64}$/.test(info.token))
    throw new Error("Fichier engine.json invalide.");
  return { url: info.url, token: info.token };
}

function openBrowser(url: string): Promise<boolean> {
  const [command, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  return new Promise(done => {
    try {
      const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
      child.once("error", () => done(false));
      child.once("spawn", () => { child.unref(); done(true); });
    } catch { done(false); }
  });
}

/**
 * Seul le premier lien s’ouvre automatiquement. Entrée laisse le choix du navigateur.
 * `json` (--link-json) : chaque lien part tel quel sur une ligne JSON, pour le programme qui ouvre la page à notre place.
 */
export function createLinkOffer(auto: boolean | "json", say: (line: string) => void, open = openBrowser) {
  return async (link: string) => {
    if (auto === "json") { say(JSON.stringify({ link })); return; }
    const launch = auto;
    auto = false;
    if (launch && await open(link)) say(`Interface ouverte dans le navigateur · ${link.split("#")[0]}`);
    else say(`Ouvrez ce lien (valable une fois, dix minutes) :\n${link}`);
  };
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
interface Engine { id: string; folder: string; process: ChildProcess; access?: EngineAccess; sessionId?: string; sessionsRoot?: string; resumed?: string; ready: Promise<EngineAccess>; exited: Promise<number> }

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
    if (request.model !== undefined || request.effort !== undefined) throw new Error("Une session reprise garde son modèle et son effort.");
    return without(["--model", "--effort"]);
  }
  if (request.model === undefined && request.effort === undefined) return flags;
  if (request.model !== undefined && !MODEL_ID.test(request.model)) throw new Error("Modèle invalide.");
  if (request.effort !== undefined && !EFFORT_LEVELS.some(level => level === request.effort)) throw new Error("Effort invalide.");
  return [...without([...(request.model !== undefined ? ["--model"] : []), ...(request.effort !== undefined ? ["--effort"] : [])]),
    ...(request.model !== undefined ? ["--model", request.model] : []), ...(request.effort !== undefined ? ["--effort", request.effort] : [])];
}

/**
 * Moteurs lancés par l'interface : un par dossier ou reprise demandée. Chaque moteur reçoit les origines de l'interface
 * et le fichier `.env.local` d'Octave, jamais celui du projet ouvert : celui que nomme OCTAVE_ENV_FILE (la commande `octave`
 * le pose), sinon celui du dossier d'où le lanceur est parti (`npm run gui`, depuis le dépôt).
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
    return this.engines.get("principal")?.access ?? [...this.engines.values()].find(item => item.access)?.access;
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
    if (this.stopping) throw new Error("Lanceur en cours d’arrêt.");
    const id = this.engines.size ? `m${++this.sequence}` : "principal";
    const child = spawn(process.execPath, engineArgs(this.envFile, this.cli, this.options.origins, flags),
    { cwd: folder, stdio: ["ignore", "pipe", "pipe"], env: this.options.environment ?? process.env });
    // Les erreurs du moteur restent au terminal ; la dernière explique à la page un démarrage refusé.
    let reason: string | undefined;
    createInterface({ input: child.stderr! }).on("line", line => {
      process.stderr.write(`${line}\n`);
      const error = /^\[erreur\] (.+)$/.exec(line)?.[1];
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
    void exited.then(() => { rejectReady(new Error(reason ? `Le moteur s’est arrêté : ${reason}` : "Le moteur s’est arrêté avant d’être prêt.")); if (this.engines.get(id) === engine) this.engines.delete(id); });
    createInterface({ input: child.stdout! }).on("line", line => {
      if (id === "principal") this.options.say?.(line);
      const path = /^Fichier de connexion : (.+)$/.exec(line)?.[1];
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
        engine.access = { ...access, id, sessionId: engine.sessionId };
        resolveReady(engine.access);
      }
      catch { rejectReady(new Error("Fichier de connexion du moteur illisible.")); child.kill("SIGTERM"); }
    });
    return engine;
  }

  async workflows(engine: string): Promise<unknown> {
    const current = this.engines.get(engine);
    if (!current) throw new Error("Session indisponible.");
    return conversationWorkflows(current.folder, current.sessionId, current.sessionsRoot);
  }

  async home(engine: string): Promise<unknown> {
    const current = this.engines.get(engine);
    return { ...await readHome(this.options.settings, this.options.environment), current: current?.folder, currentSession: current?.sessionId,
      live: [...this.engines.values()].filter(item => item.access && item.sessionId).map(item => item.sessionId),
      defaults: sessionDefaults({ flags: this.options.flags, environment: this.options.environment, envFile: this.envFile, settings: this.options.settings }) };
  }

  /** Fenêtre de choix de dossier du système, ouverte sur le dossier de la page qui la demande. */
  pickFolder(engine: string, signal?: AbortSignal): Promise<string | undefined> {
    // Une fenêtre ouverte pendant l'arrêt retiendrait le serveur jusqu'à son délai.
    if (this.stopping) return Promise.reject(new Error("Lanceur en cours d’arrêt."));
    return this.picker.pick(this.engines.get(engine)?.folder, signal);
  }

  journal(sessionId: string): Promise<unknown> { return readJournal(this.options.settings, sessionId, this.options.environment); }

  async start(request: { folder: string; resume?: string; model?: string; effort?: string }): Promise<string> {
    const folder = await resolveFolder(request.folder);
    const flags = choiceFlags([...(this.options.flags ?? [])], request);
    if (request.resume !== undefined) {
      // La reprise ne vise qu'une session connue de ce dossier : l'identifiant ne sert jamais de chemin.
      if (!SESSION_ID.test(request.resume) || !(await folderSessions(folder, this.options.environment)).sessions.some(item => item.id === request.resume))
        throw new Error("Session inconnue dans ce dossier.");
      // Une session servie ou reprise par un moteur vivant de ce lanceur, même encore en démarrage, s'ouvre telle quelle :
      // deux moteurs ne reprennent jamais la même. La recherche et le lancement se suivent sans attente entre eux.
      const running = this.serving(request.resume);
      if (running) { await running.ready; return running.id; }
      flags.push("--resume", request.resume);
    }
    const max = this.options.max ?? MAX_ENGINES;
    if ([...this.engines.values()].filter(item => item.id !== "principal").length >= max)
      throw new Error(`${max} sessions déjà ouvertes par ce lanceur : relancez npm run gui pour en ouvrir d’autres.`);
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
  const options = parseGuiArgs(process.argv.slice(2));
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  if (!existsSync(`${dist}index.html`)) throw new Error("Interface non construite. Lancez npm run gui (ou npm run gui:build).");
  let engines: Engines | undefined, stopping = false;
  const server = await startGuiServer({ root: dist, port: options.port, engine: id => engines?.access(id),
    engineForSession: session => engines?.engineForSession(session), supervisor: {
    home: engine => engines!.home(engine), workflows: engine => engines!.workflows(engine), start: request => engines!.start(request), journal: id => engines!.journal(id),
    pickFolder: (engine, signal) => engines!.pickFolder(engine, signal) } });
  // Avec --link-json, la sortie standard ne porte que les liens : les lignes pour la personne passent par la sortie d’erreur.
  const say = (text: string) => (options.linkJson ? process.stderr : process.stdout).write(`${text}\n`);
  // Les nouvelles sessions reprennent les options de délégation et de compaction, pas une reprise.
  const flags = options.engine.filter((arg, index, all) => arg !== "--resume" && !(all[index - 1] === "--resume" && !arg.startsWith("--")));
  // OCTAVE_ENV_FILE (commande octave, app de bureau) : les clés du dépôt, même quand le lanceur tourne dans un autre projet.
  engines = new Engines({ origins: server.origins, settings: modelAuthDirectory(), flags, say, envFile: process.env.OCTAVE_ENV_FILE?.trim() || undefined });
  const present = options.linkJson ? createLinkOffer("json", line => process.stdout.write(`${line}\n`)) : createLinkOffer(options.open, say);
  const offer = () => present(server.mintLink(engines!.access()?.id ?? "principal"));
  try {
    const first = engines.launch(process.cwd(), options.engine);
    const stop = (signal: NodeJS.Signals) => { stopping = true; void engines!.stop(signal); };
    process.on("SIGINT", () => stop("SIGINT"));
    process.on("SIGTERM", () => stop("SIGTERM"));
    process.on("SIGHUP", () => stop("SIGTERM"));
    // Le programme qui lit les liens garde l’entrée standard ouverte : s’il disparaît, même tué, le lanceur arrête ses moteurs.
    if (options.linkJson) {
      process.stdin.once("end", () => stop("SIGTERM")).resume();
      process.stdout.on("error", () => stop("SIGTERM"));
    }
    void first.ready.then(() => {
      try { rememberFolder(modelAuthDirectory(), process.cwd()); } catch { /* Dossier des réglages indisponible : pas d'historique. */ }
      void offer();
      if (process.stdin.isTTY) {
        say("Entrée : lien pour un autre navigateur · Ctrl+C : arrêter les moteurs et l’interface.");
        createInterface({ input: process.stdin }).on("line", () => { if (!stopping) void offer(); });
      }
    }, error => { say(error instanceof Error ? error.message : "Moteur indisponible."); });
    // Chaque moteur a sa propre durée de vie. Le serveur reste joignable tant qu’il en reste un.
    let code = await first.exited;
    while (engines.first) code = await engines.first.exited;
    return stopping && (code === 130 || code === 143) ? 0 : code;
  } finally {
    await engines.stop();
    await server.close();
    process.stdin.pause();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) {
    process.stderr.write(`[erreur] ${error instanceof Error ? error.message : "Lancement de l’interface impossible."}\n`);
    process.exitCode = 1;
  }
}
