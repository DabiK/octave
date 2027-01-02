// Octave téléchargé tout prêt (GitHub Releases), sans dépôt Git : ce que son fichier d'identité en dit.
// Sans node_modules : l'installation et la mise à jour le lisent avant que quoi que ce soit soit en place.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { bundledNode } from "../desktop/rules.mjs";

/** À la racine d'une version téléchargée, jamais dans le dépôt. RUNTIME nomme le dossier de Node et uv. */
export const BUNDLE = "octave-release.json", RUNTIME = "octave-runtime";
/** Où attendent les fichiers de la version remplacée, le temps de poser la nouvelle. */
export const ASIDE = ".harness-state/previous";
export interface Bundle { version: string; commit: string; runtime: string;
  /** Ce que cette version pose à la racine. Le reste (.venv, .harness-state, .env.local) appartient à la machine. */ entries: string[] }

/** `node-24.12.0-uv-0.10.2-darwin-arm64`. Seuls ces dossiers sont à nous dans runtime/ : rien d'autre n'y est jamais effacé. */
export const RUNTIME_NAME = /^node-\d+\.\d+\.\d+-uv-\d+\.\d+\.\d+-(?:darwin|linux|win32)-(?:arm64|x64)$/;
/** Sortie de bin/install-release.ts : rien n'a changé et il dit pourquoi, ou tout est en place mais le bilan signale un manque. */
export const REFUSED = 3, INCOMPLETE = 4;

/** Ce qui n'appartient à aucune version : réglages, Python et clés de cette machine. */
export const KEPT: ReadonlySet<string> = new Set([".harness-state", ".venv", ".env.local", ".git"]);
const plain = (name: unknown): name is string => typeof name === "string" && /^[\w.@-][\w.@ -]{0,99}$/.test(name) && name !== "." && name !== "..";

/** L'identité d'une version téléchargée, ou `undefined` : copie Git, fichier absent ou abîmé. */
export function bundleOf(home: string): Bundle | undefined {
  // Un dépôt Git garde sa mise à jour par Git, quel que soit ce qu'on y a déposé.
  if (existsSync(join(home, ".git"))) return;
  try {
    const { version, commit, entries } = JSON.parse(readFileSync(join(home, BUNDLE), "utf8")), runtime = readFileSync(join(home, RUNTIME), "utf8").trim();
    if (!plain(version) || !RUNTIME_NAME.test(runtime) || !/^[0-9a-f]{40}$/.test(commit) || !Array.isArray(entries) || !entries.length || !entries.every(name => plain(name) && !KEPT.has(name))) return;
    return { version, commit, runtime, entries };
  } catch { return; }
}

/** Linux : le programme d'Electron qui isole ses pages. */
export const sandboxOf = (app: string) => join(app, `desktop/out/Octave-linux-${process.arch}/chrome-sandbox`);
/** Le Node d'un dossier d'outils ; npm, npx, uv et uvx sont à côté. */
export const nodeIn = (runtime: string, platform = process.platform) => platform === "win32" ? join(runtime, "node.exe") : join(runtime, "bin/node");
export const runtimeOf = (home: string, bundle: Bundle) => join(dirname(home), "runtime", bundle.runtime);
/** Un antivirus tient parfois un fichier un instant sous Windows. */
export function move(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { return renameSync(from, to); } catch (error) {
      if (process.platform !== "win32" || attempt >= 10 || !["EPERM", "EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}
/** Range le Node extrait à sa place définitive, puis rend son chemin. Avant de s'en servir : sous Windows, un programme en marche bloque son dossier. */
export function placeRuntime(stage: string, app: string, bundle: Bundle): string {
  const runtime = runtimeOf(app, bundle), fresh = join(stage, "runtime");
  mkdirSync(dirname(runtime), { recursive: true });
  // Absent : scripts/get.ps1 l'a déjà rangé.
  if (existsSync(fresh)) complete(fresh, runtime);
  return nodeIn(runtime);
}
/** Un dossier déjà là, du même nom donc des mêmes versions, ne reçoit que ce qui lui manque ou qu'une coupure a tronqué. */
function complete(from: string, to: string) {
  const fresh = lstatSync(from), old = lstatSync(to, { throwIfNoEntry: false });
  if (old?.isDirectory() && fresh.isDirectory()) for (const name of readdirSync(from)) complete(join(from, name), join(to, name));
  else if (old?.size !== fresh.size) move(from, to);
}

/** Dossiers de téléchargement laissés par un terminal fermé. Celui d'une autre installation en cours est récent. */
export function discardStages(root: string) {
  for (const name of readdirSync(root)) if (/^\.stage-[A-Za-z0-9]{6}$/.test(name)) try {
    if (Date.now() - statSync(join(root, name)).mtimeMs > 24 * 3600_000) rmSync(join(root, name), { recursive: true, force: true });
  } catch { /* La prochaine fois. */ }
}
/** Une version téléchargée, même abîmée ou à moitié remplacée : ces noms n'existent dans aucun clone ni chez personne d'autre. */
export const downloaded = (app: string) => [BUNDLE, RUNTIME, ASIDE].some(name => lstatSync(join(app, name), { throwIfNoEntry: false }) !== undefined);
/** La réparation d'une version téléchargée, à faire au même endroit. */
export function installAgain(home: string): string {
  const root = dirname(home), usual = process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? "", "Octave") : join(homedir(), ".local/share/octave-app");
  return `run the Octave installer again${root === usual ? "" : ` with OCTAVE_INSTALL_DIR set to ${root}`}`;
}
/** Le Node livré avec cette copie, ou `undefined` pour une copie Git. */
export const ownNode = (home: string) => bundleOf(home) && bundledNode(home, path => readFileSync(path, "utf8"), existsSync);
