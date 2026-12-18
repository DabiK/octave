// Fenêtre de bureau d'Octave. Electron ne fait que la fenêtre : le lanceur (gui/server/launch.ts) et ses moteurs tournent
// sur le vrai Node, qu'il lance dans le dossier de travail. Ce processus n'importe aucun code du dépôt.
// La page affiche des widgets écrits par l'agent : fenêtre isolée, navigation bornée à l'origine du lanceur, permissions refusées.
import { app, BrowserWindow, Menu, session, shell } from "electron";
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { externalLink, findHome, linkFromLine, navigationAllowed, nodeCommand, permissionAllowed, windowArgs } from "./rules.mjs";

app.setName("Octave");
app.enableSandbox();

/** Icône d'Octave (icon/make-icon.mjs) : Dock en développement, fenêtre sous Linux et Windows. L'app empaquetée a la sienne. */
const ICON = join(import.meta.dirname, "icon", "octave.png");

/** Origine du lanceur, fixée par son premier lien : http://127.0.0.1:port. */
let origin;
let window;
let launcher;
/** Arrêt demandé (fenêtre fermée, Cmd+Q, signal) : le lanceur arrête ses moteurs, puis l'app quitte. */
let quitting = false;

const fail = message => process.stderr.write(`[erreur] ${message}\n`);

function prepare() {
  const options = windowArgs(process.argv, process.defaultApp);
  const home = findHome(process.env, app.getAppPath(), existsSync);
  if (!home) throw new Error("Dépôt d’Octave introuvable : définissez OCTAVE_HOME.");
  const folder = resolve(options.folder ?? process.cwd());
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
    app.exit(code ?? (requested ? 0 : 1));
  });
  createInterface({ input: launcher.stdout }).on("line", line => {
    const link = linkFromLine(line);
    if (!link) { if (line.trim()) process.stdout.write(`${line}\n`); return; }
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
      webviewTag: false, webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false, spellcheck: false, safeDialogs: true },
  });
  window.once("ready-to-show", () => window?.show());
  window.on("closed", () => { window = undefined; stop(); });
  window.loadURL(link).catch(error => { if (!quitting) fail(`Page du lanceur injoignable : ${error.message}`); });
}

/** Fenêtre fermée, Cmd+Q ou signal : SIGTERM au lanceur, qui arrête ses moteurs et leurs kernels ; l'app quitte à sa sortie. */
function stop() {
  if (quitting) return;
  quitting = true;
  if (launcher && launcher.exitCode === null && launcher.signalCode === null) launcher.kill("SIGTERM");
  else app.exit(0);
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

app.on("before-quit", event => {
  if (launcher && launcher.exitCode === null && launcher.signalCode === null) { event.preventDefault(); stop(); }
});
app.on("window-all-closed", () => stop());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop());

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
    if (!app.isPackaged) app.dock?.setIcon(ICON);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" }] : [{ role: "fileMenu" }]),
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
    startLauncher(plan);
  }, error => { fail(error.message); app.exit(1); });
}
