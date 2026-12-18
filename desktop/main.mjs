// Fenêtre de bureau d'Octave. Electron ne fait que la fenêtre : le lanceur (gui/server/launch.ts) et ses moteurs tournent
// sur le vrai Node, qu'il lance dans le dossier de travail. Ce processus n'importe aucun code du dépôt.
// La page affiche des widgets écrits par l'agent : fenêtre isolée, navigation bornée à l'origine du lanceur, permissions refusées.
import { app, BrowserWindow, Menu, session, shell } from "electron";
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { externalLink, findHome, isLinkLine, linkFromLine, maskKey, navigationAllowed, nodeCommand, permissionAllowed, windowArgs, workFolder } from "./rules.mjs";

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

const fail = message => process.stderr.write(`[erreur] ${maskKey(message)}\n`);
// Les avertissements de Node et d'Electron (« Failed to load URL … ») passent au terminal sans la clé du lien.
process.removeAllListeners("warning");
process.on("warning", warning => process.stderr.write(`${warning.name}: ${maskKey(warning.message)}\n`));

function prepare() {
  const options = windowArgs(process.argv, process.defaultApp);
  const home = findHome(process.env, app.getAppPath(), existsSync);
  if (!home) throw new Error("Dépôt d’Octave introuvable : définissez OCTAVE_HOME.");
  const folder = workFolder(options.folder, process.cwd());
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`Dossier de travail introuvable : ${folder}`);
  return { node: nodeCommand(process.env), launch: join(home, "gui/server/launch.ts"), folder, args: options.launcher };
}

/** Le lanceur garde la sortie d'erreur du terminal ; sa sortie standard ne porte que ses liens, son entrée standard reste ouverte tant que l'app vit. */
function startLauncher({ node, launch, folder, args }) {
  launcher = spawn(node, [launch, "--no-open", "--link-json", ...args], { cwd: folder, env: process.env, stdio: ["pipe", "pipe", "inherit"] });
  launcher.once("error", error => {
    fail(`Lancement de ${node} impossible (${error.message}). Définissez OCTAVE_NODE : un Node 24 ou plus récent.`);
    app.exit(1);
  });
  launcher.once("exit", (code, signal) => {
    // Arrêté à la demande ou de lui-même (échec, moteurs arrêtés) : la fenêtre se ferme, l'erreur est au terminal.
    const requested = quitting;
    quitting = true;
    if (code === null && !requested) fail(`Lanceur arrêté par ${signal}.`);
    if (window && !window.isDestroyed()) window.destroy();
    app.exit(failure ?? code ?? (requested ? 0 : 1));
  });
  createInterface({ input: launcher.stdout }).on("line", line => {
    const link = linkFromLine(line);
    if (!link) {
      // Un lien que la fenêtre refuse (port implicite, autre hôte) : échec, sans afficher sa clé.
      if (isLinkLine(line)) { fail("Le lanceur a donné un lien que la fenêtre refuse."); stop(1); }
      else if (line.trim()) process.stdout.write(`${maskKey(line)}\n`);
      return;
    }
    // Un seul lien ouvre la fenêtre : la page change ensuite de moteur en naviguant dans la même origine.
    if (window || quitting) return;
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
    fail(`Page du lanceur injoignable (${error.code ?? "erreur inconnue"}).`);
    stop(1);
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

/** Cmd+Q. Répété pendant un arrêt qui traîne, il quitte sans attendre : le lanceur s'arrêtera à la fermeture de son entrée standard. */
function quit() {
  if (!quitting || !running() || Date.now() - quittingSince < FORCE_AFTER_MS) { stop(); return; }
  fail("Le lanceur ne s’est pas encore arrêté : la fenêtre quitte sans l’attendre, il arrêtera ses moteurs de lui-même.");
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
    if (target) shell.openExternal(target).catch(() => fail(`Ouverture impossible dans le navigateur : ${target}`));
    return { action: "deny" };
  });
});

// Electron change le premier SIGINT, SIGTERM ou SIGHUP en app.quit(), comme Cmd+Q, sans passer par process.on ;
// le signal suivant tue l'app, et le lanceur s'arrête alors à la fermeture de son entrée standard.
app.on("before-quit", event => {
  if (running()) { event.preventDefault(); quit(); }
});
app.on("window-all-closed", () => stop());

let plan;
try { plan = prepare(); } catch (error) { fail(error.message); app.exit(2); }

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
