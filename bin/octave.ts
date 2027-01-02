// Commande `octave`, écrite par scripts/install.sh : terminal, app, service d'arrière-plan, déplacement d'une session, mise à jour ou bilan, depuis n'importe quel dossier.
// Le script installé fige Node et le dépôt ; ici, tout chemin vient de l'emplacement de ce fichier, jamais du PATH.
// Le processus devient ensuite la commande lancée (execve) : Ctrl+C, signaux et code de sortie vont directement à elle.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removedGuiOption } from "../desktop/rules.mjs";
import { windowAvailable } from "../desktop/state.mjs";
import { CONNECTORS } from "../src/connectors/index.ts";
import { bundleOf } from "./bundle.ts";
import { ensurePage } from "./page.ts";
import { SKIP_LIST, SKIP_OPTIONS, internalOption, rememberedSkip } from "./prepare.ts";
import { UpdateIncomplete, UpdateRefusal, shellQuote, updateOctave, withNodeFallback } from "./update.ts";
import type { UpdateOptions } from "./update.ts";

export const usage = `Usage: octave [--gui [options] | bot | plugins | move | service | update | doctor | --help | engine options]
  octave [options]          Open the terminal chat in the current directory. Its sessions are shared with the desktop
                            app and keep running after you leave. /sessions lists, opens and manages them
                            F1 or /help: commands. Ctrl+D on empty input: detach. Ctrl+C: interrupt the turn.
      --resume [id] [--here], --compaction on|off, --subagents on|off, --max-depth 1|2,
      --model provider/model, --effort level
  octave --attach [DIR]     Join a running engine (session log directory, latest here by default).
                            With redirected input or output, send one line at a time instead of opening the TUI.
  octave --sessions         List local logs, including sessions without a saved state
  octave --session UUID [--worker NAME] [--tail N]   Inspect a local log as JSON without resuming
  octave --chat             Chat in this process only, without the background service (same as npm run chat)
  octave --chat --chatgpt   Same, using only ChatGPT accounts (same as npm run chatgpt)
  octave --gui [options]    Open the Octave desktop app with the first session in the current directory
      --port N, --resume [id] [--here], --compaction on|off, --subagents on|off, --max-depth 1|2,
      --model provider/model, --effort level (same options as npm run gui)
                            Closing the window keeps its sessions open in the background
  octave plugins            List your plugins and their state
      add SERVER            Add a web address, an npx, uvx or docker command, or an mcp.json file
      remove ID             Disconnect a plugin and delete its settings
      list, ID tools, ID TOOL   Call tools from a script. See octave plugins --help
  octave bot                List your bots, their state and what waits for you
      create NAME           Create a bot and start it. Options: --folder PATH, --model provider/model, --effort level
      open NAME             Talk to it in this terminal. /bots does the same from any session
      start, stop NAME      A stopped bot keeps its memory and wakes up for nothing
      connect NAME [APP]    Talk to it from ${CONNECTORS.map(({ label }) => label).join(" or ")}. Shows the steps, then a code to link your account
      disconnect NAME [APP]
      remove NAME [--yes]   Delete it with its conversation, memory and goals
  octave move HOST [SESSION]   Move the latest saved session of this folder, or SESSION, to a server
                            HOST is an alias from ~/.ssh/config. Octave must be installed there.
      --to FOLDER           Folder on the server (default: the project name, in the home folder)
      --with PATH           Also send this ignored file or folder. Repeat for several
      --yes                 Move without asking
  octave service            Show the background service and its open sessions
      stop [SESSION] [--force]   Save and close one session or all of them, then stop the service
      start, restart [--force]   Start it without a window, or restart it after an update
      enable, disable       Start it automatically or not: at login on macOS or Windows, at boot on Linux with
                            its open sessions (off by default)
      kill                  Last resort: end it now without saving
      --force interrupts running turns
  octave update             Fast-forward main, run npm ci, install missing components and report status
  octave doctor             Check which components are ready or missing without installing anything
      --skip-gondolin, --skip-chromium, --skip-desktop    Skip the Gondolin microVM, Playwright Chromium
      or the desktop app
  octave --help             Show this help
Other arguments go directly to the engine (src/cli.ts), e.g. octave --chat --resume, octave --sessions, octave "request".
Octave reads keys only from its own .env.local file. The --chatgpt option skips API keys.`;

export type OctaveCommand =
  | { kind: "help" }
  | { kind: "update"; skip: string[] }
  | { kind: "doctor"; skip: string[] }
  | { kind: "move"; args: string[] }
  | { kind: "service"; args: string[]; action: ServiceCommand["action"] }
  | { kind: "bot"; args: string[] }
  | { kind: "plugins"; args: string[] }
  | { kind: "gui"; args: string[] }
  | { kind: "chat"; args: string[] }
  | { kind: "cli"; args: string[] };

