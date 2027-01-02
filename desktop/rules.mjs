// Règles pures de la fenêtre d'Octave : lien du lanceur, navigation, permissions, options, emplacements et textes du service.
// Sans Electron ni code du dépôt : main.mjs les applique, tests/app-bureau.test.ts les vérifie sous Node.
import { basename, delimiter, dirname, isAbsolute, join, resolve, win32 } from "node:path";

/** Seule la fenêtre reçoit le lien du lanceur, par le canal privé entre les deux processus. */
export function launcherLink(value) {
  if (typeof value !== "string") return undefined;
  let url;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password || !url.hash.startsWith("#cle=")) return undefined;
  return value;
}

/** Retire la clé à usage unique d'un texte destiné au terminal (message d'erreur, avertissement d'Electron). */
export function maskKey(text) {
  return String(text).replace(/(http:\/\/127\.0\.0\.1:\d+\/start\/)[\w-]+/g, "$1…").replace(/#cle=[^\s'"]*/g, "#cle=…");
}

/** La page change de moteur en naviguant dans la même fenêtre : seule l'origine du lanceur est permise. */
export function navigationAllowed(origin, url) {
  try { return typeof origin === "string" && new URL(url).origin === origin && origin.startsWith("http://"); } catch { return false; }
}

/** Lien ouvert hors de la fenêtre (target=_blank) : le navigateur du système, pour une adresse web seulement. */
export function externalLink(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return undefined; }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return undefined;
  return parsed.href;
}

/** Seule la page principale peut copier du texte et agrandir un widget, jamais son cadre isolé. */
export function permissionAllowed(origin, permission, requesting, isMainFrame) {
  return (permission === "clipboard-sanitized-write" || permission === "fullscreen")
    && isMainFrame === true && navigationAllowed(origin, requesting);
}

/** Ces anciennes options ne doivent jamais être transmises au moteur. */
export function removedGuiOption(arg) {
  return arg === "--navigateur" || arg === "--no-open" || arg === "--link-json";
}

/** Options de Chromium, Node ou Playwright (débogage, profil, affichage sous Linux), déjà lues par Electron, et numéro de processus du Finder sur les anciens macOS. */
const FOREIGN = /^(--(inspect(-brk|-port)?|remote-debugging-(port|pipe)|user-data-dir|no-sandbox|disable-gpu|ozone-platform(-hint)?)(=.*)?|-psn_.*)$/;

/**
 * macOS : pas de barre de titre. Ses boutons se posent sur la page, à la hauteur du titre de la session, et Electron annonce leur
 * zone à la page (`titlebar-area-*`, gui/src/window-controls.css). Ailleurs, le cadre du système. `kept` : la personne garde le service
 * d'une autre version ou d'un autre dépôt, dont la page peut ignorer cette zone ; sans barre de titre, elle couvrirait les boutons et rien ne déplacerait la fenêtre.
 */
export function windowFrame(platform, kept = false) {
  return platform === "darwin" && !kept ? { titleBarStyle: "hidden", titleBarOverlay: { height: 44 }, trafficLightPosition: { x: 20, y: 20 } } : {};
}

/**
 * Options de la fenêtre : `--cwd dossier` (dossier de travail, défaut : celui de la commande), le reste pour le lanceur.
 * Avec `electron desktop …`, le premier argument qui n'est pas une option est le chemin de l'app, comme pour Electron.
 */
export function windowArgs(argv, defaultApp) {
  let rest = argv.slice(1);
  if (defaultApp) {
    const app = rest.findIndex(arg => !arg.startsWith("-"));
    rest = app < 0 ? [] : rest.slice(app + 1);
  }
  let folder;
  const launcher = [];
  rest = rest.filter(arg => !FOREIGN.test(arg));
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (arg === "--cwd") {
      const value = rest[++index];
      if (folder !== undefined || !value || value.startsWith("--")) throw new Error("Specify --cwd only once, followed by a folder.");
      folder = value;
    } else if (removedGuiOption(arg)) throw new Error(`${arg} is no longer available. Start Octave without this option.`);
    else launcher.push(arg);
  }
  return folder === undefined ? { launcher } : { folder, launcher };
}

/** Dossier de travail : `--cwd`, sinon le dossier courant. Aucun à la racine (app ouverte depuis le Finder) : la page le demande. */
export function workFolder(folder, cwd) {
  if (folder === undefined && resolve(cwd) === "/") return undefined;
  return resolve(cwd, folder ?? ".");
}

