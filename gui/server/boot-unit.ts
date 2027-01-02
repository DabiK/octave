// Démarrage du service avec la machine sous Linux : une unité systemd de la personne, posée seulement par `octave service enable`.
// systemd tient alors le service lui-même. Lancé depuis une connexion SSH, un processus détaché resterait dans le groupe de cette
// connexion, que certains réglages tuent à la déconnexion ; et rien ne le relancerait après un redémarrage.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { logPath, privateServiceDirectory } from "./service-client.ts";
import type { ServiceLauncher } from "./service-client.ts";

export const UNIT = "octave.service";
const MARKER = "# Written by octave service enable.";
const WATCH_MS = 500, RELOAD_TRIES = 10;

export interface ToolResult { /** `null` : la commande n'existe pas ou n'a pas pu partir. */ status: number | null; stdout: string; stderr: string }
/** Où poser l'unité et comment parler à systemd : toujours donnés par l'appelant, jamais devinés, pour qu'un essai n'atteigne pas le vrai. */
export interface BootUnits { directory: string; user: string; /** Les programmes de ce compte tournent sans connexion ouverte. */ lingering(): boolean; run(tool: "systemctl" | "loginctl", args: string[]): Promise<ToolResult> }
/** Ce que l'unité lance, avec le dossier de réglages s'il a été choisi. `log` reçoit les erreurs que personne ne regarde. */
export interface UnitCommand { program: string[]; environment: Record<string, string>; log: string }

/** Le systemd de cette personne, ou `undefined` hors de Linux. */
export function userUnits(environment: NodeJS.ProcessEnv = process.env): BootUnits | undefined {
  if (process.platform !== "linux") return undefined;
  const { username, uid } = userInfo(), config = environment.XDG_CONFIG_HOME?.trim();
  // Après `su` ou `sudo -iu`, cette variable manque ou désigne un autre compte : systemd utilise toujours ce dossier.
  const env = { ...environment, XDG_RUNTIME_DIR: `/run/user/${uid}`, LC_ALL: "C" };
  return { directory: join(config && isAbsolute(config) ? config : join(homedir(), ".config"), "systemd", "user"), user: username,
    lingering: () => existsSync(join("/var/lib/systemd/linger", username)),
    run: (tool, args) => new Promise(done => {
      execFile(tool, args, { env, encoding: "utf8" }, (error, stdout, stderr) => {
        done({ status: error ? typeof error.code === "number" ? error.code : null : 0, stdout, stderr });
      });
    }) };
}

export function unitCommand({ home, node, environment, directory }: { home: string; node: string; environment: NodeJS.ProcessEnv; directory: string }): UnitCommand {
  const settings = environment.HARNESS_AUTH_DIR?.trim();
  return { program: [node, join(home, "bin/service.ts"), "--foreground"], environment: settings ? { HARNESS_AUTH_DIR: settings } : {}, log: logPath(directory) };
}

/** `%` annonce un nom à remplacer partout dans une unité ; `$`, une variable, mais seulement dans les arguments. */
const percent = (text: string) => text.replaceAll("%", "%%");
const quote = (text: string) => `"${percent(text).replaceAll("\\", "\\\\").replaceAll("\"", "\\\"").replaceAll("\n", "\\n")}"`;

/**
 * - `KillMode=mixed` : à l'arrêt, seul le service est prévenu. Prévenus en même temps, les Python sortiraient avant leur sauvegarde.
 * - `OOMPolicy=continue` : une commande de l'agent tuée faute de mémoire n'arrête pas toutes les sessions.
 * - Pas de relance forcée : `octave service stop` et `kill` doivent rester obéis.
 * - `TimeoutStopSec` reste sous les 120 s que systemd laisse à tout le compte quand la machine s'arrête.
 */
