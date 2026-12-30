// `octave` dans un terminal : l'écran devient une fenêtre du service d'arrière-plan. Les sessions sont donc celles de l'app, dans
// les deux sens, et continuent quand le terminal se ferme. Rien ici ne demande la page web ni Electron : un serveur suffit.
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { currentRelease, sameRelease } from "../gui/server/release.ts";
import type { Release } from "../gui/server/release.ts";
import type { LauncherHome } from "../gui/server/launch.ts";
import { unitCommand, unitLauncher, userUnits } from "../gui/server/boot-unit.ts";
import { ServiceBusy, askBots, askSessions, ensureService, openWindow, serviceDirectory, stopService, stopSession } from "../gui/server/service-client.ts";
import type { Joined, OpenedSession, ServiceInfo, ServiceLauncher } from "../gui/server/service-client.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { findEngine } from "../src/engine/discovery.ts";
import type { AttachedSession, SessionRow, Sessions } from "../src/engine/sessions.ts";
import { runEngineTui } from "../src/engine/tui-client.ts";

export interface ChatOptions {
  home: string; cwd: string; environment: NodeJS.ProcessEnv; flags: string[]; say(line: string): void;
  /** Question à la personne avant l'écran. `true` : oui. */ ask(question: string): Promise<boolean>;
  directory?: string; entry?: string; release?: Release; tui?: typeof runEngineTui;
  /** Le service démarre avec la machine, et rouvre ses sessions. */ launch?: ServiceLauncher;
}
const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
const short = (path: string) => path === homedir() || path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path;
const attached = ({ directory, folder, name }: OpenedSession): AttachedSession => ({ engine: findEngine("", directory), folder, ...(name ? { name } : {}) });

/** Les sessions du service, au nom d'une fenêtre ouverte. */
export function serviceSessions(info: ServiceInfo, window: string): Sessions & { tell(line: string): void } {
  let listener: ((line: string) => void) | undefined;
  return {
    async list() {
      const home = await askSessions<LauncherHome>(info, window, "/sessions"), live = new Set(home.live), running = new Set(home.running);
      const rows = (items: LauncherHome["sessions"] = []): SessionRow[] => items.map(({ id, folder, name, title, lastActivityAt, startedAt }) => ({ id, folder, at: lastActivityAt ?? startedAt,
        state: running.has(id) ? "running" : live.has(id) ? "open" : "saved", ...(name ?? title ? { title: name ?? title } : {}) }));
      return { sessions: rows(home.sessions), archived: rows(home.archived), trashed: rows(home.trashed) };
    },
    async open(request) { return attached(await askSessions<OpenedSession>(info, window, "/open", request)); },
    async leaveBlank(session) { return (await askSessions<{ closed: boolean }>(info, window, "/leave", { session })).closed; },
    async rename(session, name) { await askSessions(info, window, "/rename", { session, name }); },
    async close(session) {
      try { await stopSession(info, session, false); }
      catch (error) { throw error instanceof ServiceBusy ? new AgentRunError("This session is running a turn. Open it and press Ctrl+C first.") : error; }
    },
    async file(session, action) { await askSessions(info, window, "/manage", { action, sessions: [session] }); },
    bots: { ask: request => askBots(info, request as never) as Promise<never>, async open(bot, signal) { return attached(await askBots(info, { action: "open", bot }, window, signal)); } },
    listen(next) { listener = next; },
    tell(line) { listener?.(line); },
  };
}

