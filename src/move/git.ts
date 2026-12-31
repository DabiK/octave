import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { AgentRunError } from "../agent-run.ts";

export interface GitOptions { input?: string | Buffer; env?: NodeJS.ProcessEnv; signal?: AbortSignal }

/** Git sans question, ni hook, ni téléchargement LFS, et sans les GIT_* de l'appelant : seul le dossier donné désigne le dépôt. */
export function startGit(cwd: string, args: readonly string[], { env = {}, signal }: Omit<GitOptions, "input"> = {}): ChildProcessByStdio<Writable, Readable, Readable> {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return spawn("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], { cwd, signal, stdio: ["pipe", "pipe", "pipe"],
    env: { ...own, LC_ALL: "C", LANGUAGE: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_LFS_SKIP_SMUDGE: "1", GIT_SSH_COMMAND: "ssh -o BatchMode=yes", ...env } });
}

/** Attend la fin d'un programme. Un échec cite sa dernière ligne d'erreur, bornée. */
export async function exited(name: string, child: ChildProcessByStdio<Writable, Readable, Readable>): Promise<void> {
  let problem = "";
  child.stderr.on("data", (chunk: Buffer) => { problem = (problem + chunk.toString("utf8")).slice(-4096); });
  const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("close", done); })
    .catch(error => { throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new AgentRunError(`${name.split(" ")[0]} is not installed.`) : error; });
  if (code !== 0) {
    const line = problem.trim().split("\n").at(-1)?.slice(0, 300);
    throw new AgentRunError(`${name} failed${line ? `: ${line}` : "."}`);
  }
}

/** Même chose, en rendant la sortie. */
export async function output(name: string, child: ChildProcessByStdio<Writable, Readable, Readable>, input?: string | Buffer): Promise<Buffer> {
  const out: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => { out.push(chunk); });
  child.stdin.on("error", () => { /* Le code de sortie fait foi. */ });
  if (input !== undefined) child.stdin.end(input);
  await exited(name, child);
  return Buffer.concat(out);
}

export async function git(cwd: string, args: readonly string[], { input = "", ...options }: GitOptions = {}): Promise<string> {
  return (await output(`git ${args.find(arg => !arg.startsWith("-"))}`, startGit(cwd, args, options), input)).toString("utf8");
}

/** Réponse d'une commande Git dont l'échec est une réponse normale : réglage absent, référence inconnue. */
export const gitMaybe = async (cwd: string, args: readonly string[], options?: GitOptions) =>
  git(cwd, args, options).then(text => text.replace(/\n$/, "") || undefined, () => undefined);

export const names = (list: string) => list.split("\0").filter(Boolean);