/** Ce que la commande `octave` posée par scripts/install.sh sait de son dépôt et de son Node, lu dans son texte sans la lancer. */
export function installedCommand(script) {
  const value = name => new RegExp(`^${name}='(.*)'$`, "m").exec(script ?? "")?.[1]?.replaceAll("'\\''", "'") || undefined;
  const home = value("OCTAVE_HOME"), node = value("OCTAVE_NODE");
  return { ...(home ? { home } : {}), ...(node ? { node } : {}) };
}

/**
 * Ouverte depuis le Finder ou le Dock : dossier courant `/`, sans passer par start.mjs, qui pose OCTAVE_DESKTOP_ENTRY. Lancée par
 * `octave --gui`, même depuis la racine, l'app garde le PATH et le terminal de la personne. OCTAVE_HOME ne dit rien : on le règle
 * aussi pour les apps du Finder.
 */
export function openedFromFinder(cwd, env) {
  return resolve(cwd) === "/" && !env.OCTAVE_DESKTOP_ENTRY;
}

const count = (value, name) => `${value} ${name}${value === 1 ? "" : "s"}`;
const runningTurns = value => value === 1 ? "1 is running a turn" : `${value} are running a turn`;

/**
 * Question posée quand le service d'arrière-plan vient d'une autre version d'Octave, ou `undefined` si ce n'en est pas une.
 * `choices[i]` est la réponse du bouton `i`. Un tour en cours n'est jamais arrêté par défaut : Entrée garde alors ce service.
 */
export function outdatedDialog(value) {
  if (value?.type !== "outdated") return undefined;
  const { sessions, running, windows, reopens, otherHome } = value;
  return { type: "question", message: otherHome ? "Octave is already running from another copy" : "Octave was updated while running in the background",
    detail: `${otherHome ? `The background service runs from ${otherHome}.` : "The background service still runs the previous version."} `
      + `It has ${count(sessions, "open session")}${running ? `, ${runningTurns(running)}` : ""}${windows ? `, in ${count(windows, "open window")}` : ""}.\n\n`
      + `Restarting saves and closes these sessions${running ? " and interrupts the running work" : ""}. ${reopens ? "They reopen with the new service." : "You can resume them from the sidebar. The last local thread, when available, opens without running a turn."} Copy unsent drafts first: they won’t be available if the port changes.${otherHome ? "" : " If you restart later, new sessions mix both versions."}`,
    buttons: ["Restart Service", otherHome ? "Use the Other Copy" : "Restart Later", "Cancel"], choices: ["restart", "keep", "cancel"], defaultId: running ? 1 : 0, cancelId: 2 };
}

/** État du service, tel que le menu l'affiche. `pid` absent : il ne répond plus. */
export function serviceDialog({ pid, startedAt, windows, sessions }) {
  if (pid === undefined) return { type: "warning", message: "The background service is not responding", detail: "Run octave service in a terminal to check it.", buttons: ["OK"], defaultId: 0, cancelId: 0 };
  return { type: "info", message: "Octave runs in the background",
    detail: [`Since ${new Date(startedAt).toLocaleString()} (pid ${pid}), with ${count(windows, "open window")}.`,
      sessions.length ? `${count(sessions.length, "open session")}:` : "No open sessions.",
      ...sessions.map(({ folder, running }) => `• ${basename(folder)}: ${running ? "running a turn" : "idle"}`),
      "", "Closing the window keeps the sessions open. Stop Background Service, in the same menu, saves and closes them. In a terminal: octave service."].join("\n"),
    buttons: ["OK"], defaultId: 0, cancelId: 0 };
}

/** Confirmation avant d'arrêter le service depuis le menu : ce qui se ferme, et ce qui serait interrompu. */
export function stopServiceDialog({ windows, sessions }) {
  const running = sessions.filter(item => item.running).length, others = windows - 1;
  return { type: "warning", message: "Stop the background service?",
    detail: `${sessions.length ? `This saves and closes ${count(sessions.length, "open session")}. You can resume ${sessions.length === 1 ? "it" : "them"} later.` : "No session is open."}`
      + (running ? ` ${running === 1 ? "1 session is running a turn, which" : `${running} sessions are running a turn, which`} will be interrupted.` : "")
      + `\n\nThis window${others > 0 ? ` and ${count(others, "other window")}` : ""} will close.`,
    buttons: ["Stop Service", "Cancel"], defaultId: running ? 1 : 0, cancelId: 1 };
}

/** Pourquoi le lanceur s'est arrêté sans qu'on le demande, ou `undefined` s'il a fini normalement. `reason` : sa dernière erreur. */
export function launcherFailure(code, signal, reason) {
  if (code === 0) return undefined;
  if (code === null) return `The launcher was stopped by ${signal}.`;
  return reason ?? "The launcher stopped. Run octave --gui in a terminal to see why.";
}

