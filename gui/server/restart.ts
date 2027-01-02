// Le lanceur Node survit à Electron pour pouvoir remplacer même l’app empaquetée et ses dépendances.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { closePrivateHelper } from "../../src/windows-private.ts";
import { parentRunning } from "../../desktop/rules.mjs";
import { bundleOf, INCOMPLETE, ownNode } from "../../bin/bundle.ts";
import { lockUpdate, UpdateRefusal, type UpdatePlan } from "../../bin/update.ts";
import { HOME } from "./release.ts";
import { lastView, readService, ServiceBusy, serviceStatus, stopService, withoutResume } from "./service-client.ts";
import type { ServiceInfo } from "./service-client.ts";

interface Restart {
  directory: string; info: ServiceInfo; window: string; plan: UpdatePlan;
  cwd: string; environment: NodeJS.ProcessEnv; args: string[];
  quit(): void;
  /** La personne ferme la fenêtre pendant le téléchargement : elle renonce. */
  signal: AbortSignal;
}

/**
 * Une version téléchargée pèse des centaines de Mo : elle arrive, vérifiée, tant que la fenêtre est encore ouverte pour dire un échec.
 * Un clone n'a rien à préparer ici. `discard` efface le dossier, que la mise à jour ait eu lieu ou non.
 */
export async function downloadFirst(home: string, plan: UpdatePlan, environment: NodeJS.ProcessEnv, signal: AbortSignal): Promise<{ plan: UpdatePlan; discard(): void }> {
  if (!bundleOf(home) || plan.target === plan.before) return { plan, discard() {} };
  signal.throwIfAborted();
  const folder = mkdtempSync(join(dirname(home), ".stage-")), discard = () => { try { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Une prochaine mise à jour. */ } };
  try {
    const child = spawn(process.execPath, [join(home, "bin/release-download.ts"), "fetch", plan.target, folder], { cwd: home, windowsHide: true, env: environment, stdio: ["ignore", "pipe", "ignore"], signal });
    let text = "";
    child.stdout.setEncoding("utf8").on("data", part => { text += part; });
    await once(child, "close");
    let reply: { stage?: unknown; error?: unknown } = {};
    try { reply = JSON.parse(text); } catch { /* Arrêté net. */ }
    if (typeof reply.stage !== "string") throw new UpdateRefusal(typeof reply.error === "string" ? reply.error : "The download stopped. Nothing was installed. Try again.");
    return { plan: { ...plan, stage: reply.stage }, discard };
  } catch (error) { discard(); throw error; }
}

/** Sans force ni liste de tours à interrompre : le service revérifie l’activité et les fenêtres au moment de l’arrêt. */
export async function installAndRestart(options: Restart): Promise<void> {
  const { directory, info, window, cwd, environment, args, signal } = options;
  if (info.release.home !== HOME) throw new Error("The background service is running from another copy of Octave. Restart it first.");
  const parent = process.ppid;
  let view: string | undefined;
  // Même verrou que startService. Le processus enfant fait le travail synchrone pour laisser battre le verrou.
  const release = await lockfile.lock(directory, { lockfilePath: join(directory, "start.lock"), stale: 10_000 });
  try {
    const unlock = lockUpdate(HOME);
    try {
      // Le service le revérifie à l'arrêt ; ici, pour ne pas télécharger pour rien.
      const now = await serviceStatus(info);
      if (now && (now.windows > 1 || now.sessions.some(session => session.running))) throw new ServiceBusy(now.windows > 1 ? "Another window uses the background service." : "A turn is running.");
      const { plan, discard } = await downloadFirst(HOME, options.plan, environment, signal);
      try { signal.throwIfAborted(); await replaceInstallation(plan); } finally { discard(); }
    } finally { unlock(); }
  } finally { await release(); }

  async function replaceInstallation(plan: UpdatePlan) {
    const status = await serviceStatus(info);
    if (!status || status.stopping || readService(directory)?.instance !== info.instance || !await stopService(directory, info, { unused: window, reopen: false }))
      throw new Error("The background service did not stop. No update was installed.");
    view = lastView(status);
    options.quit();
    for (let i = 0; parentRunning(parent) && i < 200; i++) await sleep(50);
    if (parentRunning(parent) || readService(directory)) throw new Error("Octave is still running.");
    closePrivateHelper();
    const child = spawn(process.execPath, [join(HOME, "bin/desktop-update.ts"), "apply", plan.before, plan.target, ...(plan.stage ? [plan.stage] : [])],
      { cwd: HOME, windowsHide: true, env: { ...environment, GIT_TERMINAL_PROMPT: "0" }, stdio: "ignore" });
    const [code] = await once(child, "exit");
    // Nouvelle version en place, avec un élément à compléter : rouvrir, Settings → Updates le dit.
    if (code !== 0 && code !== INCOMPLETE) throw new Error("The installation did not complete.");
  }
  // Une version téléchargée apporte son Node, parfois plus récent que celui-ci.
  const node = ownNode(HOME) ?? process.execPath;
  const app = spawn(node, [join(HOME, "desktop/start.mjs"), ...withoutResume(args)], {
    cwd, detached: true, windowsHide: true, stdio: "ignore", env: { ...environment, OCTAVE_RESTART_VIEW: view, OCTAVE_HOME: HOME, OCTAVE_NODE: node },
  });
  await once(app, "spawn");
  app.unref();
  // spawn ne garantit que le lancement de Node. Vérifier qu’Electron a pu rejoindre le nouveau service.
  const deadline = Date.now() + 60_000;
  while (app.exitCode === null && app.signalCode === null && Date.now() < deadline) {
    if ((await serviceStatus(readService(directory)))?.windows) return;
    await sleep(200);
  }
  if (app.exitCode !== 0) throw new Error("Octave did not reopen.");
}

/** La page n’existe plus. Ne jamais reprendre de sortie de Git ou de npm dans la notification. */
export function reportUpdateFailure(): void {
  const message = "Octave could not finish updating and restarting. Run octave update in a terminal, then reopen Octave.";
  if (process.env.OCTAVE_DESKTOP_HIDDEN === "1") return;
  if (process.platform === "darwin") spawnSync("/usr/bin/osascript", ["-e", `display alert "Octave" message "${message}"`]);
  else if (process.platform === "win32") spawnSync(join(process.env.SystemRoot || "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show('${message}', 'Octave')`],
    { windowsHide: true, stdio: "ignore" });
  else if (spawnSync("zenity", ["--error", "--text", message]).error) spawnSync("notify-send", ["Octave", message]);
}
