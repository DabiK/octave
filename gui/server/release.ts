// Version du code d'Octave qui tourne : le service vit des semaines, le dépôt change dessous (octave update, autre branche).
// package.json garde toujours la même version, et une copie de travail peut être modifiée sans commit : l'empreinte porte
// donc sur les fichiers eux-mêmes, lus au démarrage du service puis à chaque ouverture de fenêtre.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface Release { /** Dépôt d'où vient le code. */ home: string; fingerprint: string;
  /** Page construite ou servie. Absente : pas construite, ou pas encore lue par un service que seuls des terminaux ont rejoint. */ page?: string }

/** Ce que le service et ses moteurs chargent. */
const INPUTS = ["src", "python", "gui/server", "gui/session-id.ts", "desktop/rules.mjs", "package-lock.json",
  "node_modules/.package-lock.json"];
/** L'index construit nomme ses scripts par leur contenu : son empreinte suffit à reconnaître la page. */
export const pageRelease = (index: Buffer) => createHash("sha256").update(index).digest("hex");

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
  let page: string | undefined;
  try { page = pageRelease(readFileSync(join(home, "gui/dist/index.html"))); } catch { /* Page pas encore construite. */ }
  return { home, fingerprint: hash.digest("hex"), ...(page ? { page } : {}) };
}

/** Même code, et même page si les deux en ont une : un service qui n'en a pas lu prendra la page du moment. */
export const sameRelease = (a: Release, b: Release): boolean => a.home === b.home && a.fingerprint === b.fingerprint
  && (a.page === undefined || b.page === undefined || a.page === b.page);