export class UsageError extends Error {}

export interface ServiceCommand { action: "status" | "start" | "stop" | "restart" | "kill" | "enable" | "disable"; /** Début de l'identifiant d'une session. */ session?: string; force: boolean }

/** Lit les arguments de `octave service`. Un mot inconnu est refusé : il ne doit jamais partir au moteur comme une demande. */
export function parseServiceArgs(args: readonly string[]): ServiceCommand {
  const [action = "status", ...rest] = args, force = rest.includes("--force"), names = rest.filter(arg => arg !== "--force");
  if (action !== "status" && action !== "start" && action !== "stop" && action !== "restart" && action !== "kill" && action !== "enable" && action !== "disable")
    throw new UsageError(`Unknown command "octave service ${action}".`);
  if (force && action !== "stop" && action !== "restart" || rest.length - names.length > 1) throw new UsageError(`octave service ${action} does not accept these options.`);
  const [session, ...extra] = names;
  if (extra.length || session !== undefined && (action !== "stop" || !/^[0-9a-f][0-9a-f-]{3,35}$/.test(session)))
    throw new UsageError(action === "stop" ? "octave service stop accepts one session ID, at least its first 4 characters." : `octave service ${action} takes no argument.`);
  return { action, force, ...(session === undefined ? {} : { session }) };
}

export interface BotCommand { action: "list" | "create" | "open" | "start" | "stop" | "remove" | "connect" | "disconnect"; /** Nom ou identifiant. */ name?: string; folder?: string; model?: string; effort?: string; yes: boolean }

/** Lit les arguments de `octave bot`. Un nom en plusieurs mots se passe de guillemets. Rien d'inconnu ne part au moteur. */
export function parseBotArgs(args: readonly string[]): BotCommand {
  const [action = "list", ...rest] = args, words: string[] = [], command: BotCommand = { action: "list", yes: false };
  if (action !== "list" && action !== "create" && action !== "open" && action !== "start" && action !== "stop" && action !== "remove" && action !== "connect" && action !== "disconnect") throw new UsageError(`Unknown command "octave bot ${action}".`);
  command.action = action;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;
    if (action === "create" && (arg === "--folder" || arg === "--model" || arg === "--effort")) {
      const value = rest[++index], name = arg.slice(2) as "folder" | "model" | "effort";
      if (!value || value.startsWith("--") || command[name] !== undefined) throw new UsageError(`${arg} expects one value.`);
      command[name] = value;
    } else if (action === "remove" && arg === "--yes") command.yes = true;
    else if (arg.startsWith("-")) throw new UsageError(`octave bot ${action} does not accept ${arg}.`);
    else words.push(arg);
  }
  const name = words.join(" ").trim();
  if (action === "list" ? name : !name) throw new UsageError(action === "list" ? "octave bot list takes no argument." : `octave bot ${action} expects the name of a bot.`);
  return { ...command, ...(name ? { name } : {}) };
}

/** Options d'une session, chacune avec sa valeur. Le moteur les vérifie. */
const SESSION_OPTIONS = ["--model", "--effort", "--compaction", "--subagents", "--max-depth", "--model-retries", "--model-retry-max-wait"];
/** Rien que des options de session, donc aucune demande : la personne veut l'écran. */
function sessionOptions(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index++) {
    const value = args[index + 1], given = value !== undefined && !value.startsWith("--");
    if (args[index] === "--resume") { if (given) index++; }
    else if (args[index] === "--here" && args.includes("--resume")) continue;
    else if (SESSION_OPTIONS.includes(args[index]!) && given) index++;
    else return false;
  }
  return true;
}

export interface MoveCommand { host: string; /** Début de l'identifiant d'une session. */ session?: string; to?: string; with: string[]; yes: boolean }

/** Lit les arguments de `octave move`. Comme pour le service, rien d'inconnu ne part au moteur. */
export function parseMoveArgs(args: readonly string[]): MoveCommand {
  const names: string[] = [], command: Omit<MoveCommand, "host"> = { with: [], yes: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--yes") command.yes = true;
    else if (arg === "--to" || arg === "--with") {
      const value = args[++index];
      if (!value || value.startsWith("--") || arg === "--to" && command.to !== undefined) throw new UsageError(`${arg} expects one path.`);
      if (arg === "--to") command.to = value; else command.with.push(value);
    } else if (arg.startsWith("-")) throw new UsageError(`Unknown option "${arg}". octave move accepts --to, --with and --yes.`);
    else names.push(arg);
  }
  const [host, session, ...extra] = names;
  if (!host || extra.length) throw new UsageError("octave move expects a server, then an optional session ID.");
  if (session !== undefined && !/^[0-9a-f][0-9a-f-]{3,35}$/.test(session)) throw new UsageError(`"${session}" is not a session ID. Give at least its first 4 characters.`);
  return { host, ...(session === undefined ? {} : { session }), ...command };
}

