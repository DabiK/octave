// État de l'app de bureau, lu sans Electron ni réseau : start.mjs y choisit l'app à ouvrir, la commande octave y voit si la
// fenêtre peut s'ouvrir, et son bilan ce qui manque. Jamais de require("electron") ici : il téléchargerait un binaire absent.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Code de l'app copié tel quel par `npm run package` : l'app empaquetée ne sert que s'il n'a pas changé, ni la version d'Electron. */
export const APP_FILES = ["main.mjs", "rules.mjs", "preload.cjs", "icon/octave.png"];

function json(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; }
}

/** Le binaire d'Electron de développement, s'il est déjà téléchargé : `npm ci` pose le paquet, pas le binaire. */
export function electronBinary(desktop) {
  const module = join(desktop, "node_modules", "electron");
  let name = "";
  try { name = readFileSync(join(module, "path.txt"), "utf8").trim(); } catch { return undefined; }
  const binary = join(module, "dist", name);
  return name && existsSync(binary) ? binary : undefined;
}

/** Les dépendances de desktop/ ont-elles les versions épinglées par son package.json, binaire d'Electron compris ? */
export function dependenciesReady(desktop) {
  const pinned = Object.entries(json(join(desktop, "package.json"))?.devDependencies ?? {});
  return pinned.length > 0 && pinned.every(([name, version]) => json(join(desktop, "node_modules", name, "package.json"))?.version === version)
    && electronBinary(desktop) !== undefined;
}

/** L'app « Octave » empaquetée pour cette machine : à jour, périmée ou absente. Sous Linux, seule une version téléchargée en a une. */
export function packagedApp(desktop, platform = process.platform, arch = process.arch) {
  const out = join(desktop, "out", `Octave-${platform}-${arch}`), native = platform === "darwin" || platform === "win32";
  if (!native && !existsSync(join(desktop, "..", "octave-release.json"))) return { state: "unsupported" };
  const binary = platform === "win32" ? join(out, "Octave.exe") : platform === "darwin" ? join(out, "Octave.app", "Contents", "MacOS", "Octave") : join(out, "Octave");
  if (!existsSync(binary)) return { state: native ? "absent" : "unsupported" };
  const copied = platform !== "darwin" ? join(out, "resources/app") : join(out, "Octave.app", "Contents", "Resources", "app");
  const pinned = json(join(desktop, "package.json"))?.devDependencies?.electron;
  const same = APP_FILES.every(file => existsSync(join(copied, file)) && existsSync(join(desktop, file))
      && readFileSync(join(copied, file)).equals(readFileSync(join(desktop, file))))
    && existsSync(join(out, "version")) && readFileSync(join(out, "version"), "utf8").trim() === pinned;
  return same ? { state: "current", binary } : { state: "stale" };
}

/** La fenêtre s'ouvre-t-elle sans rien télécharger ? L'app empaquetée à jour, sinon l'Electron de développement déjà là. */
export function windowAvailable(desktop, platform = process.platform, arch = process.arch) {
  return packagedApp(desktop, platform, arch).state === "current" || electronBinary(desktop) !== undefined;
}
