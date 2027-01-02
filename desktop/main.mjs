// Fenêtre de bureau d'Octave. Electron ne fait que la fenêtre : le lanceur (gui/server/launch.ts) tourne sur le vrai Node, lancé
// dans le dossier de travail. Il relie la fenêtre au service d'arrière-plan, qui possède les moteurs : fermer la fenêtre ou
// quitter l'app n'arrête aucune session. Ce processus n'importe aucun code du dépôt.
// La page affiche des widgets écrits par l'agent : fenêtre isolée, navigation bornée à l'origine du lanceur, permissions refusées.
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from "electron";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { bundledEnvironment, bundledNode, externalLink, finderEnvironment, findHome, installedCommand, launcherFailure, launcherLink, launcherProcess, maskKey, navigationAllowed, nodeCommand, openedFromFinder, outdatedDialog, parentRunning, permissionAllowed, serviceDialog, stopServiceDialog, windowArgs, windowFrame, workFolder } from "./rules.mjs";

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
/** Arrêt demandé (fenêtre fermée, Cmd+Q, signal) : le lanceur se détache du service, puis l'app quitte. */
let quitting = false;
/** Moment de la première demande d'arrêt, et code de sortie d'un arrêt que la fenêtre décide sur un échec. */
let quittingSince = 0, failure;
/** Un Cmd+Q venu ce délai après la première demande d'arrêt (fermeture, Cmd+Q, signal, échec) quitte sans attendre le lanceur. Plus tôt, c'est la même demande, faite deux fois. */
const FORCE_AFTER_MS = 1500;

/** Ouverte depuis le Finder ou le Dock : dossier courant `/`, PATH du système, et personne pour lire le terminal. */
const windows = process.platform === "win32";
const entry = process.env.OCTAVE_DESKTOP_ENTRY === "1";
const finder = windows ? app.isPackaged && !entry : openedFromFinder(process.cwd(), process.env);
// Propre à cette fenêtre : une app ouverte depuis une session d'Octave ne doit pas en hériter.
delete process.env.OCTAVE_DESKTOP_ENTRY;
const fail = message => process.stderr.write(`[error] ${maskKey(message)}\n`);
/** Sans terminal, une boîte du système dit pourquoi l'app se ferme. Cachée pour les essais, elle s'écrit au terminal. */
function explain(title, message) {
  if (!finder) return;
  if (hidden) process.stderr.write(`[dialog] ${title}: ${maskKey(message)}\n`);
  else dialog.showErrorBox(title, maskKey(message));
}
/**
 * Pose une question dans une boîte du système et rend le numéro du bouton. Cachée pour les essais, elle s'écrit au terminal, et
 * OCTAVE_DESKTOP_ANSWER y nomme le bouton choisi ; sans elle, la réponse est celle d'Échap.
 */
async function ask(box) {
  if (hidden) {
    process.stderr.write(`[dialog] ${box.message}: ${box.detail.replaceAll("\n", " ")}\n`);
    const answer = box.buttons.indexOf(process.env.OCTAVE_DESKTOP_ANSWER);
    return answer < 0 ? box.cancelId : answer;
  }
  const options = { title: "Octave", noLink: true, ...box };
  return (await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))).response;
}
/** Échec avant la fenêtre : l'app quitte aussitôt. */
function quitWith(code, message) {
  fail(message);
  explain("Octave could not start", message);
  app.exit(code);
}
/** Échec fenêtre ou lanceur ouverts : le lanceur s'arrête d'abord. `unreachable` : il arrête aussi le service qu'il vient de lancer, si rien d'autre ne l'utilise. */
function stopWith(message, unreachable) {
  fail(message);
  explain("Octave could not start", message);
  stop(1, unreachable);
}
// Les avertissements de Node et d'Electron (« Failed to load URL … ») passent au terminal sans la clé du lien.
process.removeAllListeners("warning");
process.on("warning", warning => process.stderr.write(`${warning.name}: ${maskKey(warning.message)}\n`));

