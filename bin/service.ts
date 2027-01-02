// `octave service` : voir, lancer et arrêter le service d'arrière-plan qui garde les sessions ouvertes, et l'inscrire à
// l'ouverture de session de macOS ou au démarrage de Linux. bin/octave.ts lit les arguments et cède la place à ce fichier.
import { checkConnectionSandbox } from "../src/preferences.ts";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { currentRelease, sameRelease } from "../gui/server/release.ts";
import type { Release } from "../gui/server/release.ts";
import { disableUnit, enableUnit, heldByUnit, lingerNote, moveUnitNode, unitCommand, unitLauncher, unitState, userUnits } from "../gui/server/boot-unit.ts";
import type { BootUnits } from "../gui/server/boot-unit.ts";
import { SERVICE_ENTRY, ServiceBusy, ensureService, privateServiceDirectory, readOpenSessions, readService, serviceDirectory, serviceEnvironment, serviceStatus, stopService, stopSession, writeOpenSessions } from "../gui/server/service-client.ts";
import type { ServiceInfo, ServiceSession, ServiceStatus } from "../gui/server/service-client.ts";
import { ownNode } from "./bundle.ts";
import { agentState, disableAgent, enableAgent, moveAgentNode } from "./login-agent.ts";
import type { AgentCommand, LoginAgents } from "./login-agent.ts";
import { parseServiceArgs } from "./octave.ts";

export interface ServiceRuntime {
  home: string; node: string; environment: NodeJS.ProcessEnv; say(line: string): void;
  /** Dossier du service, dans les réglages de la personne. */ directory: string;
  /** Absent hors de macOS. */ agents?: LoginAgents;
  /** Absent hors de Linux. */ units?: BootUnits;
  /** Clef HKCU du compte, uniquement sous Windows. */ login?: WindowsLogin;
  release?: Release; entry?: string;
}

interface WindowsLogin { read(): string | undefined; write(command: string | undefined): void }

/** Une valeur Run par personne. Jamais de chemin interpolé dans PowerShell ni de passage par cmd.exe à la connexion. */
function windowsLogin(): WindowsLogin {
  const key = String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`;
  const run = (action: string, command = "") => {
    const shell = join(process.env.SystemRoot || "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $key = '${key}'
      $name = 'DabiK.Octave'
      ${action}`], { windowsHide: true, encoding: "utf8", timeout: 10_000, env: { ...process.env, OCTAVE_LOGIN_COMMAND: command } });
    if (result.status !== 0) throw new Error("Could not access the Octave login item. Check Windows PowerShell and the current account's startup permissions.");
    return result.stdout;
  };
  return {
    read: () => run(`if (Test-Path -LiteralPath $key) { [Console]::Write([string]((Get-Item -LiteralPath $key).GetValue($name))) }`) || undefined,
    write: command => run(command === undefined ? `Remove-ItemProperty -LiteralPath $key -Name $name` : `
      if (!(Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
      New-ItemProperty -LiteralPath $key -Name $name -PropertyType String -Value $env:OCTAVE_LOGIN_COMMAND -Force | Out-Null`, command),
  };
}