export function unitText({ program: [node, ...args], environment, log }: UnitCommand): string {
  return `${MARKER} Octave rewrites this file: put your own settings in systemctl --user edit octave.
[Unit]
Description=Octave background service

[Service]
Type=exec
ExecStart=${[quote(node!), ...args.map(arg => quote(arg).replaceAll("$", "$$$$"))].join(" ")}
${Object.entries(environment).map(([name, value]) => `Environment=${quote(`${name}=${value}`)}\n`).join("")}StandardError=append:${percent(log)}
KillMode=mixed
TimeoutStopSec=110
OOMPolicy=continue

[Install]
WantedBy=default.target
`;
}

export const unitPath = (units: BootUnits) => join(units.directory, UNIT);
const enabled = (units: BootUnits) => existsSync(join(units.directory, "default.target.wants", UNIT));
const written = (units: BootUnits) => { try { return readFileSync(unitPath(units), "utf8"); } catch { return undefined; } };

const lines = (text: string, key: string) => text.split("\n").filter(line => line.startsWith(`${key}=`));
/** Le `bin/service.ts` que lance une unité écrite par `unitText`, ou `undefined` si elle ne se lit pas. */
function entryOf(text: string): string | undefined {
  try { return (JSON.parse(lines(text, "ExecStart")[0]!.match(/"(?:[^"\\]|\\.)*"/g)![1]!) as string).replaceAll("%%", "%").replaceAll("$$", () => "$"); }
  catch { return undefined; }
}

/**
 * - `stale` : l'unité de cette copie d'Octave, écrite avant un changement de Node, de dossier ou de version. Le lancement la réécrit.
 * - `other` : elle lance une autre copie encore présente, ou d'autres réglages. Seul `enable` la remplace.
 */
export function unitState(units: BootUnits, command: UnitCommand): "on" | "stale" | "other" | "off" {
  const text = written(units), wanted = unitText(command);
  if (text === undefined || !enabled(units)) return "off";
  if (text === wanted) return "on";
  const entry = entryOf(text), settings = (unit: string) => lines(unit, "Environment").join("\n");
  return text.startsWith(MARKER) && settings(text) === settings(wanted) && entry !== undefined && (entry === command.program[1] || !existsSync(entry)) ? "stale" : "other";
}

/** L'unité écrite pour cette copie suit son Node, qui a changé de dossier. Ses réglages restent, et le service en cours n'est pas touché. */
export async function moveUnitNode(units: BootUnits, { program: [node, script] }: UnitCommand): Promise<void> {
  const text = written(units);
  if (!text?.startsWith(MARKER) || entryOf(text) !== script) return;
  const moved = text.replace(/^ExecStart="(?:[^"\\]|\\.)*"/m, () => `ExecStart=${quote(node!)}`);
  if (moved === text) return;
  replaceUnit(units, moved);
  await units.run("systemctl", ["--user", "daemon-reload"]);
}

const lingerCommand = (units: BootUnits) => `sudo loginctl enable-linger ${units.user}`;
/** Ce qui manque encore pour démarrer sans connexion ouverte. */
export const lingerNote = (units: BootUnits) => units.lingering() ? undefined
  : `This account's programs stop when it logs out. Run ${lingerCommand(units)}`;

function replaceUnit(units: BootUnits, text: string): void {
  const path = unitPath(units), pending = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(pending, text, { flag: "wx", mode: 0o600 }); renameSync(pending, path); }
  finally { rmSync(pending, { force: true }); }
}

/** Écrit l'unité, puis la fait relire et, si demandé, inscrire par systemd. S'il refuse, la précédente est rendue. */
async function putUnit(units: BootUnits, command: UnitCommand, { enable = false, tries = 1 } = {}): Promise<void> {
  const path = unitPath(units), previous = written(units), write = (text: string) => replaceUnit(units, text);
  const systemctl = async (args: string[], left = 1): Promise<void> => {
    const { status, stderr } = await units.run("systemctl", ["--user", ...args]);
    if (status === 0) return;
    if (left > 1) { await sleep(WATCH_MS); return systemctl(args, left - 1); }
    throw new Error(`systemd refused the startup unit: ${stderr.trim() || (status === null ? "systemctl not found" : `systemctl code ${status}`)}. Nothing was changed. Check systemctl --user status, then run octave service enable again.`);
  };
  mkdirSync(units.directory, { recursive: true });
  // systemd créerait le journal du service lisible par d'autres comptes.
  closeSync(openSync(command.log, "a", 0o600));
  write(unitText(command));
  try { await systemctl(["daemon-reload"], tries); if (enable) await systemctl(["enable", UNIT]); }
  catch (error) {
    if (previous === undefined) rmSync(path, { force: true }); else write(previous);
    await units.run("systemctl", ["--user", "daemon-reload"]);
    throw error;
  }
}

