// Fenêtre de bureau d'Octave. Electron ne fait que la fenêtre : le lanceur (gui/server/launch.ts) et ses moteurs tournent
// sur le vrai Node, qu'il lance dans le dossier de travail. Ce processus n'importe aucun code du dépôt.
// La page affiche des widgets écrits par l'agent : fenêtre isolée, navigation bornée à l'origine du lanceur, permissions refusées.
import { app, BrowserWindow, dialog, Menu, session, shell } from "electron";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { externalLink, finderEnvironment, findHome, installedCommand, launcherFailure, launcherLink, maskKey, navigationAllowed, nodeCommand, openedFromFinder, permissionAllowed, windowArgs, workFolder } from "./rules.mjs";

app.setName("Octave");
app.enableSandbox();

/** Réservée aux essais : la fenêtre ne s'affiche jamais, l'app ne prend pas le focus et reste hors du Dock. La page est quand même dessinée. */
const hidden = process.env.OCTAVE_DESKTOP_HIDDEN === "1";
if (hidden) app.dock?.hide();

/** Icône d'Octave (icon/make-icon.mjs) : Dock en développement, fenêtre sous Linux et Windows. L'app empaquetée a la sienne. */
const ICON = join(import.meta.dirname, "icon", "octave.png");

/** Origine du lanceur, fixée par son premier lien : http://127.0.0.1:port. */
let origin;
let window;
let launcher;
/** Arrêt demandé (fenêtre fermée, Cmd+Q, signal) : le lanceur arrête ses moteurs, puis l'app quitte. */
let quitting = false;
/** Moment de la première demande d'arrêt, et code de sortie d'un arrêt que la fenêtre décide sur un échec. */
let quittingSince = 0, failure;
/** Un Cmd+Q venu ce délai après la première demande d'arrêt (fermeture, Cmd+Q, signal, échec) quitte sans attendre le lanceur. Plus tôt, c'est la même demande, faite deux fois. */
const FORCE_AFTER_MS = 1500;

/** Ouverte depuis le Finder ou le Dock : dossier courant `/`, PATH du système, et personne pour lire le terminal. */
const finder = openedFromFinder(process.cwd(), process.env);
// Propre à cette fenêtre : une app ouverte depuis une session d'Octave ne doit pas en hériter.
delete process.env.OCTAVE_DESKTOP_ENTRY;
const fail = message => process.stderr.write(`[error] ${maskKey(message)}\n`);
/** Sans terminal, une boîte du système dit pourquoi l'app se ferme. Cachée pour les essais, elle s'écrit au terminal. */
function explain(title, message) {
  if (!finder) return;
  if (hidden) process.stderr.write(`[dialog] ${title}: ${maskKey(message)}\n`);
  else dialog.showErrorBox(title, maskKey(message));
}
/** Échec avant la fenêtre : l'app quitte aussitôt. */
function quitWith(code, message) {
  fail(message);
  explain("Octave could not start", message);
  app.exit(code);
}
/** Échec fenêtre ou lanceur ouverts : le lanceur s'arrête d'abord. */
function stopWith(message) {
  fail(message);
  explain("Octave could not start", message);
  stop(1);
}
// Les avertissements de Node et d'Electron (« Failed to load URL … ») passent au terminal sans la clé du lien.
process.removeAllListeners("warning");
process.on("warning", warning => process.stderr.write(`${warning.name}: ${maskKey(warning.message)}\n`));

function prepare() {
  const options = windowArgs(process.argv, process.defaultApp);
  const installed = finder ? installedCommand(readInstalled()) : {};
  const home = findHome(process.env, app.getAppPath(), existsSync, installed.home);
  if (!home) throw new Error("Octave repository not found. Run scripts/install.sh or set OCTAVE_HOME.");
  const folder = workFolder(options.folder, process.cwd());
  if (folder !== undefined && (!existsSync(folder) || !statSync(folder).isDirectory())) throw new Error(`Working folder not found: ${folder}`);
  // Comme start.mjs, qui ne passe pas par ici : les clés du dépôt, jamais celles du dossier courant.
  const env = finder ? { OCTAVE_ENV_FILE: join(home, ".env.local"), ...finderEnvironment(process.env, homedir(), installed, existsSync) } : process.env;
  return { node: nodeCommand(env), launch: join(home, "gui/server/launch.ts"), env,
    ...(folder === undefined ? { folder: homedir(), args: ["--choose-folder", ...options.launcher] } : { folder, args: options.launcher }) };
}

/** Texte de la commande `octave` installée, si elle existe. */
function readInstalled() {
  try { return readFileSync(join(homedir(), ".local/bin/octave"), "utf8"); } catch { return undefined; }
}

