// Commande `octave`, écrite par scripts/install.sh : chat, interface web ou mise à jour, depuis n'importe quel dossier.
// Le script installé fige Node et le dépôt ; ici, tout chemin vient de l'emplacement de ce fichier, jamais du PATH.
// Le processus devient ensuite la commande lancée (execve) : Ctrl+C, signaux et code de sortie vont directement à elle.
import { spawn } from "node:child_process";
import { realpathSync, writeSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensurePage } from "./page.ts";
import { UpdateRefusal, updateOctave } from "./update.ts";

export const usage = `Usage : octave [--gui [options] | update | --help | options du chat]
  octave                    Chat dans le terminal (comme npm run chat), dans le dossier courant
  octave --chat --chatgpt   Chat avec les seules connexions ChatGPT (comme npm run chatgpt)
  octave --gui [options]    Interface web ; la première session travaille dans le dossier courant
      --port N, --no-open, --resume [id], --compaction on|off, --subagents on|off, --max-depth 1|2,
      --model fournisseur/modèle, --effort niveau : options de npm run gui
  octave update             Avancer main sur sa branche distante, puis npm ci, Python si besoin et la page
  octave --help             Cette aide
Tout autre argument passe tel quel au moteur (src/cli.ts) : octave --resume, octave --sessions, octave "demande".
Les clés viennent toujours du .env.local d'Octave, jamais de celui du dossier courant ; --chatgpt n'en lit aucune.`;

export type OctaveCommand =
  | { kind: "help" }
  | { kind: "update" }
  | { kind: "gui"; args: string[] }
  | { kind: "cli"; args: string[] };

export class UsageError extends Error {}

/** Lit les arguments de `octave`. `--gui` peut venir n'importe où (`octave --resume --gui`) ; le reste va au lanceur ou au moteur. */
export function parseOctaveArgs(args: readonly string[]): OctaveCommand {
  if (args.length === 0) return { kind: "cli", args: ["--chat"] };
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { kind: "help" };
  if (args[0] === "update") {
    if (args.length > 1) throw new UsageError("octave update ne prend pas d’argument.");
    return { kind: "update" };
  }
  const gui = args.filter(arg => arg === "--gui").length;
  if (gui > 1) throw new UsageError("--gui est répété.");
  if (gui === 1) return { kind: "gui", args: args.filter(arg => arg !== "--gui") };
  return { kind: "cli", args: [...args] };
}

export interface Launch { file: string; args: string[]; env: NodeJS.ProcessEnv }

/**
 * Ligne de commande d'une commande lancée : le chat et le moteur reçoivent `.env.local` d'Octave par --env-file-if-exists,
 * le lanceur par OCTAVE_ENV_FILE (il le passe à chacun de ses moteurs). `--chatgpt` n'en lit aucun, comme npm run chatgpt.
 */
export function launchFor(command: Extract<OctaveCommand, { kind: "gui" | "cli" }>, home: string, node: string, environment: NodeJS.ProcessEnv): Launch {
  const envFile = join(home, ".env.local");
  const env: NodeJS.ProcessEnv = { ...environment, OCTAVE_HOME: home, OCTAVE_NODE: node };
  if (command.kind === "gui") return { file: node, args: [join(home, "gui/server/launch.ts"), ...command.args], env: { ...env, OCTAVE_ENV_FILE: envFile } };
  const keys = command.args.includes("--chatgpt") ? [] : [`--env-file-if-exists=${envFile}`];
  return { file: node, args: [...keys, join(home, "src/cli.ts"), ...command.args], env };
}

const say = (line: string) => { writeSync(1, `${line}\n`); };

/** Remplace ce processus par la commande. Sans execve (Node qui l'aurait retiré), la lance en enfant et relaie signaux et code. */
function handOver(launch: Launch): Promise<number> {
  if (typeof process.execve === "function") process.execve(launch.file, [launch.file, ...launch.args], launch.env);
  const child = spawn(launch.file, launch.args, { stdio: "inherit", env: launch.env });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  return new Promise(done => {
    child.once("error", () => done(1));
    child.once("exit", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
  });
}

async function main(): Promise<number> {
  const command = parseOctaveArgs(process.argv.slice(2));
  const home = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, ""), node = process.execPath;
  if (command.kind === "help") { say(usage); return 0; }
  if (command.kind === "update") { updateOctave({ home, node, say }); return 0; }
  if (command.kind === "gui") ensurePage(home, say, node);
  return handOver(launchFor(command, home, node, process.env));
}

// Comparaison des chemins réels : Node résout les liens symboliques dans import.meta.url, pas dans argv.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) {
    const message = error instanceof Error ? error.message : "Commande impossible.";
    writeSync(2, error instanceof UsageError ? `[erreur] ${message}\n${usage}\n` : error instanceof UpdateRefusal ? `${message}\n` : `[erreur] ${message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