/** Lit les arguments de `octave`. `--gui` peut venir n'importe où (`octave --resume --gui`) ; le reste va au lanceur ou au moteur. */
export function parseOctaveArgs(args: readonly string[]): OctaveCommand {
  if (sessionOptions(args)) return { kind: "chat", args: [...args] };
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { kind: "help" };
  if (args[0] === "update" || args[0] === "doctor") {
    const kind = args[0], skip = args.slice(1).map(internalOption), unknown = skip.find(arg => !(SKIP_OPTIONS as readonly string[]).includes(arg));
    if (unknown !== undefined) throw new UsageError(`Unknown option "${unknown}". octave ${kind} only accepts ${SKIP_LIST}.`);
    return { kind, skip };
  }
  if (args[0] === "plugins") return { kind: "plugins", args: args.slice(1) };
  if (args[0] === "service") return { kind: "service", args: args.slice(1), action: parseServiceArgs(args.slice(1)).action };
  // Au pluriel aussi : le mot partirait sinon au modèle comme une demande.
  if (args[0] === "bot" || args[0] === "bots") { parseBotArgs(args.slice(1)); return { kind: "bot", args: args.slice(1) }; }
  if (args[0] === "move") {
    // `--receive` est la moitié qui tourne sur le serveur : src/move/receive.ts la lit.
    if (args[1] !== "--receive") parseMoveArgs(args.slice(1));
    return { kind: "move", args: args.slice(1) };
  }
  const gui = args.filter(arg => arg === "--gui").length;
  if (gui > 1) throw new UsageError("Use --gui only once.");
  const removed = args.find(removedGuiOption);
  if (removed) throw new UsageError(`${removed} is no longer available. Run octave --gui to open the Electron window.`);
  if (gui === 1) return { kind: "gui", args: args.filter(arg => arg !== "--gui") };
  return { kind: "cli", args: [...args] };
}

export interface Launch { file: string; args: string[]; env: NodeJS.ProcessEnv }

/**
 * Ligne de commande d'une commande lancée : le chat local et le moteur reçoivent `.env.local` d'Octave par --env-file-if-exists,
 * l'app et l'écran du service par OCTAVE_ENV_FILE (le service le passe à chacun de ses moteurs). `--chatgpt` n'en lit aucun, comme npm run chatgpt.
 * L'interface s'ouvre dans la fenêtre par desktop/start.mjs, qui démarre le lanceur interne.
 * Le Node figé complète le PATH, en dernier : les outils `#!/usr/bin/env node` de l'agent le trouvent sans masquer celui du projet.
 */
export function launchFor(command: Extract<OctaveCommand, { kind: "gui" | "chat" | "cli" }>, home: string, node: string, environment: NodeJS.ProcessEnv): Launch {
  const envFile = join(home, ".env.local");
  const env: NodeJS.ProcessEnv = { ...withNodeFallback(node, environment), OCTAVE_HOME: home, OCTAVE_NODE: node };
  if (command.kind !== "cli") {
    return { file: node, args: [join(home, command.kind === "gui" ? "desktop/start.mjs" : "bin/chat.ts"), ...command.args], env: { ...env, OCTAVE_ENV_FILE: envFile } };
  }
  const keys = command.args.includes("--chatgpt") ? [] : [`--env-file-if-exists=${envFile}`];
  return { file: node, args: [...keys, join(home, "src/cli.ts"), ...command.args], env };
}

export type WindowState = "ready" | "missing" | "skipped" | "headless";

/**
 * La fenêtre d'octave --gui : écartée par l'installation (--sans-bureau), impossible sans affichage graphique sous Linux
 * (session SSH, serveur), prête si elle s'ouvre sans rien télécharger, sinon absente.
 */
export function windowState(home: string, platform: string, environment: NodeJS.ProcessEnv): WindowState {
  if (rememberedSkip(home).includes("--sans-bureau")) return "skipped";
  if (platform === "linux" && !environment.DISPLAY && !environment.WAYLAND_DISPLAY) return "headless";
  return windowAvailable(join(home, "desktop"), platform) ? "ready" : "missing";
}

