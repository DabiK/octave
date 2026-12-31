// L'adresse d'origine n'est jamais dans la session envoyée. La correspondance est privée et locale au service qui a poussé.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { publish } from "../execution-store.ts";
import { privateEntry } from "../private-entry.ts";
import { sessionLogRoot } from "../session-log.ts";
import { readMoved } from "./mark.ts";
import type { Project } from "./project.ts";
import type { SavedSession } from "./saved.ts";
import { snapshot } from "./reconcile.ts";

export interface Origin {
  directory: string; root: string; inside: string; sessions: string; lineage: string[];
  /** Première destination, identique à la marque locale même après un déplacement entre serveurs. */
  host: string; folder: string; at: string;
}

const key = (service: string, host: string, folder: string) => join(service, "moves", createHash("sha256").update(JSON.stringify([host, folder])).digest("hex"));

export function remember(service: string, host: string, folder: string, origin: Origin) {
  publish(key(service, host, folder), origin);
}

export async function departure(service: string, host: string, folder: string, at: string, project: Project, saved: SavedSession): Promise<Origin> {
  const parent = join(service, "moves");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  privateEntry(parent, true);
  const directory = mkdtempSync(join(parent, "origin-"));
  try {
    await snapshot(project.root, directory, project);
    const record = { directory, root: project.root, inside: project.inside, sessions: saved.root, lineage: saved.lineage, host, folder, at };
    remember(service, host, folder, record);
    return record;
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
}

export function lookup(service: string, host: string, folder: string, lineage: string[], environment: NodeJS.ProcessEnv): Origin | undefined {
  const path = key(service, host, folder);
  if (!existsSync(path)) return;
  privateEntry(path, false);
  const origin = JSON.parse(readFileSync(path, "utf8")) as Origin;
  const cwd = join(origin.root, origin.inside);
  if (lineage.length < origin.lineage.length || !origin.lineage.every((id, index) => id === lineage[lineage.length - origin.lineage.length + index]))
    return; // Une autre session du même projet n'est pas celle qui a été déplacée.
  const mark = readMoved(join(origin.sessions, origin.lineage[0]!));
  if (!mark || mark.host !== origin.host || mark.folder !== origin.folder || mark.at !== origin.at
    || realpathSync(cwd) !== cwd || sessionLogRoot(cwd, environment) !== origin.sessions)
    throw new Error("The original session or its folder changed here. Nothing will be overwritten.");
  return origin;
}
