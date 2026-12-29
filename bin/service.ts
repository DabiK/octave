// `octave service` : voir, lancer et arrêter le service d'arrière-plan qui garde les sessions ouvertes, et l'inscrire à
// l'ouverture de session de macOS. bin/octave.ts lit les arguments et cède la place à ce fichier.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { currentRelease, sameRelease } from "../gui/server/release.ts";
import type { Release } from "../gui/server/release.ts";
import { ServiceBusy, ensureService, privateServiceDirectory, readService, serviceDirectory, serviceStatus, stopService, stopSession } from "../gui/server/service-client.ts";
import type { ServiceInfo, ServiceStatus } from "../gui/server/service-client.ts";
import { agentState, disableAgent, enableAgent } from "./login-agent.ts";
import type { AgentCommand, LoginAgents } from "./login-agent.ts";
import { parseServiceArgs } from "./octave.ts";

export interface ServiceRuntime {
  home: string; node: string; environment: NodeJS.ProcessEnv; say(line: string): void;
  /** Dossier du service, dans les réglages de la personne. */ directory: string;
  /** Absent hors de macOS. */ agents?: LoginAgents;
  release?: Release; entry?: string;
}

const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
const short = (path: string) => path === homedir() || path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path;
const NOT_RUNNING = "Octave is not running in the background.";
const PREVIOUS = "The background service still runs the previous version of Octave.";

/** Ce que lance l'ouverture de session : ce Node et ce dépôt, avec le dossier de réglages s'il a été choisi. */
function agentCommand({ home, node, environment, directory }: ServiceRuntime): AgentCommand {
  const settings = environment.HARNESS_AUTH_DIR?.trim();
  return { program: [node, join(home, "bin/octave.ts"), "service", "start"], environment: settings ? { HARNESS_AUTH_DIR: settings } : {}, log: join(directory, "login.log") };
}

function describe(runtime: ServiceRuntime, status: ServiceStatus | undefined): string[] {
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
  if (runtime.agents) lines.push(`Start at login: ${{ on: "on. Turn it off with octave service disable", other: "on, for another copy of Octave. Run octave service enable to use this one",
    off: "off. Turn it on with octave service enable" }[agentState(runtime.agents, agentCommand(runtime))]}`);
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
  const start = () => ensureService({ directory, environment, entry });
  /** Rend `false`, avec la marche à suivre, si un tour en cours retient l'arrêt. */
  async function stopAll(info: ServiceInfo, force: boolean, action: string): Promise<boolean> {
    say("Saving and closing the open sessions…");
    try {
      if (!await stopService(directory, info, { force })) throw new Error(`The background service (pid ${info.pid}) is still saving its sessions. Run octave service to check it, or octave service kill to end it without saving.`);
      return true;
    } catch (error) {
      if (!(error instanceof ServiceBusy)) throw error;
      say(`Nothing was stopped. ${error.message} Wait until it finishes, or run octave service ${action} --force to interrupt it.`);
      return false;
    }
  }

  if (command.action === "status") {
    for (const line of describe(runtime, (await current(directory))?.status)) say(line);
    return 0;
  }
  if (command.action === "start") {
    const joined = await start();
    say(joined.started ? startedLine(joined.status) : `Octave already runs in the background (pid ${joined.status.pid}).`);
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
    if (command.action === "restart") say(startedLine((await start()).status));
    else say(service ? `Octave no longer runs in the background.${service.status.sessions.some(item => !item.waiting) ? " Your sessions are saved." : ""}` : NOT_RUNNING);
    return 0;
  }
  if (command.action === "kill") {
    const service = await current(directory);
    if (service && !await stopService(directory, service.info, { kill: true })) throw new Error(`The background service (pid ${service.info.pid}) did not end.`);
    say(service ? "Octave no longer runs in the background. Its sessions were not saved again: they resume from their last save." : NOT_RUNNING);
    return 0;
  }
  if (!runtime.agents) throw new Error("Start at login is only available on macOS. Elsewhere, the service starts with octave.");
  if (command.action === "disable") {
    say(disableAgent(runtime.agents) ? "Octave no longer starts at login. A running background service keeps running." : "Octave was not set to start at login.");
    return 0;
  }
  privateServiceDirectory(directory);
  enableAgent(runtime.agents, agentCommand(runtime));
  say("Octave now starts in the background at login. Turn it off with octave service disable.");
  return 0;
}

/** Après `octave update` : une ligne si un service de l'ancienne version tourne encore, sinon rien. */
export async function previousServiceNote({ home, directory, release }: Pick<ServiceRuntime, "home" | "directory" | "release">): Promise<string | undefined> {
  const service = await current(directory).catch(() => undefined);
  if (!service || sameRelease(service.status.release, release ?? currentRelease(home))) return undefined;
  const sessions = service.status.sessions.filter(item => !item.waiting).length;
  return `${PREVIOUS} It has ${count(sessions, "open session")}. Run octave service restart to save them and use the new one.`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const say = (line: string) => { process.stdout.write(`${line}\n`); }, home = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  try {
    const args = process.argv.slice(2), directory = serviceDirectory();
    if (args[0] === "--after-update") {
      const note = await previousServiceNote({ home, directory });
      if (note) say(note);
    } else process.exitCode = await runServiceCommand(args, { home, node: process.execPath, environment: process.env, say, directory,
      ...(process.platform === "darwin" ? { agents: { directory: join(homedir(), "Library", "LaunchAgents"), uid: process.getuid!(),
        launchctl: (args: string[]) => { const { status, stderr } = spawnSync("/bin/launchctl", args, { encoding: "utf8" }); return { status, stderr: stderr ?? "" }; } } } : {}) });
  } catch (error) {
    process.stderr.write(`[error] ${error instanceof Error ? error.message : "Command failed."}\n`);
    process.exitCode = 1;
  }
}