function prepare() {
  const options = windowArgs(process.argv, process.defaultApp);
  const installed = finder && !windows ? installedCommand(readInstalled()) : {};
  const home = findHome(process.env, app.getAppPath(), existsSync, installed.home);
  if (!home) throw new Error(`Octave repository not found. Run scripts/install.${windows ? "ps1" : "sh"} or set OCTAVE_HOME.`);
  const folder = windows && finder && options.folder === undefined ? undefined : workFolder(options.folder, process.cwd());
  if (folder !== undefined && (!existsSync(folder) || !statSync(folder).isDirectory())) throw new Error(`Working folder not found: ${folder}`);
  // Comme start.mjs, qui ne passe pas par ici : les clés du dépôt, jamais celles du dossier courant.
  const own = bundledNode(home, path => readFileSync(path, "utf8"), existsSync);
  const env = finder && !windows ? { OCTAVE_ENV_FILE: join(home, ".env.local"), ...finderEnvironment(process.env, homedir(), own ? { node: own } : installed, existsSync) }
    : own && !process.env.OCTAVE_NODE?.trim() ? bundledEnvironment(process.env, own) : process.env;
  return { home, node: nodeCommand(env, existsSync), launch: join(home, "gui/server/launch.ts"), env,
    ...(folder === undefined ? { folder: homedir(), args: ["--choose-folder", ...options.launcher] } : { folder, args: options.launcher }) };
}

/** Texte de la commande `octave` installée, si elle existe. */
function readInstalled() {
  try { return readFileSync(join(homedir(), ".local/bin/octave"), "utf8"); } catch { return undefined; }
}

/** Le lien passe par le canal IPC. Sa fermeture prévient le lanceur si la fenêtre disparaît. OCTAVE_WINDOW_DIALOGS dit au lanceur que cette fenêtre sait poser ses questions. */
function startLauncher({ node, launch, folder, args, env }) {
  launcher = spawn(node, [launch, ...args], { cwd: folder, ...launcherProcess(), env: { ...env, OCTAVE_WINDOW_DIALOGS: "1" }, stdio: ["ignore", "ignore", finder ? "pipe" : "inherit", "ipc"] });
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
    // Arrêté à la demande ou de lui-même (échec, service arrêté) : la fenêtre se ferme, l'erreur est au terminal.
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
  launcher.on("message", message => {
    if (quitting) return;
    if (message !== null && typeof message === "object") { void answer(message); return; }
    if (origin) return;
    const link = launcherLink(message);
    if (!link) { stopWith("The window rejected the link supplied by the launcher."); return; }
    origin = new URL(link).origin;
    openWindow(link);
  });
}

const tell = message => { if (launcher?.connected) launcher.send(message, () => { /* Lanceur déjà parti. */ }); };

/** La personne a gardé le service d'une autre version ou d'un autre dépôt : sa page vient de lui, pas de ce dépôt. */
let kept = false;
/** Ce que le menu attend de l'état du service : l'afficher, ou demander l'accord avant de l'arrêter. */
let wanted;
function askService(purpose) {
  if (wanted || !origin) return;
  wanted = purpose;
  tell({ type: "status" });
}

/** Question ou état venus du lanceur. Une réponse n'est envoyée qu'après le choix de la personne. `confirm` : un tour a commencé depuis son accord, il faut le redemander. */
async function answer(message) {
  if (message.type === "update-error") { updateReply?.({ error: message.error }); return; }
  if (message.type === "update-exit" && updateReply) {
    // Le lanceur attend notre sortie avant de reconstruire l’app. Ne pas lui envoyer SIGTERM.
    quitting = true;
    app.exit(0);
    return;
  }
  const outdated = outdatedDialog(message);
  if (outdated) {
    const { choices, ...box } = outdated;
    if (finder && !hidden) app.focus({ steal: true });
    const choice = choices[await ask(box)] ?? "cancel";
    kept = choice === "keep";
    tell({ type: "answer", choice });
  } else if (message.type === "status" && (wanted || message.confirm)) {
    if (message.confirm) wanted = "stop";
    try {
      if (wanted === "show" || message.pid === undefined) await ask(serviceDialog(message));
      else if (await ask(stopServiceDialog(message)) === 0) tell({ type: "stop" });
    } finally { wanted = undefined; }
  }
}

