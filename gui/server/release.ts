// Version du code d'Octave qui tourne : le service vit des semaines, le dépôt change dessous (octave update, autre branche).
// package.json garde toujours la même version, et une copie de travail peut être modifiée sans commit : l'empreinte porte
// donc sur les fichiers eux-mêmes, lus au démarrage du service puis à chaque ouverture de fenêtre.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface Release { /** Dépôt d'où vient le code. */ home: string; fingerprint: string }

/** Ce que le service et ses moteurs chargent, et la page qu'il sert : l'index construit nomme ses scripts par leur contenu. */
const INPUTS = ["src", "python", "gui/server", "gui/session-id.ts", "desktop/rules.mjs", "package-lock.json",
  "node_modules/.package-lock.json", "gui/dist/index.html"];

/** Le dépôt qui contient ce fichier. */
export const HOME = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));

function files(home: string, input: string): string[] {
  const path = join(home, input);
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) return [input];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter(file => !file.split(sep).some(part => part.startsWith(".") || part === "__pycache__"))
    .map(file => join(input, file))
    .filter(file => statSync(join(home, file), { throwIfNoEntry: false })?.isFile());
}

export function currentRelease(home = HOME): Release {
  const hash = createHash("sha256");
  for (const file of INPUTS.flatMap(input => files(home, input)).sort()) {
    const content = readFileSync(join(home, file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
  return { home, fingerprint: hash.digest("hex") };
}

export const sameRelease = (a: Release, b: Release): boolean => a.home === b.home && a.fingerprint === b.fingerprint;
