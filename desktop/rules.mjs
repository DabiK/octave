// Règles pures de la fenêtre d'Octave : lien du lanceur, navigation, permissions, options et emplacements.
// Sans Electron ni code du dépôt : main.mjs les applique, tests/app-bureau.test.ts les vérifie sous Node.
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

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
  return String(text).replace(/#cle=[^\s'"]*/g, "#cle=…");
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

/** La page n'a besoin que d'écrire dans le presse-papiers (boutons Copier), depuis son cadre principal. */
export function permissionAllowed(origin, permission, requesting, isMainFrame) {
  return permission === "clipboard-sanitized-write" && isMainFrame === true && navigationAllowed(origin, requesting);
}

/** Ces anciennes options ne doivent jamais être transmises au moteur. */
export function removedGuiOption(arg) {
  return arg === "--navigateur" || arg === "--no-open" || arg === "--link-json";
}

/** Options de Chromium, Node ou Playwright (débogage, profil), et numéro de processus du Finder sur les anciens macOS. */
const FOREIGN = /^(--(inspect(-brk|-port)?|remote-debugging-(port|pipe)|user-data-dir)(=.*)?|-psn_.*)$/;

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
export function nodeCommand(env) {
  return env.OCTAVE_NODE?.trim() || "node";
}