/**
 * Environnement d'une app ouverte depuis le Finder. launchd ne donne que le PATH du système : sans ces dossiers, ni le lanceur
 * ni les commandes de l'agent ne trouveraient node, npm ou git installés par l'utilisateur. Un Node donné par son seul nom n'a pas
 * de dossier à ajouter : `.` ferait passer les fichiers du projet avant les vraies commandes.
 */
export function finderEnvironment(env, user, installed, exists) {
  const node = env.OCTAVE_NODE?.trim() || (installed.node && exists(installed.node) ? installed.node : undefined);
  const folders = [...(node && isAbsolute(node) ? [dirname(node)] : []), join(user, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", ...(env.PATH ?? "").split(delimiter)];
  return { ...env, ...(node ? { OCTAVE_NODE: node } : {}), PATH: [...new Set(folders.filter(Boolean))].join(delimiter) };
}

/** Le Node livré avec une version téléchargée (bin/bundle.ts), rangé à côté d'elle. Absent d'une copie Git. */
export function bundledNode(home, read, exists, platform = process.platform) {
  let id;
  try { id = read(join(home, "octave-runtime")).trim(); } catch { return undefined; }
  if (!/^[\w.-]+$/.test(id) || /^\.+$/.test(id)) return undefined;
  const node = join(dirname(home), "runtime", id, ...(platform === "win32" ? ["node.exe"] : ["bin", "node"]));
  return exists(node) ? node : undefined;
}

/** App d'une version téléchargée ouverte sans la commande octave (menu Démarrer) : son Node, et npx et uvx en dernier recours pour les plugins. */
export function bundledEnvironment(env, node, platform = process.platform) {
  const path = Object.keys(env).find(name => name.toUpperCase() === "PATH") ?? "PATH";
  const [folder, separator] = platform === "win32" ? [win32.dirname(node), ";"] : [dirname(node), ":"];
  return { ...env, OCTAVE_NODE: node, [path]: [env[path], folder].filter(Boolean).join(separator) };
}

/**
 * Le dépôt d'Octave : OCTAVE_HOME (exportée par la commande octave), sinon le dossier parent qui contient desktop/ et le lanceur,
 * sinon celui de la commande installée (app déplacée dans /Applications).
 */
export function findHome(env, start, exists, installed) {
  if (env.OCTAVE_HOME?.trim()) return resolve(env.OCTAVE_HOME);
  const repository = folder => exists(join(folder, "gui/server/launch.ts")) && exists(join(folder, "desktop/package.json"));
  for (let folder = resolve(start); ; folder = dirname(folder)) {
    if (repository(folder)) return folder;
    if (dirname(folder) === folder) return installed && repository(installed) ? installed : undefined;
  }
}

/** Le Node qui lance le lanceur et ses moteurs : OCTAVE_NODE, sinon `node` du PATH. Jamais le binaire d'Electron. */
export function nodeCommand(env, exists, platform = process.platform) {
  const node = env.OCTAVE_NODE?.trim() || "node";
  if (platform !== "win32" || !exists || win32.isAbsolute(node)) return node;
  // CreateProcess peut chercher dans le projet avant le PATH. Ne lancer qu'un chemin absolu.
  const binary = /\.exe$/i.test(node) ? node : `${node}.exe`;
  if (!/[\\/]/.test(binary)) for (const entry of (env.PATH ?? env.Path ?? "").split(";")) {
    const folder = entry.replace(/^"(.*)"$/, "$1");
    if (!/^(?:[A-Z]:[\\/]|\\\\)/i.test(folder)) continue;
    const path = win32.join(folder, binary);
    if (exists(path)) return path;
  }
  throw new Error("Node.js was not found. Set OCTAVE_NODE to the full path of node.exe.");
}

/**
 * Le lanceur finit après la fenêtre : il se détache du service, ou installe une mise à jour puis rouvre l'app. Windows tue avec un
 * processus Node ou Electron ceux qu'il n'a pas détachés. La fermeture du canal IPC prévient le lanceur, même si la fenêtre s'arrête net.
 */
export const launcherProcess = (platform = process.platform) => ({ windowsHide: true, detached: platform === "win32" });

/** Windows conserve le PID du parent après sa sortie : il faut vérifier le processus lui-même. */
export function parentRunning(pid, platform = process.platform) {
  if (process.ppid !== pid) return false;
  if (platform !== "win32") return true;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}