export interface OctaveRuntime {
  home: string;
  node: string;
  environment: NodeJS.ProcessEnv;
  say(line: string): void;
  ensurePage(home: string, say: (line: string) => void, node: string): unknown;
  update(options: UpdateOptions): void;
  window(home: string): WindowState;
  /** L'entrée et la sortie sont un terminal. Sinon, chaque ligne reçue est un message du chat local. */ terminal: boolean;
  /** Remplace le processus par la commande ; ne revient pas. */
  handOver(launch: Launch): void;
}

/** Seule la fenêtre Electron a besoin de la page construite. Le service la sert, mais démarre sans elle là où la fenêtre ne s'ouvre pas. */
export function runOctave(args: readonly string[], runtime: OctaveRuntime): number {
  const command = parseOctaveArgs(args);
  const { home, node, environment, say } = runtime;
  if (command.kind === "help") { say(usage); return 0; }
  if (command.kind === "update") { runtime.update({ home, node, environment, say, skip: command.skip }); return 0; }
  if (command.kind === "doctor") {
    // Le bilan seul : bin/prepare.ts --bilan ne charge Gondolin qu'après avoir vérifié les dépendances.
    runtime.handOver({ file: node, args: [join(home, "bin/prepare.ts"), "--bilan", ...command.skip],
      env: { ...withNodeFallback(node, environment), OCTAVE_HOME: home, OCTAVE_NODE: node } });
    return 0;
  }
  if (command.kind === "move") {
    // Seul le serveur lit ses clés, pour dire si le modèle de la session y est connecté.
    const file = join(home, ".env.local"), keys = command.args[0] === "--receive" && existsSync(file) ? [`--env-file-if-exists=${file}`] : [];
    runtime.handOver({ file: node, args: [...keys, join(home, "bin/move.ts"), ...command.args],
      env: { ...withNodeFallback(node, environment), OCTAVE_HOME: home, OCTAVE_NODE: node } });
    return 0;
  }
  if (command.kind === "service") {
    if ((command.action === "start" || command.action === "restart") && runtime.window(home) === "ready") runtime.ensurePage(home, say, node);
    runtime.handOver({ file: node, args: [join(home, "bin/service.ts"), ...command.args], env: environment });
    return 0;
  }
  if (command.kind === "plugins") {
    runtime.handOver({ file: node, args: [join(home, "bin/plugins.ts"), ...command.args], env: environment });
    return 0;
  }
  if (command.kind === "bot") {
    // Le même environnement que l'écran : `octave bot open` le devient.
    const { env } = launchFor({ kind: "chat", args: [] }, home, node, environment);
    runtime.handOver({ file: node, args: [join(home, "bin/bot.ts"), ...command.args], env });
    return 0;
  }
  if (command.kind === "gui") {
    const window = runtime.window(home);
    if (window !== "ready") {
      say(window === "headless"
        ? "Electron requires a graphical display (DISPLAY or WAYLAND_DISPLAY). Run octave to use the terminal."
        : `Electron window ${window === "skipped" ? "disabled" : "missing"}. ${bundleOf(home) ? "Run the Octave installer again" : `Rerun ${shellQuote(home)}/scripts/${process.platform === "win32" ? "install.ps1" : "install.sh"}`} without --skip-desktop.`);
      return 1;
    }
    runtime.ensurePage(home, say, node);
  }
  const piped = command.kind === "chat" && !runtime.terminal;
  runtime.handOver(launchFor(piped ? { kind: "cli", args: ["--chat", ...command.args] } : command, home, node, environment));
  return 0;
}

const say = (line: string) => { writeSync(1, `${line}\n`); };

function handOver(launch: Launch): never {
  if (process.platform === "win32") {
    // Pas d'execve sous Windows. Console partagée : l'enfant reçoit Ctrl+C directement.
    const child = spawnSync(launch.file, launch.args, { env: launch.env, stdio: "inherit" });
    if (child.error) throw child.error;
    process.exit(child.status ?? (child.signal === "SIGINT" ? 130 : 1));
  }
  if (typeof process.execve !== "function") throw new Error("This version of Node.js lacks process.execve. Install Node.js 24 or later and rerun scripts/install.sh.");
  return process.execve(launch.file, [launch.file, ...launch.args], launch.env);
}

// Chemins réels : Node résout les liens symboliques dans import.meta.url, pas dans argv.
if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const home = dirname(import.meta.dirname);
  try {
    process.exitCode = runOctave(process.argv.slice(2), { home, node: process.execPath, environment: process.env, say, ensurePage, update: updateOctave,
      window: home => windowState(home, process.platform, process.env), terminal: !!(process.stdin.isTTY && process.stdout.isTTY), handOver });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Command failed.";
    writeSync(2, error instanceof UsageError ? `[error] ${message}\n${usage}\n` : error instanceof UpdateRefusal || error instanceof UpdateIncomplete ? `${message}\n` : `[error] ${message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