// Un seul contrôle à la fois. Le commit présenté par la boîte native ne vient jamais de la page.
let checking = false, checked, updateReply;
ipcMain.handle("octave:updates", async (event, action) => {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
    || !navigationAllowed(origin, event.senderFrame.url) || quitting || !launcher?.connected)
    return { error: "Updates are unavailable in this window." };
  if (checking || updateReply) return { error: "An update is already in progress." };
  checking = true;
  try {
    if (action === "version" || action === "check") {
      if (action === "check") checked = undefined;
      const result = await new Promise(done => {
        execFile(plan.node, [join(plan.home, "bin/desktop-update.ts"), action], {
          cwd: plan.home, windowsHide: true, env: { ...plan.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 60_000,
        }, (error, stdout) => {
          if (!error) try { done(JSON.parse(stdout)); return; } catch { /* Réponse illisible. */ }
          done({ error: "Could not check this installation. Check Git and your connection, then try again." });
        });
      });
      if (action === "check" && result.target) checked = result;
      return result;
    }
    if (action !== "install" || !checked) return { error: "Check for updates first." };
    const choice = await ask({ type: "question", message: `Install Octave ${checked.target.slice(0, 10)} and restart?`,
      detail: "Octave will save and close idle sessions, quit, install the version from GitHub and reopen. The last local thread, if available, opens without running a turn. Other sessions stay in the sidebar. Copy unsent drafts first: they won’t be available if the port changes. Close other windows and terminal sessions first. The update may take several minutes.",
      buttons: ["Update and restart", "Cancel"], defaultId: 1, cancelId: 1 });
    if (choice !== 0 || quitting || !launcher?.connected) return { cancelled: true };
    return await new Promise(done => {
      updateReply = done;
      tell({ type: "install-update", plan: checked });
    });
  } finally { checking = false; updateReply = undefined; }
});

function openWindow(link) {
  window = new BrowserWindow({
    width: 1280, height: 860, minWidth: 640, minHeight: 480, show: false, title: "Octave", ...(process.platform === "darwin" ? {} : { icon: ICON }),
    ...windowFrame(process.platform, kept),
    webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      webviewTag: false, webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false, spellcheck: false, safeDialogs: true,
      // Cachée pour les essais, la page tourne comme dans une fenêtre affichée : minuteries non ralenties, visibilité « visible ».
      backgroundThrottling: !hidden },
  });
  window.once("ready-to-show", () => { if (!hidden) window?.show(); });
  window.on("closed", () => { window = undefined; stop(); });
  // Une autre navigation de la page remplace le premier chargement (ERR_ABORTED) : ce n'est pas un échec.
  window.loadURL(link).catch(error => {
    if (quitting || error.code === "ERR_ABORTED") return;
    stopWith(`Could not reach the launcher page (${error.code ?? "unknown error"}).`, true);
  });
}

const running = () => launcher !== undefined && launcher.exitCode === null && launcher.signalCode === null;

/** Fenêtre fermée ou échec : fermeture du canal sous Windows (SIGTERM tue sans préavis), SIGTERM ailleurs. Le lanceur se détache du service ; l'app quitte à sa sortie. Les sessions restent ouvertes. */
function stop(status, unreachable) {
  failure ??= status;
  if (quitting) return;
  quitting = true;
  quittingSince = Date.now();
  if (running() && unreachable) tell({ type: "unreachable" });
  else if (running() && windows) { if (launcher.connected) launcher.disconnect(); }
  else if (running()) launcher.kill("SIGTERM");
  else app.exit(failure ?? 0);
}

/** Cmd+Q. Répété pendant une sortie qui traîne, il quitte sans attendre : le lanceur s'arrêtera à la fermeture du canal IPC. */
function quit() {
  if (!quitting || !running() || Date.now() - quittingSince < FORCE_AFTER_MS) { stop(); return; }
  fail("The launcher is still closing. The window will close now. Run octave service to see your open sessions.");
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
    if (target) shell.openExternal(target).catch(() => fail("Could not open the link in your browser."));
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
    const service = [{ id: "service-status", label: "Background Service…", click: () => askService("show") },
      { id: "service-stop", label: "Stop Background Service…", click: () => askService("stop") }, { type: "separator" }];
    // Sous macOS, le menu de l'app reprend celui du système, avec le service en plus : quitter l'app le laisse tourner.
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      process.platform === "darwin" ? { label: "Octave", submenu: [{ role: "about" }, { type: "separator" }, ...service, { role: "services" }, { type: "separator" },
        { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] } : { label: "File", submenu: [...service, { role: "quit" }] },
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
    startLauncher(plan);
    // Sur Windows Ctrl+C ferme start.mjs, sans atteindre l'app détachée. Même fermeture qu'avec le menu.
    if (windows && entry) {
      const parent = process.ppid;
      const check = setInterval(() => { if (!parentRunning(parent)) { clearInterval(check); stop(); } }, 500);
      check.unref();
    }
  }, error => { fail(error.message); app.exit(1); });
}
