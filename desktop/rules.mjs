// Règles pures de la fenêtre d'Octave : lien du lanceur, navigation, permissions, options et emplacements.
// Sans Electron ni code du dépôt : main.mjs les applique, tests/app-bureau.test.ts les vérifie sous Node.
import { dirname, join, resolve } from "node:path";

/** Ligne du canal machine : un objet JSON qui porte un lien, valable ou non. */
function linkObject(line) {
  let value;
  try { value = JSON.parse(line); } catch { return undefined; }
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.hasOwn(value, "link") ? value : undefined;
}

/** Ligne que le lanceur destine à la fenêtre : un lien, même refusé, ne s'affiche jamais tel quel. */
export function isLinkLine(line) {
  return linkObject(line) !== undefined;
}

/** Le lien que le lanceur écrit avec --link-json : http://127.0.0.1:port, avec sa clé à usage unique. Rien d'autre. */
export function linkFromLine(line) {
  const value = linkObject(line);
  if (typeof value?.link !== "string") return undefined;
  let url;
  try { url = new URL(value.link); } catch { return undefined; }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password || !url.hash.startsWith("#cle=")) return undefined;
  return value.link;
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

/** Options gérées par la fenêtre elle-même : le lanceur les reçoit toujours. */
const RESERVED = new Set(["--no-open", "--link-json"]);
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
      if (folder !== undefined || !value || value.startsWith("--")) throw new Error("--cwd attend un dossier, une seule fois.");
      folder = value;
    } else if (RESERVED.has(arg)) throw new Error(`${arg} est réservée à la fenêtre.`);
    else launcher.push(arg);
  }
  return folder === undefined ? { launcher } : { folder, launcher };
}

/** Dossier de travail : `--cwd`, sinon le dossier courant, mais jamais la racine par défaut (app ouverte depuis le Finder). */
export function workFolder(folder, cwd) {
  if (folder === undefined && resolve(cwd) === "/") throw new Error("Aucun dossier de travail : lancez la fenêtre depuis un projet, ou avec --cwd.");
  return resolve(cwd, folder ?? ".");
}

/** Le dépôt d'Octave : OCTAVE_HOME (exportée par la commande octave), sinon le dossier parent qui contient desktop/ et le lanceur. */
export function findHome(env, start, exists) {
  if (env.OCTAVE_HOME?.trim()) return resolve(env.OCTAVE_HOME);
  for (let folder = resolve(start); ; folder = dirname(folder)) {
    if (exists(join(folder, "gui/server/launch.ts")) && exists(join(folder, "desktop/package.json"))) return folder;
    if (dirname(folder) === folder) return undefined;
  }
}

/** Le Node qui lance le lanceur et ses moteurs : OCTAVE_NODE, sinon `node` du PATH. Jamais le binaire d'Electron. */
export function nodeCommand(env) {
  return env.OCTAVE_NODE?.trim() || "node";
}
