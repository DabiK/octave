// Trouver et figer un programme, seulement après l'accord de la personne. Aucun shell, aucun PATH de projet.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { AgentRunError } from "../agent-run.ts";
import { packageAt } from "./paste.ts";

const run = promisify(execFile);
const exact = /^\d+(?:\.\d+)+(?:[-+.]?[0-9A-Za-z.-]+)?$/;

// Le service part avec un PATH neutre : npx et uvx vivent souvent dans le dossier de la personne.
function folders(): string[] {
  const home = homedir(), nvm = join(home, ".nvm/versions/node");
  let versions: string[] = [];
  try { versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(name => join(nvm, name, "bin")); } catch { /* Pas de nvm. */ }
  return [...new Set([dirname(process.execPath), ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
    ...[".local/bin", ".cargo/bin", ".bun/bin", ".deno/bin", ".volta/bin"].map(name => join(home, name)),
    "/opt/homebrew/bin", "/usr/local/bin", ...versions])];
}

/** Chemin complet d'un programme nommé sans dossier. `node` est toujours celui d'Octave. */
export function findProgram(name: string): string {
  if (name.includes("/")) return name;
  if (name === "node") return process.execPath;
  for (const folder of folders()) {
    const path = join(folder, name);
    try { accessSync(path, constants.X_OK); if (statSync(path).isFile()) return path; } catch { /* Ailleurs. */ }
  }
  const help = name === "npx" ? "Install Node.js" : name === "uvx" ? "Install uv" : name === "docker" ? "Install Docker" : `Install ${name}`;
  throw new AgentRunError(`Octave could not find ${name} on this computer. ${help}, then try again.`);
}

/** Un script npx cherche `node` dans le PATH : lui donner celui qui l'accompagne. */
export const launchPath = (program: string) => [...new Set([dirname(program), ...folders()])].join(delimiter);

export interface Pinned { args: string[]; package: string; version: string }

const kindOf = (command: string) => { const name = basename(command); return name === "npx" || name === "uvx" ? name : undefined; };

/** Nom public du paquet lancé, d'après les arguments déjà masqués. `undefined` dans le doute : le mot pourrait être une clé. Ne lit rien. */
export function packageName(command: string, args: readonly string[]): string | undefined {
  const kind = kindOf(command), spec = kind && packageAt(kind, args)?.spec;
  return spec && !spec.startsWith(".") ? /^(@[\w.-]+\/[\w.-]+|[\w.-]+)(?:\[[\w,.-]+\])?(?:(?:@|==)[^\s/:•]+)?$/.exec(spec)?.[1] : undefined;
}

/** Remplace « latest » par la version du jour : un redémarrage ne change jamais de programme en silence. */
export async function pin(command: string, args: readonly string[], signal: AbortSignal): Promise<Pinned | undefined> {
  const kind = kindOf(command), found = kind && packageAt(kind, args);
  if (!found) return undefined;
  const parts = kind === "npx" ? /^(@[\w.-]+\/[\w.-]+|[\w.-]+)(?:@([^/:]+))?$/.exec(found.spec)
    : /^([\w.-]+)(?:\[[\w,.-]+\])?(?:(?:@|==)([\w.+-]+))?$/.exec(found.spec);
  // Un dépôt git, une archive ou un dossier : rien à figer, la personne devra l'accorder à chaque redémarrage.
  if (!parts || found.spec.startsWith(".")) return undefined;
  const [, name, wanted = "latest"] = parts, missing = () => new AgentRunError(`Octave could not find ${name} on ${kind === "npx" ? "npm" : "PyPI"}. Check the name and your connection.`);
  let version = exact.test(wanted) ? wanted : undefined;
  if (!version) try {
    if (kind === "npx") {
      // Le npm livré avec ce npx, pour lire les mêmes réglages et le même registre.
      const beside = join(dirname(findProgram(command)), "npm"), program = existsSync(beside) ? beside : findProgram("npm");
      const { stdout } = await run(program, ["view", `${name}@${wanted}`, "version", "--json"], { cwd: homedir(), signal, timeout: 30_000, maxBuffer: 1024 * 1024,
        env: { HOME: homedir(), PATH: launchPath(program), NO_UPDATE_NOTIFIER: "1" } });
      const value: unknown = JSON.parse(stdout);
      version = String(Array.isArray(value) ? value.at(-1) : value);
    } else {
      const reply = await fetch(`https://pypi.org/pypi/${encodeURIComponent(name!)}/json`, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
      if (reply.ok) version = (await reply.json() as { info?: { version?: string } }).info?.version;
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof AgentRunError ? error : missing();
  }
  if (!version || !exact.test(version)) throw missing();
  const extras = /\[[\w,.-]+\]/.exec(found.spec)?.[0] ?? "", alone = kind === "uvx" && found.prefix === "" && args[found.index - 1] !== "--from";
  const pinned = [...args];
  pinned[found.index] = `${found.prefix}${name}${extras}${kind === "npx" || alone && !extras ? "@" : "=="}${version}`;
  return { args: pinned, package: name!, version };
}
