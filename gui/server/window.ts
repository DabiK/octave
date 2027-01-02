// Lien entre une fenêtre Electron et le service d'arrière-plan. Electron le lance sur le vrai Node, dans le dossier de travail :
// il rejoint ou démarre le service, reçoit le lien de la page et le remet à la fenêtre par IPC. Il vit autant que la fenêtre ;
// sa fin ne touche ni au service, ni aux moteurs, ni aux tours en cours.
import { join, resolve } from "node:path";
import { UpdateRefusal, type UpdatePlan } from "../../bin/update.ts";
import { installAndRestart, reportUpdateFailure } from "./restart.ts";
import { currentRelease, HOME, sameRelease } from "./release.ts";
import type { Release } from "./release.ts";
import { ServiceBusy, ensureService, lastView, openWindow, serviceDirectory, serviceStatus, stopService } from "./service-client.ts";
import type { Joined, ServiceInfo, ServiceLauncher, ServiceStatus } from "./service-client.ts";

/** Ce que la fenêtre peut demander, et la question que ce processus lui pose. Un lien reste une simple chaîne. */
export interface OutdatedService { type: "outdated"; sessions: number; running: number; windows: number; /** Autre dépôt d'Octave, s'il ne vient pas de celui-ci. */ otherHome?: string }
export type OutdatedChoice = "restart" | "keep" | "cancel";

export interface WindowOptions { port?: number; chooseFolder?: true; engine: string[]; cwd?: string; environment?: NodeJS.ProcessEnv;
  directory?: string; release?: Release; entry?: string; launch?: ServiceLauncher }

const LOST = "The background service stopped unexpectedly. Reopen Octave, then resume your sessions from the sidebar.";
const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
const say = (text: string) => { process.stderr.write(`${text}\n`); };
const sessionsOf = (status: ServiceStatus) => status.sessions.filter(item => !item.waiting);
const runningIn = (status: ServiceStatus | undefined) => (status?.sessions ?? []).filter(item => item.running && item.id).map(item => item.id!);

