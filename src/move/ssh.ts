// Liaison avec le serveur : le ssh de la personne, avec ses raccourcis, ses clés et ses confirmations. Octave ne lit aucune clé
// ni phrase secrète ; ssh pose lui-même ses questions dans le terminal.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { createInterface } from "node:readline";
import type { Parcel } from "./parcels.ts";
import { PART } from "./parcels.ts";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AgentRunError } from "../agent-run.ts";

/** La connexion ne s'est pas ouverte. */
export class ConnectionRefused extends AgentRunError {}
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

export interface RemoteOptions {
  /** Environnement de ssh, dont l'agent de clés de la personne. */ environment?: NodeJS.ProcessEnv;
  /** Personne ne peut répondre à ssh : au lieu de demander une phrase secrète ou d'accepter un serveur inconnu, il échoue, et l'erreur dit quoi faire. */ unattended?: boolean;
}

/** Ce que ssh reproche, en une phrase qui dit quoi faire. `ssh` seul, dans un terminal, sait poser ses questions. */
export function connectionProblem(host: string, log: string): string {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(log)) return `${host} does not have the identity this computer remembers. If you did not reinstall it, someone may be intercepting the connection. Check it before you go on.`;
  if (/Host key verification failed/.test(log)) return `This computer has never connected to ${host}. Connect once in a terminal and check the server’s key fingerprint.`;
  if (/Permission denied|Too many authentication failures/.test(log)) return `${host} refused your SSH key. Add your public key to this account on the server. If your key has a passphrase, load it first with ssh-add.`;
  if (/Could not resolve hostname/.test(log)) return `No server is called ${host}. Use an alias from ~/.ssh/config, or user@address.`;
  if (/timed out|Connection refused|No route to host|Network is unreachable/.test(log)) return `${host} does not answer over SSH. Check that it is running and that its SSH port is reachable.`;
  const last = log.trim().split("\n").at(-1)?.trim().slice(0, 300);
  return `Could not connect to ${host}${last ? `: ${last}` : "."}`;
}

/** Ne garde pas l'environnement du projet, notamment ses clés, pour les reconnexions. */
export function sshEnvironment(environment: NodeJS.ProcessEnv, platform = process.platform): NodeJS.ProcessEnv {
  if (platform === "win32") {
    const system = process.env.SystemRoot || "C:\\Windows";
    const keep = new Set(["USERPROFILE", "USERNAME", "USERDOMAIN", "PROGRAMDATA", "HOMEDRIVE", "HOMEPATH", "TEMP", "TMP", "SSH_AUTH_SOCK"]);
    const allowed = Object.entries(environment).filter(([name]) => keep.has(name.toUpperCase()));
    return { ...Object.fromEntries(allowed), SystemRoot: system, WINDIR: system, PATH: win32.join(system, "System32") };
  }
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["HOME", "PATH", "SSH_AUTH_SOCK", "USER", "LOGNAME", "TMPDIR", "LANG"]) if (environment[key]) env[key] = environment[key];
  return env;
}

export const sshProgram = (platform = process.platform) => platform === "win32"
  ? win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "OpenSSH", "ssh.exe") : "ssh";
// OpenSSH Windows ne sait pas partager de socket de contrôle Unix. Les sondes sont sans interaction.
export const controlOptions = (directory: string, platform = process.platform) => platform === "win32" ? [] : ["-S", join(directory, "s")];
// La réconciliation emploie des chemins et protections POSIX. Refuser avant la fermeture du fil.
export const moveRestriction = (platform = process.platform) => platform === "win32"
  ? "Session transfers are not available on Windows. You can open and control remote sessions without moving them." : undefined;
export function requireMoveSupport() {
  const reason = moveRestriction();
  if (reason) throw new AgentRunError(reason);
}

export const unattendedSsh = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no"];

export class Remote {
  readonly host: string;
  private readonly directory = mkdtempSync(join(tmpdir(), "oct-"));
  private readonly signal?: AbortSignal;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly unattended: boolean;
  constructor(host: string, signal?: AbortSignal, { environment = process.env, unattended = false }: RemoteOptions = {}) {
    this.host = checkHost(host); this.signal = signal; this.environment = unattended ? sshEnvironment(environment) : environment; this.unattended = unattended;
  }

  private get options() { return [...controlOptions(this.directory), ...(this.unattended ? unattendedSsh : ["-o", "ForwardAgent=no"]), "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"]; }

