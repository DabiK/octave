// Le serveur ne choisit jamais un chemin absolu sur cet ordinateur. Pas de tar à déballer depuis une source distante :
// chaque entrée est créée une fois dans le staging, sans lien parent, fichier spécial, chemin Git ou état d'Octave caché.
import { chmodSync, closeSync, constants, copyFileSync, createReadStream, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, symlinkSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { once } from "node:events";
import type { Readable, Writable } from "node:stream";

export const PART = "octave-part:";
type Section = "project" | "sessions" | "code";
type Entry = { section: Section; path: string; mode: number; kind: "file" | "directory" | "link"; target?: string };
export type Parcel = Entry | { data: string } | { end: true };

export async function emit(output: Writable, parcel: Parcel): Promise<void> {
  if (!output.write(`${PART}${JSON.stringify(parcel)}\n`)) await once(output, "drain");
}

export async function streamFile(output: Writable, input: Readable, entry: Entry): Promise<void> {
  await emit(output, entry);
  for await (const chunk of input) await emit(output, { data: (chunk as Buffer).toString("base64") });
  await emit(output, { end: true });
}

export async function streamFiles(output: Writable, root: string, paths: string[], section: Section): Promise<void> {
  for (const raw of paths) {
    const path = raw.replace(/\/$/, ""), file = join(root, path), info = lstatSync(file), base = { path, section, mode: info.mode & 0o777 };
    if (info.isDirectory()) await emit(output, { ...base, kind: "directory" });
    else if (info.isSymbolicLink() && section === "project") await emit(output, { ...base, kind: "link", target: readlinkSync(file) });
    else if (info.isFile()) await streamFile(output, createReadStream(file), { ...base, kind: "file" });
    else throw new Error("The source changed during the move. Review it again.");
  }
}

/** cpSync peut créer des dossiers 0755 sur macOS. Même dans le staging, aucun élément de session ne doit être public. */
export function copyPrivate(source: string, destination: string): void {
  const info = lstatSync(source);
  if (info.isDirectory()) {
    mkdirSync(destination, { mode: 0o700 });
    for (const name of readdirSync(source)) copyPrivate(join(source, name), join(destination, name));
  } else if (info.isFile()) {
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
    chmodSync(destination, 0o600);
  } else throw new Error("Unexpected link or special file in the session.");
}

export function safePath(root: string, path: string): string {
  if (!isAbsolute(root) || resolve(root) !== root || typeof path !== "string" || path.includes("\0") || path.split("/").some(part => !part || /^\.{1,2}$|^\.(git|harness-state)$/i.test(part)))
    throw new Error("Unsafe path in the move.");
  const target = join(root, path);
  for (let parent = dirname(target); parent !== root; parent = dirname(parent)) {
    const entry = lstatSync(parent, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error("Unsafe parent in the move.");
  }
  return target;
}

/** Seul l'appelant choisit les trois racines. L'archive Git est terminée et vérifiée avant les fichiers modifiés. */
export class Intake {
  private fd?: number;
  private bundle = false;
  private readonly root: string;
  private readonly restore: () => Promise<void>;
  constructor(root: string, restore: () => Promise<void>) { this.root = root; this.restore = restore; }

  async accept(part: Parcel): Promise<void> {
    if ("data" in part) {
      if (this.fd === undefined) throw new Error("Unexpected file data.");
      const bytes = Buffer.from(part.data, "base64");
      if (writeSync(this.fd, bytes) !== bytes.length) throw new Error("Could not save the move.");
      return;
    }
    if ("end" in part) {
      if (this.fd === undefined) throw new Error("Unexpected end of file.");
      this.close();
      if (this.bundle) { this.bundle = false; await this.restore(); }
      return;
    }
    if (this.fd !== undefined) throw new Error("Incomplete file.");
    const { section, path, kind, target, mode } = part;
    if (section === "code" && kind === "file" && path === "bundle") {
      this.bundle = true;
      this.fd = openSync(join(this.root, "bundle"), "wx", 0o600);
      return;
    }
    if (section !== "project" && section !== "sessions") throw new Error("Unexpected section.");
    const root = join(this.root, section), file = safePath(root, path);
    if (section === "sessions" && /^[^/]+\/(moved\.json|engine\.json|requests\/owner\.json|requests\.lock)(\/|$)/.test(path))
      throw new Error("The session contains machine-local data.");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if (kind === "directory") mkdirSync(file, { mode: 0o700 });
    else if (kind === "file") this.fd = openSync(file, "wx", section === "sessions" ? 0o600 : (mode & 0o777) | 0o400);
    else if (kind === "link" && section === "project" && typeof target === "string" && !isAbsolute(target)
      && !relative(root, resolve(dirname(file), target)).split("/").includes("..")) symlinkSync(target, file);
    else throw new Error(`Cannot safely restore ${path}.`);
  }

  finish(): void { if (this.fd !== undefined) throw new Error("Incomplete move."); }
  close(): void { if (this.fd !== undefined) { closeSync(this.fd); this.fd = undefined; } }
}
