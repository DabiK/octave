// Ce qui part de la session : son dossier et ceux de sa lignée, qui portent les reçus, les échéances et les archives.
import { existsSync, readFileSync, readdirSync, lstatSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { privateEntry } from "../private-entry.ts";
import { loadResume } from "../session-resume.ts";
import type { ResumeBase } from "../session-resume.ts";
import { SESSION_ID_PATTERN } from "../session-log.ts";

export interface SavedSession {
  id: string; base: ResumeBase; root: string; directory: string;
  /** Fichiers et dossiers (finis par « / ») relatifs à `root`. */
  files: string[]; bytes: number;
  /** Échéances durables de la lignée. */
  schedules: number;
  /** De la session à son premier ancêtre. */
  lineage: string[];
}
/** Propres à cette machine : processus, verrou et emplacement de la session. */
const localOnly = (path: string) => /^[^/]+\/(engine\.json|moved\.json|attachment\.json|requests\/owner\.json|requests\.lock\/?)$/.test(path) || path.endsWith(".tmp");

function list(root: string, path: string, keep: (path: string) => boolean): string[] {
  const entry = lstatSync(join(root, path));
  if (entry.isSymbolicLink()) throw new AgentRunError(`${join(root, path)} is a symbolic link. A session folder cannot contain one.`);
  if (localOnly(path) || !keep(path)) return [];
  if (entry.isFile()) return [path];
  return entry.isDirectory() ? [`${path}/`, ...readdirSync(join(root, path)).sort().flatMap(name => list(root, `${path}/${name}`, keep))] : [];
}

/** Session de `cwd` à déplacer, vérifiée comme pour une reprise. */
export async function readSaved(root: string, cwd: string, prefix?: string, here = false): Promise<SavedSession> {
  const base = await loadResume(root, cwd, prefix, undefined, here), id = base.transcript.sessionId;
  // La sauvegarde peut encore être celle d'un ancêtre, si la session s'est arrêtée avant la sienne.
  const holder = basename(resolve(base.versionDirectory, "../.."));
  const files: string[] = [];
  const lineage: string[] = [];
  for (let next: unknown = id; next !== undefined;) {
    if (typeof next !== "string" || !SESSION_ID_PATTERN.test(next) || lineage.includes(next)) throw new AgentRunError("Invalid session lineage.");
    const current = next;
    lineage.push(current);
    if (current !== id && !existsSync(join(root, current))) throw new AgentRunError(`Session ${id.slice(0, 8)} continues session ${current.slice(0, 8)}, which is missing.`);
    privateEntry(join(root, current), true);
    // Les anciennes variables Python des ancêtres ne servent plus : les renvoyer pèserait sans rien apporter.
    files.push(...list(root, current, path => current === id || current === holder || path !== `${current}/resume`));
    next = (JSON.parse(readFileSync(join(root, current, "session.json"), "utf8")) as { resumedFrom?: unknown }).resumedFrom;
  }
  let schedules = 0;
  try { schedules = (JSON.parse(readFileSync(join(root, lineage.at(-1)!, "schedules.json"), "utf8")) as { schedules: unknown[] }).schedules.length; } catch { /* Aucune échéance. */ }
  return { id, base, root, directory: join(root, id), lineage, files, schedules,
    bytes: files.reduce((total, path) => total + (path.endsWith("/") ? 0 : lstatSync(join(root, path)).size), 0) };
}