  /** Ouvre la connexion que toutes les étapes partagent : une seule phrase secrète, une seule validation. */
  async connect(): Promise<void> {
    // Un fichier et non un tuyau : la connexion passe en arrière-plan et garderait le tuyau ouvert.
    const path = join(this.directory, "log"), log = this.unattended ? openSync(path, "wx", 0o600) : undefined;
    const code = await new Promise<number | null>((done, fail) => {
      const args = process.platform === "win32" ? ["-T", ...this.options, this.host, "exit 0"] : ["-M", "-N", "-f", ...this.options, this.host];
      const child = spawn(sshProgram(), args, { windowsHide: true, stdio: log === undefined ? ["inherit", "ignore", "inherit"] : ["ignore", "ignore", log], signal: this.signal, env: this.environment });
      child.once("error", fail);
      child.once("close", done);
    }).catch(error => { throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new AgentRunError("ssh is not installed.") : error; })
      .finally(() => { if (log !== undefined) closeSync(log); });
    if (code !== 0 && log !== undefined) throw new ConnectionRefused(connectionProblem(this.host, readFileSync(path, "utf8").slice(-16_384)));
    if (code !== 0) throw new AgentRunError(`Could not connect to ${this.host}. Check that ssh ${this.host} works in this terminal.`);
  }

  /** Sortie d'un script sh lancé sur le serveur, sans rien lui envoyer. */
  async read(script: string): Promise<string> {
    const child = spawn(sshProgram(), ["-T", ...this.options, this.host, `exec sh -c ${quote(script)}`], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], signal: this.signal, env: this.environment });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => { out = (out + chunk.toString("utf8")).slice(-65_536); });
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("close", done); });
    if (code !== 0) throw new ConnectionLost(`The connection to ${this.host} was lost.`);
    return out;
  }

  /** Lance une étape de src/move/receive.ts et rend sa réponse. `input` est un objet JSON ou un flux brut. */
  async run<T>(step: string, input: object | Readable = {}, { staging, progress, always = false, hold = false, part }: { part?: (value: Parcel) => Promise<void>; staging?: string; progress?: (bytes: number) => void;
    /** Même après une interruption, et hors d'atteinte du Ctrl+C que le terminal envoie à tous ses programmes. */ always?: boolean;
    /** Garde l'entrée ouverte jusqu'à la réponse : sa fermeture dit au serveur que plus personne n'attend. */ hold?: boolean } = {}): Promise<T> {
    const script = PREPARE + (step === "hello" || step === "survey" ? PROBE : "") + RUN;
    const command = ["exec sh -c", quote(script), "octave-move", ...[step, ...(staging ? [staging] : [])].map(quote)].join(" ");
    const child = spawn(sshProgram(), ["-T", ...this.options, this.host, command], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: this.environment, ...(always ? { detached: true } : { signal: this.signal }) });
    let out = "", problem = "";
    const consume = async () => {
      for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
        if (part && line.startsWith(PART)) await part(JSON.parse(line.slice(PART.length)) as Parcel);
        else if (line.startsWith(REPLY)) out = line;
      }
    };
    child.stderr.on("data", (chunk: Buffer) => { problem = (problem + chunk.toString("utf8")).slice(-4096); });
    child.stdin.on("error", () => { /* La réponse ou le code de sortie dit ce qui s'est passé. */ });
    const closed = new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("close", done); });
    let sent = 0;
    if ("pipe" in input) {
      const count = new Transform({ transform(chunk: Buffer, _encoding, next) { sent += chunk.length; progress?.(sent); next(null, chunk); } });
      void pipeline(input, count, child.stdin).catch(() => { child.stdin.destroy(); });
    } else if (hold) child.stdin.write(`${JSON.stringify(input)}\n`);
    else child.stdin.end(JSON.stringify(input));
    const [code] = await Promise.all([closed, consume().catch(error => { child.kill(); throw error; })]).finally(() => child.stdin.destroy());
    const line = out.split("\n").findLast(text => text.startsWith(REPLY));
    // Une ligne tronquée pendant `finish` ne prouve pas un refus : seule la consultation du serveur tranche.
    let reply: { ok?: T; error?: string } | undefined;
    try { if (line !== undefined) reply = JSON.parse(line.slice(REPLY.length)); }
    catch { throw new ConnectionLost(`The connection to ${this.host} was lost.`); }
    if (reply?.error !== undefined) throw new AgentRunError(reply.error);
    if (code === 0 && reply?.ok !== undefined) return reply.ok;
    if (code === 96) throw new AgentRunError(`Octave is not installed on ${this.host}, or not for this user. Install it there with scripts/install.sh, then try again.`);
    if (code === 97) throw new AgentRunError(`Octave on ${this.host} is too old to receive a session. Run octave update there, then try again.`);
    const last = problem.trim().split("\n").at(-1)?.slice(0, 300);
    throw new ConnectionLost(`The connection to ${this.host} was lost${last ? ` (${last})` : ""}.`);
  }

  async close(): Promise<void> {
    // Attendre la fin de la commande de contrôle avant de libérer son dossier et de rendre la main.
    if (process.platform !== "win32") await new Promise<void>(done => {
      spawn("ssh", ["-S", join(this.directory, "s"), "-O", "exit", this.host], { stdio: "ignore", env: this.environment, timeout: 5000 })
        .once("error", () => {}).once("close", () => done());
    });
    try { rmSync(this.directory, { recursive: true, force: true }); }
    catch { /* Le nettoyage du socket ne doit pas invalider un transfert publié. */ }
  }
}