/** Le lien passe par le canal IPC. Sa fermeture prévient le lanceur si la fenêtre disparaît. */
function startLauncher({ node, launch, folder, args, env }) {
  launcher = spawn(node, [launch, ...args], { cwd: folder, env, stdio: ["ignore", "ignore", finder ? "pipe" : "inherit", "ipc"] });
  // Sans terminal, la dernière erreur du lanceur explique la fermeture.
  let reason;
  if (launcher.stderr) createInterface({ input: launcher.stderr }).on("line", line => {
    process.stderr.write(`${line}\n`);
    reason = /^\[error\] (.+)$/.exec(line)?.[1] ?? reason;
  });
  launcher.once("error", error => {
    quitWith(1, `Could not start ${node} (${error.message}). Set OCTAVE_NODE to Node.js 24 or later.`);
  });
  launcher.once("exit", (code, signal) => {
    // Arrêté à la demande ou de lui-même (échec, moteurs arrêtés) : la fenêtre se ferme, l'erreur est au terminal.
    const requested = quitting;
    quitting = true;
    if (code === null && !requested) fail(`Launcher stopped by ${signal}.`);
    if (window && !window.isDestroyed()) window.destroy();
    const leave = () => {
      const failed = requested ? undefined : launcherFailure(code, signal, reason);
      if (failed) explain("Octave stopped", failed);
      app.exit(failure ?? code ?? (requested ? 0 : 1));
    };
    // Sa dernière erreur peut arriver juste après sa sortie : l'attendre, sans rester bloqué si un de ses enfants garde le canal.
    if (!launcher.stderr || launcher.stderr.closed) { leave(); return; }
    const late = setTimeout(leave, 500);
    launcher.stderr.once("close", () => { clearTimeout(late); leave(); });
  });
  launcher.once("message", message => {
    if (quitting) return;
    const link = launcherLink(message);
    if (!link) { stopWith("The window rejected the link supplied by the launcher."); return; }
    origin = new URL(link).origin;
    openWindow(link);
  });
}

function openWindow(link) {
  window = new BrowserWindow({
    width: 1280, height: 860, minWidth: 640, minHeight: 480, show: false, title: "Octave", ...(process.platform === "darwin" ? {} : { icon: ICON }),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      webviewTag: false, webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false, spellcheck: false, safeDialogs: true,
      // Cachée pour les essais, la page tourne comme dans une fenêtre affichée : minuteries non ralenties, visibilité « visible ».
      backgroundThrottling: !hidden },
  });
  window.once("ready-to-show", () => { if (!hidden) window?.show(); });
  window.on("closed", () => { window = undefined; stop(); });
  // Une autre navigation de la page remplace le premier chargement (ERR_ABORTED) : ce n'est pas un échec.
  window.loadURL(link).catch(error => {
    if (quitting || error.code === "ERR_ABORTED") return;
    stopWith(`Could not reach the launcher page (${error.code ?? "unknown error"}).`);
  });
}

const running = () => launcher !== undefined && launcher.exitCode === null && launcher.signalCode === null;

/** Fenêtre fermée ou échec : SIGTERM au lanceur, qui arrête ses moteurs et leurs kernels ; l'app quitte à sa sortie. */
function stop(status) {
  failure ??= status;
  if (quitting) return;
  quitting = true;
  quittingSince = Date.now();
  if (running()) launcher.kill("SIGTERM");
  else app.exit(failure ?? 0);
}

/** Cmd+Q. Répété pendant un arrêt qui traîne, il quitte sans attendre : le lanceur s'arrêtera à la fermeture du canal IPC. */
function quit() {
  if (!quitting || !running() || Date.now() - quittingSince < FORCE_AFTER_MS) { stop(); return; }
  fail("The launcher is still shutting down. The window will close now and the launcher will stop its engines.");
  app.exit(1);
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", event => { if (!navigationAllowed(origin, event.url)) event.preventDefault(); });
  contents.on("will-redirect", event => { if (!navigationAllowed(origin, event.url)) event.preventDefault(); });
  // Cadres (widgets) : la page de l'origine ou un cadre vide, jamais une autre adresse.
  contents.on("will-frame-navigate", event => {
    if (!event.isMainFrame && !navigationAllowed(origin, event.url) && event.url !== "about:blank" && event.url !== "about:srcdoc") event.preventDefault();
  });
  contents.on("will-attach-webview", event => event.preventDefault());
  // target=_blank (liens du fil, page de connexion) : navigateur du système pour une adresse web, jamais une fenêtre Electron.
  contents.setWindowOpenHandler(({ url }) => {
    const target = externalLink(url);
    if (target) shell.openExternal(target).catch(() => fail(`Could not open in the browser: ${target}`));
    return { action: "deny" };
  });
});

// Electron change le premier SIGINT, SIGTERM ou SIGHUP en app.quit(), comme Cmd+Q, sans passer par process.on ;
// le signal suivant tue l'app, et le lanceur s'arrête alors à la fermeture du canal IPC.
app.on("before-quit", event => {
  if (running()) { event.preventDefault(); quit(); }
});
app.on("window-all-closed", () => stop());

let plan;
try { plan = prepare(); } catch (error) { quitWith(2, error.message); }

if (plan) {
  app.whenReady().then(() => {
    const permissions = session.defaultSession;
    permissions.setPermissionRequestHandler((_contents, permission, callback, details) =>
      callback(permissionAllowed(origin, permission, details.requestingUrl ?? "", details.isMainFrame)));
    permissions.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
      permissionAllowed(origin, permission, details.requestingUrl ?? requestingOrigin, details.isMainFrame));
    permissions.setDevicePermissionHandler(() => false);
    permissions.on("will-download", event => event.preventDefault());
    if (!app.isPackaged && !hidden) app.dock?.setIcon(ICON);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" }] : [{ role: "fileMenu" }]),
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
    startLauncher(plan);
  }, error => { fail(error.message); app.exit(1); });
}
