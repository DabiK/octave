// Liaison avec le serveur : le ssh de la personne, avec ses raccourcis, ses clés et ses confirmations. Octave ne lit aucune clé
// ni phrase secrète ; ssh pose lui-même ses questions dans le terminal.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AgentRunError } from "../agent-run.ts";

/** Le serveur n'a pas répondu : on ignore s'il a fini l'étape. */
export class ConnectionLost extends AgentRunError {}

export const REPLY = "octave-move:";
/** Précède les arguments : le PATH d'une commande SSH ignore souvent ~/.local/bin, où install.sh écrit octave. */
const PREPARE = `PATH="$PATH:$HOME/.local/bin:/usr/local/bin"; export PATH
OCTAVE_COMMAND=$(command -v octave) || exit 96; export OCTAVE_COMMAND
`;
/** Une version plus ancienne enverrait « move » au modèle comme une demande : on lit d'abord son aide. */
const PROBE = `octave --help 2>/dev/null | grep -q "octave move" || exit 97
`;
const RUN = `exec octave move --receive "$@"`;
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

export function checkHost(host: string): string {
  if (!/^[A-Za-z0-9_[][\w.@:%[\]-]*$/.test(host)) throw new AgentRunError(`"${host}" is not an SSH host. Use an alias from ~/.ssh/config, or user@server.`);
  return host;
}

export class Remote {
  readonly host: string;
  private readonly directory = mkdtempSync(join(tmpdir(), "oct-"));
  private readonly signal?: AbortSignal;
  constructor(host: string, signal?: AbortSignal) { this.host = checkHost(host); this.signal = signal; }

  private get options() { return ["-S", join(this.directory, "s"), "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"]; }

  /** Ouvre la connexion que toutes les étapes partagent : une seule phrase secrète, une seule validation. */
  async connect(): Promise<void> {
    const code = await new Promise<number | null>((done, fail) => {
      const child = spawn("ssh", ["-M", "-N", "-f", ...this.options, this.host], { stdio: ["inherit", "ignore", "inherit"], signal: this.signal });
      child.once("error", fail);
      child.once("close", done);
    }).catch(error => { throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new AgentRunError("ssh is not installed.") : error; });
    if (code !== 0) throw new AgentRunError(`Could not connect to ${this.host}. Check that ssh ${this.host} works in this terminal.`);
  }

  /** Lance une étape de src/move/receive.ts et rend sa réponse. `input` est un objet JSON ou un flux brut. */
  async run<T>(step: string, input: object | Readable = {}, { staging, progress, always = false, hold = false }: { staging?: string; progress?: (bytes: number) => void;
    /** Même après une interruption, et hors d'atteinte du Ctrl+C que le terminal envoie à tous ses programmes. */ always?: boolean;
    /** Garde l'entrée ouverte jusqu'à la réponse : sa fermeture dit au serveur que plus personne n'attend. */ hold?: boolean } = {}): Promise<T> {
    const script = PREPARE + (step === "hello" ? PROBE : "") + RUN;
    const command = ["exec sh -c", quote(script), "octave-move", ...[step, ...(staging ? [staging] : [])].map(quote)].join(" ");
    const child = spawn("ssh", ["-T", ...this.options, this.host, command], { stdio: ["pipe", "pipe", "pipe"], ...(always ? { detached: true } : { signal: this.signal }) });
    let out = "", problem = "";
    child.stdout.on("data", (chunk: Buffer) => { out = (out + chunk.toString("utf8")).slice(-4 * 1024 * 1024); });
    child.stderr.on("data", (chunk: Buffer) => { problem = (problem + chunk.toString("utf8")).slice(-4096); });
    child.stdin.on("error", () => { /* La réponse ou le code de sortie dit ce qui s'est passé. */ });
    const closed = new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("close", done); });
    let sent = 0;
    if ("pipe" in input) {
      const count = new Transform({ transform(chunk: Buffer, _encoding, next) { sent += chunk.length; progress?.(sent); next(null, chunk); } });
      void pipeline(input, count, child.stdin).catch(() => { child.stdin.destroy(); });
    } else if (hold) child.stdin.write(`${JSON.stringify(input)}\n`);
    else child.stdin.end(JSON.stringify(input));
    const code = await closed.finally(() => child.stdin.destroy());
    const line = out.split("\n").findLast(text => text.startsWith(REPLY));
    const reply = line === undefined ? undefined : JSON.parse(line.slice(REPLY.length)) as { ok?: T; error?: string };
    if (reply?.error !== undefined) throw new AgentRunError(reply.error);
    if (code === 0 && reply?.ok !== undefined) return reply.ok;
    if (code === 96) throw new AgentRunError(`Octave is not installed on ${this.host}, or not for this user. Install it there with scripts/install.sh, then try again.`);
    if (code === 97) throw new AgentRunError(`Octave on ${this.host} is too old to receive a session. Run octave update there, then try again.`);
    const last = problem.trim().split("\n").at(-1)?.slice(0, 300);
    throw new ConnectionLost(`The connection to ${this.host} was lost${last ? ` (${last})` : ""}.`);
  }

  close(): void {
    spawn("ssh", ["-S", join(this.directory, "s"), "-O", "exit", this.host], { stdio: "ignore" }).once("error", () => {}).once("close", () => rmSync(this.directory, { recursive: true, force: true }));
  }
}
