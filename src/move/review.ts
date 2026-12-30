// La revue porte sur l’index, les fichiers et la sauvegarde. Le verrou de la session n’empêche pas
// un éditeur d’enregistrer un fichier pendant ce temps, même un fichier jusque-là propre pour Git.
import { createHash } from "node:crypto";
import { chmodSync, constants, lstatSync, mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import type { Project } from "./project.ts";
import type { SavedSession } from "./saved.ts";

type Save = Pick<SavedSession, "root" | "files" | "id" | "lineage">;
const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const stamp = (s: BigIntStats) => [s.dev, s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].join(":");
export const changed = () => new AgentRunError("The source changed during the move. Review it again.");

/** Un parent devenu lien ou fichier signifie que le chemin suivi n’existe plus. */
function* entries(root: string, paths: string[]) {
  const folders = new Map([[".", true]]);
  function folder(path: string): boolean {
    const known = folders.get(path);
    if (known !== undefined) return known;
    const found = folder(dirname(path)) && !!stat(join(root, path))?.isDirectory();
    folders.set(path, found);
    return found;
  }
  for (const path of new Set(paths.map(name => name.replace(/\/$/, "")))) {
    const source = join(root, path);
    yield { path, source, info: folder(dirname(path)) ? stat(source) : undefined };
  }
}

/** Le commit de transport est daté, son arbre ne l’est pas. Pas de contenu ni d’empreinte dans les logs. */
function capture(project: Project, saved: Save, expected?: Map<string, string>): string {
  const { git, inside, files, replaced, left } = project;
  const hash = createHash("sha256").update(JSON.stringify([inside, files, replaced, left, saved.id, saved.lineage, saved.files,
    git && { ...git, store: undefined, index: undefined, size: undefined }]));
  function record(root: string, paths: string[]) {
    const info = stat(root);
    if (!info?.isDirectory()) throw changed();
    hash.update(JSON.stringify([root, String(info.dev), String(info.ino)]));
    for (const { path, source, info } of entries(root, paths)) {
      const value = info ? stamp(info) : "";
      expected?.set(source, value);
      hash.update(JSON.stringify([path, value]));
    }
  }
  record(project.root, [...files, ...(git?.tracked ?? [])]);
  record(saved.root, saved.files);
  return hash.digest("hex");
}

export const reviewKey = (project: Project, saved: Save) => capture(project, saved);

/** Ni lien physique (l’éditeur pourrait le modifier), ni traversée d’un lien remplacé pendant la copie. */
async function freeze(root: string, paths: string[], target: string, expected: Map<string, string>, signal?: AbortSignal) {
  mkdirSync(target, { mode: 0o700 });
  const folders: [string, number][] = [], links: [string, string][] = [];
  for (const { path, source, info } of entries(root, paths)) {
    signal?.throwIfAborted();
    if (expected.get(source) !== (info ? stamp(info) : "")) throw changed();
    if (!info) continue; // Suppression suivie ou extraction partielle.
    const file = join(target, path), mode = Number(info.mode & 0o777n);
    mkdirSync(dirname(file), { recursive: true });
    if (info.isDirectory()) {
      mkdirSync(file, { recursive: true });
      folders.push([file, mode]);
    } else if (info.isSymbolicLink()) {
      links.push([file, readlinkSync(source)]);
      if (stamp(lstatSync(source, { bigint: true })) !== stamp(info)) throw changed();
    } else if (info.isFile()) {
      const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (stamp(await input.stat({ bigint: true })) !== stamp(info)) throw changed();
        const output = await open(file, "wx", 0o600);
        try {
          // Le signal peut arriver entre open() et la création d’un flux. Garder ici
          // les deux descripteurs et leurs erreurs dans le même try/finally.
          const buffer = Buffer.allocUnsafe(64 * 1024);
          for (;;) {
            signal?.throwIfAborted();
            const { bytesRead } = await input.read(buffer);
            if (!bytesRead) break;
            await output.writeFile(buffer.subarray(0, bytesRead));
          }
          await output.chmod(mode);
        } finally { await output.close(); }
        if (stamp(await input.stat({ bigint: true })) !== stamp(info)) throw changed();
      } finally { await input.close(); }
    }
  }
  // Aucun chemin n’est créé sous un lien, même en cas de mutation concurrente de la source.
  for (const [file, link] of links) symlinkSync(link, file);
  for (const [file, mode] of folders.reverse()) chmodSync(file, mode);
}

/** La base du retour et l’archive lisent la même copie privée. Les fichiers suivis propres ne sont
 * pas dans l’archive (ils arrivent via l’arbre Git), mais il les faut pour la base du retour. */
export async function freezeMove(project: Project, saved: Save, temporary: string, managed = false, signal?: AbortSignal) {
  const root = join(temporary, "files"), sessions = join(temporary, "sessions"), tracked = managed ? project.git?.tracked ?? [] : [];
  const expected = new Map<string, string>(), key = capture(project, saved, expected);
  try {
    await freeze(project.root, [...project.files, ...tracked], root, expected, signal);
    await freeze(saved.root, saved.files, sessions, expected, signal);
  } catch (error) {
    if (error instanceof AgentRunError || signal?.aborted) throw error;
    throw new AgentRunError(`Files failed: ${error instanceof Error ? error.message : "Could not prepare files."}`);
  }
  return { root, tracked, sessions, key };
}
