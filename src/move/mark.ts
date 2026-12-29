// Marque laissée sur l'ordinateur de départ : la session déplacée y reste entière, mais elle a pu continuer sur le serveur.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { publish } from "../execution-store.ts";
import { privateEntry } from "../private-entry.ts";

export interface Moved { host: string; folder: string; at: string }
const MARK = "moved.json";

export const markMoved = (directory: string, moved: Moved) => { publish(join(directory, MARK), { schemaVersion: 1, ...moved }); };

/** Phrase pour la personne et l'agent. Une marque illisible n'empêche jamais une reprise. */
export function movedWarning(directory: string): string | undefined {
  try {
    if (!privateEntry(join(directory, MARK), false, true)) return;
    const row = JSON.parse(readFileSync(join(directory, MARK), "utf8")) as Partial<Moved> | null;
    if (typeof row?.host !== "string" || typeof row.folder !== "string" || typeof row.at !== "string") return;
    return `This session was moved to ${row.host} (${row.folder}) on ${row.at.slice(0, 10)}. It may have continued there without these changes.`;
  } catch { return; }
}