function loginCommand({ home, node, environment }: ServiceRuntime): string {
  const settings = environment.HARNESS_AUTH_DIR?.trim();
  const quote = (path: string) => {
    if (!win32.isAbsolute(path) || /["\r\n\0]/.test(path)) throw new Error("Start at login requires absolute paths.");
    return `"${path.replace(/\\+$/, value => value + value)}"`;
  };
  return `${quote(node)} ${quote(win32.join(home, "bin/service.ts"))} --windows-login${settings ? ` ${quote(settings)}` : ""}`;
}

const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
const short = (path: string) => path === homedir() || path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path;
const NOT_RUNNING = "Octave is not running in the background.";
const STALE = "on, as set up before Octave or Node.js changed. Run octave service enable to update it";
const PREVIOUS = "The background service still runs the previous version of Octave.";
const DETACHED = "The service running now was started another way: a reboot would not reopen its sessions. Run octave service restart once to change that.";

/** Ce que lance l'ouverture de session : ce Node et ce dépôt, avec le dossier de réglages s'il a été choisi. */
function agentCommand({ home, node, environment, directory }: ServiceRuntime): AgentCommand {
  const settings = environment.HARNESS_AUTH_DIR?.trim();
  return { program: [node, join(home, "bin/octave.ts"), "service", "start"], environment: settings ? { HARNESS_AUTH_DIR: settings } : {}, log: join(directory, "login.log") };
}

async function describe(runtime: ServiceRuntime, status: ServiceStatus | undefined): Promise<string[]> {
  const lines: string[] = [];
  if (!status) lines.push(`${NOT_RUNNING} It starts with octave, with the app, or with octave service start.`);
  else {
    const current = runtime.release ?? currentRelease(runtime.home), sessions = status.sessions.filter(item => !item.waiting), running = sessions.filter(item => item.running).length;
    lines.push(`Octave ${status.stopping ? "is stopping" : "runs in the background"} (pid ${status.pid}) since ${new Date(status.startedAt).toLocaleString()}.`,
      `  Version   ${sameRelease(status.release, current) ? "current" : status.release.home === current.home ? "previous. Run octave service restart to use the new one" : `another copy, ${short(status.release.home)}`}`,
      `  Windows   ${status.windows}`,
      `  Sessions  ${sessions.length}${running ? `, ${running} running a turn` : ""}`,
      ...sessions.map(({ id, folder, running, closing }) => `    ${id?.slice(0, 8) ?? "starting"}  ${closing ? "closing" : running ? "running" : "idle   "}  ${short(folder)}`));
    if (status.stopping) lines.push("It is saving its sessions. If it never ends, octave service kill ends it without saving.");
    else if (sessions.length) lines.push("Stop one with octave service stop SESSION, or everything with octave service stop. Sessions are saved.");
  }
  if (runtime.login) {
    try {
      const value = runtime.login.read();
      lines.push(`Start at login: ${!value ? "off. Turn it on with octave service enable" : value === loginCommand(runtime) ? "on. Turn it off with octave service disable" : STALE}`);
    } catch { lines.push("Start at login: unavailable. Check Windows PowerShell and startup permissions."); }
  }
  if (runtime.agents) lines.push(`Start at login: ${{ on: "on. Turn it off with octave service disable", other: "on, for another copy of Octave. Run octave service enable to use this one",
    off: "off. Turn it on with octave service enable" }[agentState(runtime.agents, agentCommand(runtime))]}`);
  if (runtime.units) {
    const state = unitState(runtime.units, unitCommand(runtime)), on = state === "on" || state === "stale", note = on ? lingerNote(runtime.units) : undefined;
    lines.push(`Start at boot: ${{ on: "on. Turn it off with octave service disable", stale: STALE, other: "on, for another copy of Octave. Run octave service enable to use this one",
      off: "off. Turn it on with octave service enable" }[state]}`, ...(note ? [note] : []),
    ...(on && status && !await heldByUnit(runtime.units, status.pid) ? [DETACHED] : []));
  }
  return lines;
}

const startedLine = (status: ServiceStatus) => `Octave runs in the background (pid ${status.pid}).`;

/** Le service en cours, qui répond, ou `undefined`. */
async function current(directory: string): Promise<{ info: ServiceInfo; status: ServiceStatus } | undefined> {
  const info = readService(directory), status = await serviceStatus(info);
  return info && status ? { info, status } : undefined;
}

export async function runServiceCommand(args: readonly string[], runtime: ServiceRuntime): Promise<number> {
  const command = parseServiceArgs(args), { say, directory, environment, entry } = runtime;
  if (command.action === "restart" || command.action === "enable")
    checkConnectionSandbox(dirname(directory), environment, environment.OCTAVE_ENV_FILE?.trim() || join(runtime.home, ".env.local"));
  const start = () => ensureService({ directory, environment, entry, launch: unitLauncher(runtime.units, unitCommand(runtime)) });
  /** Un service tombé en panne laisse sa liste au suivant. L'arrêter, c'est aussi y renoncer. `false` s'il n'y en avait pas. */
  const forget = () => {
    if (!readOpenSessions(directory).length) return false;
    writeOpenSessions(directory, []);
    return true;
  };
  /** Rend `false`, avec la marche à suivre, si un tour en cours retient l'arrêt. */
  async function stopAll(info: ServiceInfo, force: boolean, action: string): Promise<boolean> {
    say("Saving and closing the open sessions…");
    try {
      if (!await stopService(directory, info, { force, reopen: action === "restart" })) throw new Error(`The background service (pid ${info.pid}) is still saving its sessions. Run octave service to check it, or octave service kill to end it without saving.`);
      return true;
    } catch (error) {
      if (!(error instanceof ServiceBusy)) throw error;
      say(`Nothing was stopped. ${error.message} Wait until it finishes, or run octave service ${action} --force to interrupt it.`);
      return false;
    }
  }

  if (command.action === "status") {
    for (const line of await describe(runtime, (await current(directory))?.status)) say(line);
    return 0;
  }
  if (command.action === "start") {
    const before = await current(directory), joined = await start();
    say(before?.info.instance !== joined.info.instance ? startedLine(joined.status) : `Octave already runs in the background (pid ${joined.status.pid}).`);
    if (!sameRelease(joined.status.release, runtime.release ?? currentRelease(runtime.home))) say(`${PREVIOUS} Run octave service restart to use the new one.`);
    return 0;
  }
  if (command.action === "stop" || command.action === "restart") {
    const service = await current(directory);
    if (command.session !== undefined) {
      const found = service?.status.sessions.filter(item => !item.waiting && item.id?.startsWith(command.session!)) ?? [];
      if (found.length !== 1) throw new Error(found.length ? `Several open sessions start with ${command.session}. Give more characters.` : `No open session starts with ${command.session}. Run octave service to list them.`);
      const { id, folder } = found[0]!;
      try { await stopSession(service!.info, id!, command.force); }
      catch (error) {
        if (!(error instanceof ServiceBusy)) throw error;
        say(`Nothing was stopped. ${error.message} Wait until it finishes, or add --force to interrupt it.`);
        return 1;
      }
      say(`Session ${id!.slice(0, 8)} (${basename(folder)}) is saved and closed. Resume it from the app, or with octave --resume ${id!.slice(0, 8)} in its folder.`);
      return 0;
    }
    if (service && !await stopAll(service.info, command.force, command.action)) return 1;
    if (command.action === "restart") {
      const { status } = await start(), own = (item: ServiceSession) => !item.waiting && !item.bot;
      const reopened = status.sessions.filter(own).length, closed = service?.status.sessions.some(own);
      say(`${startedLine(status)}${reopened ? ` It is reopening ${count(reopened, "session")}.` : closed ? " Your sessions are saved: open them again with /sessions." : ""}`);
    }
    else if (!service && forget()) say(`${NOT_RUNNING} It will not reopen the sessions it had.`);
    else say(service ? `Octave no longer runs in the background.${service.status.sessions.some(item => !item.waiting) ? " Your sessions are saved." : ""}` : NOT_RUNNING);
    return 0;
  }
  if (command.action === "kill") {
    const service = await current(directory);
    if (service && !await stopService(directory, service.info, { kill: true })) throw new Error(`The background service (pid ${service.info.pid}) did not end.`);
    if (!service && forget()) { say(`${NOT_RUNNING} It will not reopen the sessions it had.`); return 0; }
    say(service ? "Octave no longer runs in the background. Its sessions were not saved again: they resume from their last save." : NOT_RUNNING);
    return 0;
  }
  if (runtime.units) {
    const { units } = runtime;
    if (command.action === "disable") {
      say(await disableUnit(units) ? "Octave no longer starts with this machine. A running background service keeps running." : "Octave was not set to start with this machine.");
      return 0;
    }
    privateServiceDirectory(directory);
    await enableUnit(units, unitCommand(runtime));
    say(`Octave now starts with this machine and reopens the sessions that were open. Turn it off with octave service disable.`);
    const running = await current(directory);
    if (!running) say(startedLine((await start()).status));
    else if (!await heldByUnit(units, running.status.pid)) say(DETACHED);
    return 0;
  }
  if (runtime.login) {
    const previous = runtime.login.read();
    if (previous && !/^"[^"]+\.exe" "[^"]+\\bin\\service\.ts" --windows-login(?: "[^"]+")?$/i.test(previous))
      throw new Error("The DabiK.Octave login item is not managed by Octave. Nothing was changed.");
    if (command.action === "disable") {
      if (previous) runtime.login.write(undefined);
      say(previous ? "Octave no longer starts at login. A running background service keeps running." : "Octave was not set to start at login.");
    } else {
      const next = loginCommand(runtime);
      if (next.length > 260) throw new Error("The login command exceeds the Windows Run limit (260 characters). Use shorter paths.");
      privateServiceDirectory(directory);
      runtime.login.write(next);
      say("Octave now starts in the background at login. Turn it off with octave service disable.");
    }
    return 0;
  }
  if (!runtime.agents) throw new Error("Starting the service automatically is only available on macOS, Windows and Linux. Elsewhere, it starts with octave.");
  if (command.action === "disable") {
    say(disableAgent(runtime.agents) ? "Octave no longer starts at login. A running background service keeps running." : "Octave was not set to start at login.");
    return 0;
  }
  privateServiceDirectory(directory);
  enableAgent(runtime.agents, agentCommand(runtime));
  say("Octave now starts in the background at login. Turn it off with octave service disable.");
  return 0;
}

/** Après l'installation d'une version téléchargée : le démarrage automatique, s'il est posé pour elle, suit son nouveau Node. L'ancien va disparaître. */
export async function followNode(runtime: ServiceRuntime): Promise<void> {
  if (runtime.units) await moveUnitNode(runtime.units, unitCommand(runtime));
  if (runtime.agents) moveAgentNode(runtime.agents, agentCommand(runtime));
  const previous = runtime.login?.read(), script = ` "${win32.join(runtime.home, "bin/service.ts")}" --windows-login`, at = previous?.toLowerCase().indexOf(script.toLowerCase()) ?? -1;
  if (at > 0 && /^"[^"]+\.exe"$/i.test(previous!.slice(0, at))) {
    const next = `"${runtime.node}"${previous!.slice(at)}`;
    if (next !== previous && next.length <= 260) runtime.login!.write(next);
  }
}

/** Après `octave update` : une ligne si un service de l'ancienne version tourne encore, sinon rien. */
export async function previousServiceNote({ home, directory, release }: Pick<ServiceRuntime, "home" | "directory" | "release">): Promise<string | undefined> {
  const service = await current(directory).catch(() => undefined);
  // Celui d'une autre copie n'est pas à remplacer.
  if (!service || service.status.release.home !== (release ??= currentRelease(home)).home || sameRelease(service.status.release, release)) return undefined;
  const sessions = service.status.sessions.filter(item => !item.waiting).length;
  return `${PREVIOUS} It has ${count(sessions, "open session")}. Run octave service restart to save them and use the new one.`;
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const say = (line: string) => { process.stdout.write(`${line}\n`); }, home = dirname(import.meta.dirname);
  try {
    const args = process.argv.slice(2);
    if (process.platform === "win32" && args[0] === "--windows-login") {
      if (args[1]) process.env.HARNESS_AUTH_DIR = args[1];
      args.splice(0, args.length, "start");
    }
    const directory = serviceDirectory();
    const runtime = (node: string): ServiceRuntime => ({ home, node, environment: process.env, say, directory,
      ...(process.platform === "win32" ? { login: windowsLogin() } : {}),
      ...(process.platform === "darwin" ? { agents: { directory: join(homedir(), "Library", "LaunchAgents"), uid: process.getuid!(),
        launchctl: (args: string[]) => { const { status, stderr } = spawnSync("/bin/launchctl", args, { encoding: "utf8" }); return { status, stderr: stderr ?? "" }; } } } : {}), units: userUnits() });
    if (args[0] === "--after-update") {
      const own = ownNode(home);
      if (own) try { await followNode(runtime(own)); } catch { say("Octave could not update how it starts automatically. Run octave service enable again if you use it."); }
      const note = await previousServiceNote({ home, directory });
      if (note) say(note);
    // Lancé par l'unité systemd : ce processus devient le service, avec l'environnement neutre qu'il a partout ailleurs.
    } else if (args[0] === "--foreground" && process.platform !== "win32") process.execve!(process.execPath, [process.execPath, SERVICE_ENTRY, "--reopen"], serviceEnvironment(process.env));
    else process.exitCode = await runServiceCommand(args, runtime(process.execPath));
  } catch (error) {
    process.stderr.write(`[error] ${error instanceof Error ? error.message : "Command failed."}\n`);
    process.exitCode = 1;
  }
}
