// Les trois entrées de la réception (Git, fichiers, journaux) n’écrivent jamais dans le même dossier.
import { lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

/** Du haut vers le bas : même lstat sur un enfant suivrait un lien plus haut. */
export function checkDirectory(path: string, create = false): void {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("Unsafe directory in the move.");
  let directory = "/";
  for (const part of path.split("/").filter(Boolean)) {
    directory = join(directory, part);
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error("Unsafe directory in the move.");
    if (!entry) {
      if (!create) return;
      mkdirSync(directory, { mode: 0o700 });
    }
  }
}

export function checkProjectPath(path: string): void {
  if (path.includes("\0") || path.split("/").some(part => !part || /^\.{1,2}$|^\.(git|harness-state)$/i.test(part)))
    throw new Error("Unsafe or reserved path in the project.");
}

/** `ls-tree -rtz` énumère aussi les arbres vides. Un nom peut contenir tabulations et retours à la ligne. */
export function checkTree(list: string, inside: string): void {
  for (const entry of list.split("\0")) {
    if (!entry) continue;
    const path = entry.slice(entry.indexOf("\t") + 1);
    checkProjectPath(path);
    if (entry.startsWith("120000 ") && (inside === path || inside.startsWith(`${path}/`)))
      throw new Error("Unsafe link above the session folder in Git.");
  }
}

/** Une archive ne peut ni réécrire la configuration Git, ni traverser/remplacer un lien du checkout.
 * On valide même les sous-arbres qui seront déplacés d’un seul bloc, avant le premier renommage. */
export function placeFiles(source: string, project: string): void {
  checkDirectory(source);
  checkDirectory(project);
  const moves: [string, string][] = [];
  function visit(folder: string, into?: string): void {
    for (const name of readdirSync(folder)) {
      checkProjectPath(name);
      const from = join(folder, name), entry = lstatSync(from);
      const to = into && join(into, name), existing = to ? lstatSync(to, { throwIfNoEntry: false }) : undefined;
      if (existing && !(existing.isDirectory() && entry.isDirectory())) throw new Error("Unsafe checkout collision in the move.");
      if (entry.isDirectory()) visit(from, existing ? to : undefined);
      else if (!entry.isFile() && !entry.isSymbolicLink()) throw new Error("Unsafe file in the move.");
      if (to && !existing) moves.push([from, to]);
    }
  }
  visit(source, project);
  for (const [from, to] of moves) renameSync(from, to);
}

/** Ni liens ni fichiers spéciaux, même dans un sous-dossier que la reprise ne relit pas. */
export function checkLogs(root: string): void {
  checkDirectory(root);
  function visit(folder: string): void {
    for (const name of readdirSync(folder)) {
      const file = join(folder, name), entry = lstatSync(file);
      if (entry.isDirectory()) visit(file);
      else if (!entry.isFile() || entry.nlink !== 1) throw new Error("Unsafe link or special file in the session.");
    }
  }
  visit(root);
}
