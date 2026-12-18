// Commande `octave`, écrite par scripts/install.sh : chat, interface web, mise à jour ou bilan, depuis n'importe quel dossier.
// Le script installé fige Node et le dépôt ; ici, tout chemin vient de l'emplacement de ce fichier, jamais du PATH.
// Le processus devient ensuite la commande lancée (execve) : Ctrl+C, signaux et code de sortie vont directement à elle.
import { realpathSync, writeSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { windowAvailable } from "../desktop/state.mjs";
import { ensurePage } from "./page.ts";
import { SKIP_LIST, SKIP_OPTIONS, rememberedSkip } from "./prepare.ts";
import { UpdateIncomplete, UpdateRefusal, shellQuote, updateOctave, withNodeFallback } from "./update.ts";
import type { UpdateOptions } from "./update.ts";

export const usage = `Usage : octave [--gui [options] | update | doctor | --help | options du moteur]
  octave                    Chat dans le terminal (comme npm run chat), dans le dossier courant
  octave --chat --chatgpt   Chat avec les seules connexions ChatGPT (comme npm run chatgpt)
  octave --gui [options]    Interface dans la fenêtre Octave (app de bureau) ; la première session travaille dans le dossier courant
      --navigateur : dans le navigateur plutôt que la fenêtre ; --no-open : afficher le lien, pour un navigateur
      --port N, --resume [id], --compaction on|off, --subagents on|off, --max-depth 1|2,
      --model fournisseur/modèle, --effort niveau : options de npm run gui
  octave update             Avancer main sur sa branche distante, puis npm ci, préparer ce qui manque et afficher le bilan
  octave doctor             Bilan : ce qui est prêt et ce qui manque, sans rien installer
      --sans-gondolin, --sans-chromium, --sans-bureau : laisser de côté la micro-VM Gondolin, le Chromium de Playwright
      ou la fenêtre de bureau
  octave --help             Cette aide
Tout autre argument passe tel quel au moteur (src/cli.ts) : octave --chat --resume, octave --sessions, octave "demande".
Les clés viennent toujours du .env.local d'Octave, jamais de celui du dossier courant ; --chatgpt n'en lit aucune.`;

export type OctaveCommand =
  | { kind: "help" }
  | { kind: "update"; skip: string[] }
  | { kind: "doctor"; skip: string[] }
  | { kind: "gui"; args: string[]; browser: boolean }
  | { kind: "cli"; args: string[] };

export class UsageError extends Error {}

/** Lit les arguments de `octave`. `--gui` peut venir n'importe où (`octave --resume --gui`) ; le reste va au lanceur ou au moteur. */
export function parseOctaveArgs(args: readonly string[]): OctaveCommand {
  if (args.length === 0) return { kind: "cli", args: ["--chat"] };
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { kind: "help" };
  if (args[0] === "update" || args[0] === "doctor") {
    const kind = args[0], skip = args.slice(1), unknown = skip.find(arg => !(SKIP_OPTIONS as readonly string[]).includes(arg));
    if (unknown !== undefined) throw new UsageError(`octave ${kind} n’accepte que ${SKIP_LIST}, pas « ${unknown} ».`);
    return { kind, skip };
  }
  const gui = args.filter(arg => arg === "--gui").length;
  if (gui > 1) throw new UsageError("--gui est répété.");
  const browser = args.includes("--navigateur");
  if (gui === 1) {
    const rest = args.filter(arg => arg !== "--gui" && arg !== "--navigateur");
    // La fenêtre passe elle-même --no-open et --link-json au lanceur et les refuse d'ailleurs : demandés ici, c'est le lien
    // affiché ou donné à un programme, pour un navigateur.
    return { kind: "gui", args: rest, browser: browser || rest.includes("--no-open") || rest.includes("--link-json") };
  }
  if (browser) throw new UsageError("--navigateur ne va qu’avec --gui.");
  return { kind: "cli", args: [...args] };
}

export interface Launch { file: string; args: string[]; env: NodeJS.ProcessEnv }

/**
 * Ligne de commande d'une commande lancée : le chat et le moteur reçoivent `.env.local` d'Octave par --env-file-if-exists,
 * le lanceur par OCTAVE_ENV_FILE (il le passe à chacun de ses moteurs). `--chatgpt` n'en lit aucun, comme npm run chatgpt.
 * L'interface s'ouvre dans la fenêtre par desktop/start.mjs, qui lance le même lanceur, ou dans le navigateur par le lanceur.
 * Le Node figé complète le PATH, en dernier : les outils `#!/usr/bin/env node` de l'agent le trouvent sans masquer celui du projet.
 */
export function launchFor(command: Extract<OctaveCommand, { kind: "gui" | "cli" }>, home: string, node: string, environment: NodeJS.ProcessEnv): Launch {
  const envFile = join(home, ".env.local");
  const env: NodeJS.ProcessEnv = { ...withNodeFallback(node, environment), OCTAVE_HOME: home, OCTAVE_NODE: node };
  if (command.kind === "gui") {
    const entry = command.browser ? "gui/server/launch.ts" : "desktop/start.mjs";
    return { file: node, args: [join(home, entry), ...command.args], env: { ...env, OCTAVE_ENV_FILE: envFile } };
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
  /** Remplace le processus par la commande ; ne revient pas. */
  handOver(launch: Launch): void;
}

/**
 * Exécute `octave` : la page n'est vérifiée que pour --gui, avant de céder la place à la fenêtre ou au lanceur. Sans
 * fenêtre installée ou sans affichage graphique, l'interface s'ouvre dans le navigateur, en le disant, sauf si
 * l'installation a écarté la fenêtre (--sans-bureau).
 */
export function runOctave(args: readonly string[], runtime: OctaveRuntime): number {
  let command = parseOctaveArgs(args);
  const { home, node, environment, say } = runtime;
  if (command.kind === "help") { say(usage); return 0; }
  if (command.kind === "update") { runtime.update({ home, node, environment, say, skip: command.skip }); return 0; }
  if (command.kind === "doctor") {
    // Le bilan seul : bin/prepare.ts --bilan ne charge Gondolin qu'après avoir vérifié les dépendances.
    runtime.handOver({ file: node, args: [join(home, "bin/prepare.ts"), "--bilan", ...command.skip],
      env: { ...withNodeFallback(node, environment), OCTAVE_HOME: home, OCTAVE_NODE: node } });
    return 0;
  }
  if (command.kind === "gui") {
    runtime.ensurePage(home, say, node);
    const window = command.browser ? "skipped" : runtime.window(home);
    if (window === "missing") say(`Fenêtre de bureau absente : l’interface s’ouvre dans le navigateur. Pour l’installer, relancez ${shellQuote(home)}/scripts/install.sh ; avec --sans-bureau, le navigateur reste le choix, sans ce message.`);
    if (window === "headless") say(`Pas d’affichage graphique (ni DISPLAY ni WAYLAND_DISPLAY) : l’interface s’ouvre dans le navigateur. Sur cette machine, ${shellQuote(home)}/scripts/install.sh --sans-bureau évite d’installer la fenêtre.`);
    if (window !== "ready") command = { ...command, browser: true };
  }
  runtime.handOver(launchFor(command, home, node, environment));
  return 0;
}

const say = (line: string) => { writeSync(1, `${line}\n`); };

function handOver(launch: Launch): never {
  if (typeof process.execve !== "function") throw new Error("Ce Node n’a pas process.execve : installez Node.js 24 ou plus récent, puis relancez scripts/install.sh.");
  return process.execve(launch.file, [launch.file, ...launch.args], launch.env);
}

// Chemins réels : Node résout les liens symboliques dans import.meta.url, pas dans argv.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  try {
    process.exitCode = runOctave(process.argv.slice(2), { home, node: process.execPath, environment: process.env, say, ensurePage, update: updateOctave,
      window: home => windowState(home, process.platform, process.env), handOver });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Commande impossible.";
    writeSync(2, error instanceof UsageError ? `[erreur] ${message}\n${usage}\n` : error instanceof UpdateRefusal || error instanceof UpdateIncomplete ? `${message}\n` : `[erreur] ${message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