export async function runWindow(options: WindowOptions): Promise<number> {
  const cwd = options.cwd ?? process.cwd(), directory = options.directory ?? serviceDirectory();
  const { OCTAVE_WINDOW_DIALOGS, OCTAVE_RESTART_VIEW, ...environment } = options.environment ?? process.env;
  const closed = new AbortController(), stream = new AbortController();
  const close = () => { closed.abort(); stream.abort(); };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, close);
  process.once("disconnect", close);
  if (!process.connected) close();

  let info: ServiceInfo | undefined, window: string | undefined, started = false, abandoned = false;
  let answer: ((choice: OutdatedChoice) => void) | undefined;
  /** Tours en cours que la fenêtre a montrés à la personne : son accord ne vaut que pour eux. */
  let running: string[] = [];
  let installing: Promise<void> | undefined;
  process.on("message", message => {
    const { type, choice } = (message ?? {}) as { type?: unknown; choice?: unknown };
    if (type === "answer" && (choice === "restart" || choice === "keep" || choice === "cancel")) answer?.(choice);
    else if (type === "status") void describe(false);
    else if (type === "stop" && !installing) void requestStop();
    else if (type === "install-update" && !installing && info && window && OCTAVE_WINDOW_DIALOGS === "1") {
      const plan = (message as { plan: UpdatePlan }).plan;
      let quitting = false;
      installing = installAndRestart({ directory, info, window, plan, cwd, environment, args: process.argv.slice(2), signal: closed.signal,
        quit: () => { quitting = true; tell({ type: "update-exit" }); },
      }).catch(error => {
        if (quitting) reportUpdateFailure();
        else tell({ type: "update-error", error: error instanceof UpdateRefusal ? error.message : error instanceof ServiceBusy ? `${error.message} Close other windows and wait for all turns to finish.`
          : "Could not stop this installation’s background service. Restart Octave and try again." });
      }).finally(() => { installing = undefined; });
    }
    else if (type === "unreachable") { abandoned = true; close(); }
  });
  let view = OCTAVE_RESTART_VIEW;
  const tell = (message: unknown) => { if (process.connected) process.send!(message, () => { /* Fenêtre déjà partie. */ }); };

  /** `confirm` : la fenêtre doit redemander l'accord, un tour a commencé depuis sa question. */
  async function describe(confirm: boolean): Promise<void> {
    const status = await serviceStatus(info).catch(() => undefined);
    running = runningIn(status);
    tell({ type: "status", ...(confirm ? { confirm } : {}), ...(status ? { pid: status.pid, startedAt: status.startedAt, windows: status.windows,
      sessions: sessionsOf(status).map(({ id, folder, running }) => ({ id, folder, running })) } : {}) });
  }
  /** La fenêtre a déjà montré ce qui s'arrête et obtenu l'accord de la personne. */
  async function requestStop(): Promise<void> {
    if (!info) return;
    try { await stopService(directory, info, { interrupt: running }); }
    catch (error) {
      if (error instanceof ServiceBusy) return describe(true);
      say(`[error] ${error instanceof Error ? error.message : "Could not stop the background service."}`);
    }
  }

  /** Un service lancé par une autre version d'Octave : rien à perdre, il est remplacé ; sinon la personne choisit. */
  async function joinService(): Promise<Joined | undefined> {
    const release = options.release ?? currentRelease();
    for (;;) {
      const joined = await ensureService({ directory, environment, port: options.port, entry: options.entry, launch: options.launch, signal: closed.signal });
      if (sameRelease(joined.status.release, release)) return joined;
      const sessions = sessionsOf(joined.status);
      running = runningIn(joined.status);
      let choice: OutdatedChoice = "restart";
      if (sessions.length || joined.status.windows) {
        if (OCTAVE_WINDOW_DIALOGS !== "1") {
          say("Octave's background service still runs a previous version. Run octave service restart when its sessions can close.");
          return joined;
        }
        const otherHome = joined.info.release.home === release.home ? undefined : joined.info.release.home;
        choice = await new Promise<OutdatedChoice>(done => {
          answer = done;
          if (closed.signal.aborted) done("cancel");
          closed.signal.addEventListener("abort", () => done("cancel"), { once: true });
          tell({ type: "outdated", sessions: sessions.length, running: running.length, windows: joined.status.windows, ...(otherHome ? { otherHome } : {}) } satisfies OutdatedService);
        });
      }
      if (choice === "keep") return joined;
      if (choice === "cancel") return undefined;
      // Un tour commencé pendant la question n'a pas été montré : le service refuse, et la question revient avec le nouveau compte.
      try {
        const current = await serviceStatus(joined.info);
        if (!current || current.stopping || current.windows !== joined.status.windows || sessionsOf(current).length !== sessions.length) continue;
        if (!await stopService(directory, joined.info, { interrupt: running, windows: joined.status.windows, reopen: false }))
          throw new Error("The background service did not stop. Try again when it has finished saving.");
        view = joined.info.release.home === release.home && !options.engine.length ? lastView(current) : undefined;
      }
      catch (error) { if (!(error instanceof ServiceBusy)) throw error; }
    }
  }

  /** Dit au terminal ce qui reste. Un service lancé pour une fenêtre qui n'a pas pu s'ouvrir ne reste pas, lui. */
  async function farewell(): Promise<void> {
    if (!info) return;
    try {
      if (abandoned && started && window) { await stopService(directory, info, { unused: window }); return; }
      const status = await serviceStatus(info);
      if (!status || status.stopping) return;
      const turns = runningIn(status).length;
      say(`Octave keeps running in the background with ${count(sessionsOf(status).length, "open session")}${turns ? ` (${turns} running a turn)` : ""}. Run octave service to see it, octave service stop to stop it.`);
    } catch { /* Service occupé ou parti : rien à ajouter. */ }
  }

  let shown: string | undefined;
  try {
    const joined = await joinService();
    if (!joined) return 0;
    ({ info, started } = joined);
    if (options.port !== undefined && options.port !== 0 && options.port !== joined.status.port)
      say(`The background service already uses port ${joined.status.port}. --port ${options.port} applies the next time it starts.`);
    if (options.chooseFolder && options.engine.includes("--resume")) say("--resume needs a project folder. Choose one, then open the session from the sidebar.");
    // Les clés du dépôt, jamais celles du projet ouvert, même lancé sans la commande octave.
    const envFile = environment.OCTAVE_ENV_FILE?.trim() ? resolve(cwd, environment.OCTAVE_ENV_FILE.trim()) : join(HOME, ".env.local");
    for await (const event of openWindow(info, { ...(options.chooseFolder || view && view === OCTAVE_RESTART_VIEW ? {} : { folder: cwd }), flags: options.engine, view, environment, envFile }, stream.signal)) {
      if (event.type === "opened") window = event.window;
      else if (event.type === "log") { say(event.line); if (event.line.startsWith("[error] ")) shown = event.line; }
      else if (event.type === "link") tell(event.link);
      else if (event.type === "stopping") return 0;
      else if (event.type === "error") { abandoned = true; throw new Error(event.message.replace(/^Engine stopped: /, "")); }
    }
    throw new Error(LOST);
  } catch (error) {
    if (closed.signal.aborted) return 0;
    // Connexion coupée : seul un service tué laisse sa réponse en plan.
    const message = `[error] ${window && !abandoned ? LOST : error instanceof Error ? error.message : "Could not open the window."}`;
    if (message !== shown) say(message);
    return 1;
  } finally {
    // Service arrêté ou page partie : un téléchargement en cours n'a plus d'objet.
    close();
    if (installing) await installing;
    else await farewell();
    if (process.connected) process.disconnect();
  }
}
