// Marque laissée sur l'ordinateur de départ : la session déplacée y reste entière, mais elle a pu continuer sur le serveur.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lineageRoot, publish } from "../execution-store.ts";
import { AgentRunError } from "../agent-run.ts";
import { privateEntry } from "../private-entry.ts";
import { shellQuote } from "../../bin/update.ts";
import { checkHost } from "./ssh.ts";

export interface Moved { host: string; folder: string; at: string; transfer?: string; /** Chemin d'octave sur le serveur. Absent des marques plus anciennes. */ command?: string }
const MARK = "moved.json";

export const markMoved = (directory: string, moved: Moved) => { publish(join(directory, MARK), { schemaVersion: 1, ...moved }); };

/** Affichage tolérant. Pour une reprise ou un transfert, seule l’absence de marque libère la lignée. */
export function readMoved(directory: string, strict = false): Moved | undefined {
  try {
    const root = lineageRoot(directory);
    if (root !== directory) {
      const moved = at(root);
      if (moved?.transfer) return moved;
    }
    return at(directory);
  } catch {
    if (strict) throw new AgentRunError("Cannot verify the move status of this session. Check both computers before continuing.");
    try { return at(directory); } catch { return; }
  }
}

function at(directory: string): Moved | undefined {
  if (privateEntry(join(directory, "pending-move"), false, true)) throw new Error("Pending move.");
  if (!privateEntry(join(directory, MARK), false, true)) return;
  const row = JSON.parse(readFileSync(join(directory, MARK), "utf8")) as Partial<Moved> & { schemaVersion?: unknown };
  if (row?.schemaVersion !== 1 || typeof row.host !== "string" || typeof row.folder !== "string" || !row.folder
    || typeof row.at !== "string" || !Number.isFinite(Date.parse(row.at))
    || row.transfer !== undefined && (typeof row.transfer !== "string" || !row.transfer)
    || row.command !== undefined && typeof row.command !== "string") throw new Error("Invalid move record.");
  return { host: row.host === "" ? "" : checkHost(row.host), folder: row.folder, at: row.at,
    ...(row.transfer ? { transfer: row.transfer } : {}), ...(row.command ? { command: row.command } : {}) };
}

/** Commande qui, d'ici, ouvre la session là où elle a été déplacée. */
export function resumeThere({ host, folder, command }: Pick<Moved, "host" | "folder" | "command">, session: string): string {
  const octave = command ? shellQuote(command) : `"$HOME/.local/bin/octave"`;
  return `ssh -t ${shellQuote(host)} ${shellQuote(`cd ${shellQuote(folder)} && ${octave} --resume ${session.slice(0, 8)} --here`)}`;
}

/** Phrase pour la personne et l'agent. Une marque illisible ne bloque pas la lecture du journal. */
export function movedWarning(directory: string): string | undefined {
  const moved = readMoved(directory);
  return moved && `This session was moved to ${moved.host || "the local computer"} (${moved.folder}) on ${moved.at.slice(0, 10)}. It may have continued there without these changes.`;
}
