import { lstatSync } from "node:fs";
import { AgentRunError } from "./agent-run.ts";

export class UnsafeEntry extends AgentRunError {}
export function privateEntry(path: string, directory: boolean, optional = false): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry && optional) return false;
  if (!entry) throw new AgentRunError("Reprise impossible : fichier ou dossier absent.");
  if (!(directory ? entry.isDirectory() : entry.isFile()) || entry.isSymbolicLink()
    || !process.getuid || entry.uid !== process.getuid() || (entry.mode & 0o077) !== 0) {
    throw new UnsafeEntry(`Reprise refusée : ${path} doit appartenir à l’utilisateur courant, être privé et sans lien symbolique.`);
  }
  return true;
}