/** Un service d'une autre version : rien à perdre, il est remplacé ; sinon la personne choisit, ses sessions étant sauvegardées d'abord. */
async function joinService(options: ChatOptions, directory: string): Promise<Joined> {
  for (let restarts = 0; ;) {
    // Relue à chaque passage : le code peut changer pendant la question. La page que sert le service n'intéresse pas un terminal.
    const { page: _page, ...release } = options.release ?? currentRelease(options.home);
    const joined = await ensureService({ directory, environment: options.environment, entry: options.entry, launch: options.launch }), { status } = joined;
    if (sameRelease(status.release, release)) return joined;
    if (restarts === 3) throw new AgentRunError("The background service still runs another version after three restarts. Wait until Octave's own files stop changing, then try again.");
    const reopen = (process.platform === "win32" || !!options.launch) && status.reopens === true;
    const sessions = status.sessions.filter(item => !item.waiting && !item.closing), running = sessions.filter(item => item.running && item.id).map(item => item.id!);
    if (sessions.length || status.windows) {
      const which = status.release.home === release.home ? "the previous version" : `another copy, in ${short(status.release.home)}`;
      options.say(`Octave's background service still runs ${which}. It has ${count(sessions.length, "open session")}${running.length ? ` (${running.length} running a turn)` : ""} and ${count(status.windows, "open window")}.`);
      const steps = [...(running.length ? ["interrupt the running work"] : []), ...(sessions.length ? [reopen ? "save its sessions and reopen them" : "save and close its sessions"] : []), ...(status.windows ? ["close its windows"] : [])];
      if (!await options.ask(`Switch to this version? This will ${steps.length > 1 ? `${steps.slice(0, -1).join(", ")} and ${steps.at(-1)}` : steps[0]}.`))
        throw new AgentRunError("Nothing was changed. Run octave service restart when its sessions can close, or octave --chat for a chat outside the service.");
    }
    // Un tour commencé pendant la question n'a pas été montré : le service refuse, et la question revient avec le nouveau compte.
    options.say("Restarting the background service.");
    try { if (!await stopService(directory, joined.info, { interrupt: running, reopen })) throw new AgentRunError("The background service is still saving its sessions. Try again in a moment."); restarts++; }
    catch (error) { if (!(error instanceof ServiceBusy)) throw error; }
  }
}

export async function runChat(options: ChatOptions): Promise<number> {
  const { cwd, environment, flags, say } = options, directory = options.directory ?? serviceDirectory(), closed = new AbortController();
  const { info, started } = await joinService(options, directory);
  // Les clés du dépôt d'Octave, jamais celles du projet ouvert.
  const envFile = environment.OCTAVE_ENV_FILE?.trim() ? resolve(cwd, environment.OCTAVE_ENV_FILE.trim()) : join(options.home, ".env.local");
  const events = openWindow(info, { terminal: true, folder: cwd, flags, environment, envFile }, closed.signal);
  let window: string | undefined, screen: Promise<number> | undefined, sessions: ReturnType<typeof serviceSessions> | undefined;
  try {
    for await (const event of events) {
      if (event.type === "opened") sessions = serviceSessions(info, window = event.window);
      else if (event.type === "log") { if (screen) sessions!.tell(event.line); else say(event.line); }
      else if (event.type === "error") throw new AgentRunError(event.message.replace(/^Engine stopped: /, ""));
      else if (event.type === "session") {
        const { engine, folder, name } = attached(event.session);
        screen = (options.tui ?? runEngineTui)(engine, { folder, ...(name ? { name } : {}), sessions });
        // L'écran vit autant que la fenêtre : la quitter ferme ce flux, donc la boucle.
        void screen.finally(() => closed.abort()).catch(() => { /* Rendu plus bas. */ });
      }
    }
  } catch (error) {
    // Le flux coupé pendant l'écran ne l'arrête pas : le moteur lui dit lui-même ce qui lui arrive.
    if (!screen) {
      if (started && window) await stopService(directory, info, { unused: window }).catch(() => { /* Une autre fenêtre l'a rejoint. */ });
      throw error;
    }
  }
  if (!screen) throw new AgentRunError("The background service stopped before the session opened. Try again.");
  return screen;
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const say = (line: string) => { process.stderr.write(`${line}\n`); };
  const home = dirname(import.meta.dirname), environment = process.env;
  try {
    process.exitCode = await runChat({ home, launch: unitLauncher(userUnits(), unitCommand({ home, node: process.execPath, environment, directory: serviceDirectory() })), cwd: process.cwd(), environment, flags: process.argv.slice(2), say,
      async ask(question) {
        const reader = createInterface({ input: process.stdin, output: process.stderr });
        try { return /^y(es)?$/i.test((await reader.question(`${question} [y/N] `)).trim()); } finally { reader.close(); }
      } });
  } catch (error) {
    say(`[error] ${error instanceof Error ? error.message : "Could not open the terminal chat."}`);
    process.exitCode = 1;
  }
}