/** Pose l'unité et l'inscrit au démarrage, sans la lancer. Relancée, elle remplace la précédente. En cas de refus, rien ne change. */
export async function enableUnit(units: BootUnits, command: UnitCommand): Promise<void> {
  const previous = written(units);
  if (previous !== undefined && !previous.startsWith(MARKER)) throw new Error(`${unitPath(units)} exists and was not written by Octave. Nothing was changed.`);
  const granted = !units.lingering();
  if (granted) {
    const { status } = await units.run("loginctl", ["enable-linger", units.user]);
    if (status === null) throw new Error("Starting with the machine requires systemd, which was not found here. Nothing was changed.");
    if (status !== 0) throw new Error(`This account is not allowed to keep programs running after it logs out. Run ${lingerCommand(units)}, then octave service enable again. Nothing was changed.`);
  }
  // Accorder ce droit vient peut-être de lancer le systemd du compte : il lui faut un instant pour répondre.
  try { await putUnit(units, command, { enable: true, ...(granted ? { tries: RELOAD_TRIES } : {}) }); }
  catch (error) {
    if (granted) await units.run("loginctl", ["disable-linger", units.user]);
    throw error;
  }
}

/**
 * Retire l'unité du démarrage. Le service en cours n'est pas touché, et le fichier reste : sans lui, systemd oublierait comment
 * arrêter proprement un service encore ouvert. `false` s'il n'y avait rien à retirer.
 */
export async function disableUnit(units: BootUnits): Promise<boolean> {
  if (!enabled(units)) return false;
  const { status, stderr } = await units.run("systemctl", ["--user", "disable", UNIT]);
  if (status !== 0) throw new Error(`systemd refused to remove the startup unit: ${stderr.trim() || "systemctl failed"}`);
  return true;
}

/** Vrai si ce service est celui que systemd tient, et non un processus détaché lancé avant `enable`. */
export async function heldByUnit(units: BootUnits, pid: number): Promise<boolean> {
  return (await units.run("systemctl", ["--user", "show", UNIT, "--property=MainPID", "--value"])).stdout.trim() === String(pid);
}

/** Lance le service par son unité, remise à jour s'il le faut, si elle est en place pour cette copie d'Octave ; sinon `undefined`, et il se lance détaché. */
export function unitLauncher(units: BootUnits | undefined, command: UnitCommand): ServiceLauncher | undefined {
  if (!units || !["on", "stale"].includes(unitState(units, command))) return undefined;
  return async signal => {
    try {
      // systemd ne crée pas le dossier du journal, et refuserait de lancer le service.
      privateServiceDirectory(dirname(command.log));
      if (unitState(units, command) === "stale") await putUnit(units, command);
    } catch (error) { return error instanceof Error ? error.message : "Could not update the startup unit."; }
    const { status, stderr } = await units.run("systemctl", ["--user", "start", UNIT]);
    if (status !== 0) return `systemd could not start the background service: ${stderr.trim() || "systemctl failed"}`;
    // `start` rend la main dès que Node est lancé : il faut encore voir s'il s'arrête avant de répondre.
    while (!signal.aborted) {
      const state = (await units.run("systemctl", ["--user", "show", UNIT, "--property=ActiveState", "--value"])).stdout.trim();
      if (state === "failed") return `The background service stopped while starting. See ${command.log}.`;
      if (state === "inactive") return undefined;
      await sleep(WATCH_MS, undefined, { signal }).catch(() => { /* Le service a répondu. */ });
    }
    return undefined;
  };
}
