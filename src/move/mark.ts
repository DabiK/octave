// Marque laissée sur l'ordinateur de départ : la session déplacée y reste entière, mais elle a pu continuer sur le serveur.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { publish } from "../execution-store.ts";
import { privateEntry } from "../private-entry.ts";
import { shellQuote } from "../../bin/update.ts";
import { checkHost } from "./ssh.ts";

export interface Moved { host: string; folder: string; at: string; /** Chemin d'octave sur le serveur. Absent des marques plus anciennes. */ command?: string }
const MARK = "moved.json";

export const markMoved = (directory: string, moved: Moved) => { publish(join(directory, MARK), { schemaVersion: 1, ...moved }); };

/** Marque d'une session déplacée. Illisible ou absente, elle compte comme absente. */
export function readMoved(directory: string): Moved | undefined {
  try {
    if (!privateEntry(join(directory, MARK), false, true)) return;
    const row = JSON.parse(readFileSync(join(directory, MARK), "utf8")) as Partial<Moved> | null;
    if (typeof row?.host !== "string" || typeof row.folder !== "string" || typeof row.at !== "string") return;
    return { host: checkHost(row.host), folder: row.folder, at: row.at, ...(typeof row.command === "string" ? { command: row.command } : {}) };
  } catch { return; }
}

/** Commande qui, d'ici, ouvre la session là où elle a été déplacée. */
export function resumeThere({ host, folder, command }: Pick<Moved, "host" | "folder" | "command">, session: string): string {
  const octave = command ? shellQuote(command) : `"$HOME/.local/bin/octave"`;
  return `ssh -t ${shellQuote(host)} ${shellQuote(`cd ${shellQuote(folder)} && ${octave} --resume ${session.slice(0, 8)} --here`)}`;
}

/** Phrase pour la personne et l'agent. Une marque illisible n'empêche jamais une reprise. */
export function movedWarning(directory: string): string | undefined {
  const moved = readMoved(directory);
  return moved && `This session was moved to ${moved.host} (${moved.folder}) on ${moved.at.slice(0, 10)}. It may have continued there without these changes.`;
}
