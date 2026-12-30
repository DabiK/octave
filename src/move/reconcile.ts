// Le journal et Python voyagent à part. Ici seuls les fichiers de travail reviennent : ni .git ni l’index du serveur.
import { createHash } from "node:crypto";
import { constants, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { AgentRunError } from "../agent-run.ts";
import { git, names } from "./git.ts";
import { exclusions, reserved, secret } from "./project.ts";
import type { Locations, Project } from "./project.ts";

interface Base { root: string; inside?: string; privatePaths?: string[]; identity: string; head?: string; files: [string, string][] }
interface Change { path: string; kind: "add" | "modify" | "delete" }
/** En cas de doute, ne jamais rendre la source exécutable. */
export class RollbackFailed extends AgentRunError {}
export interface PreparedSessions { publish(): void; close(): Promise<void> }
type Prepare = (root: string) => Promise<PreparedSessions>;
export interface Reconciliation {
  changes: string[]; conflicts: string[]; excluded: string[]; details: Change[]; worktree?: string;
  apply(worktree: boolean, overwriteConflicts?: boolean, signal?: AbortSignal, prepare?: Prepare): Promise<string>;
}

const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });
const stale = () => new AgentRunError("The project changed after review. Review the return again.");
const blocked = "blocked";
type PrivatePath = (path: string, leaf?: boolean) => boolean;
function allowed(path: string, privatePath: PrivatePath): boolean {
  return !privatePath(path) && path.split("/").every(part => {
    // Sur macOS certains caractères invisibles ne distinguent pas deux noms (en particulier .git).
    const name = part.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
    return name && name !== "." && name !== ".." && !secret(name) && !part.includes("\ufffd");
  });
}

function identity(root: string): string {
  const entry = lstatSync(root, { bigint: true });
  if (!entry.isDirectory() || realpathSync(root) !== root) throw stale();
  return `${entry.dev}:${entry.ino}`;
}

/** Un lien, un dépôt imbriqué ou un fichier à la place d’un dossier n’autorise jamais à poursuivre la descente. */
function parents(root: string, path: string, created?: string[]): boolean {
  let folder = root;
  for (const part of path.split("/").slice(0, -1)) {
    folder = join(folder, part);
    const entry = stat(folder);
    if (!entry) {
      if (!created) return true;
      mkdirSync(folder);
      created.push(folder);
    } else if (!entry.isDirectory() || stat(join(folder, ".git"))) return false;
  }
  return true;
}

/** Chaîne vide : absent. Empreinte du contenu et des droits, jamais le contenu dans les métadonnées. */
async function version(file: string, signal?: AbortSignal, copy?: string): Promise<string> {
  signal?.throwIfAborted();
  const entry = stat(file);
  if (!entry) return "";
  const hash = createHash("sha256");
  if (entry.isSymbolicLink()) {
    const link = readlinkSync(file);
    if (copy) symlinkSync(link, copy);
    return `link:${hash.update(link).digest("hex")}`;
  }
  if (!entry.isFile()) return blocked;
  const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const mode = entry.mode & 0o777;
    const output = copy ? await open(copy, "wx", 0o600) : undefined;
    try {
      for await (const chunk of input.createReadStream({ autoClose: false, signal })) {
        hash.update(chunk);
        if (output) await output.writeFile(chunk);
      }
      await output?.chmod(mode);
    } finally { await output?.close(); }
    return `${mode}:${hash.digest("hex")}`;
  } finally { await input.close(); }
}

/** Départ : l’inventaire du transfert, complété par les fichiers suivis que le paquet Git transporte implicitement. */
export async function snapshot(root: string, directory: string, project: Project): Promise<void> {
  if (project.root !== root) throw new AgentRunError("Invalid project root.");
  const base: Base = { root, inside: project.inside, privatePaths: project.privatePaths, identity: identity(root), head: project.git?.head, files: [] };
  const source = project.frozen?.root ?? root;
  const tracked = project.frozen?.tracked ?? (project.git ? names(await git(root, ["ls-files", "--cached", "-z"])) : []);
  for (const path of new Set([...tracked, ...project.files])) {
    if (!allowed(path, project.privatePath ?? reserved) || !parents(source, path)) continue;
    const value = await version(join(source, path));
    if (value && value !== blocked) base.files.push([path, value]);
  }
  writeFileSync(join(directory, "base.json"), JSON.stringify(base), { flag: "wx", mode: 0o600 });
}

/** La revue ne propose pas d’inclure un fichier que le retour refuserait ensuite. */
export function returnFilter(root: string, directory: string, locations: Locations) {
  const base = JSON.parse(readFileSync(join(directory, "base.json"), "utf8")) as Base;
  const { privatePath } = exclusions(root, join(root, base.inside ?? ""), locations, base.privatePaths);
  return (path: string) => {
    const name = path.replace(/\/$/, "");
    return allowed(name, privatePath) && !privatePath(name, true);
  };
}

/** L’inventaire de retour est complet, à l’exception de `left` : un fichier ignoré n’est pas une suppression. */
async function incoming(staged: string, omitted: Set<string>, privatePath: PrivatePath, signal?: AbortSignal, excluded?: Set<string>) {
  const files = new Map<string, string>();
  async function walk(folder: string) {
    for (const name of readdirSync(join(staged, folder))) {
      signal?.throwIfAborted();
      const path = join(folder, name), file = join(staged, path);
      if (omitted.has(path)) continue;
      if (!allowed(path, privatePath)) {
        if (!reserved(path)) excluded?.add(path);
        continue;
      }
      if (lstatSync(file).isDirectory()) {
        if (!stat(join(file, ".git"))) await walk(path);
      } else {
        if (privatePath(path, true)) { excluded?.add(path); continue; }
        const value = await version(file, signal);
        if (!value || value === blocked) throw stale();
        files.set(path, value);
      }
    }
  }
  await walk("");
  return files;
}

function nextWorktree(root: string): string {
  for (let i = 1; ; i++) {
    const path = `${root}-octave${i === 1 ? "" : `-${i}`}`;
    if (!stat(path)) return path;
  }
}

/** Retour : ne changer que ce qui a évolué sur le serveur. Une édition identique des deux côtés est déjà en place. */
export async function reconcile(root: string, directory: string, staged: string, left: string[] = [], locations: Locations & { inside?: string } = {}): Promise<Reconciliation> {
  const base = JSON.parse(readFileSync(join(directory, "base.json"), "utf8")) as Base;
  if (base.root !== root || base.identity !== identity(root)) throw new AgentRunError("This is not the original project folder.");
  staged = realpathSync(staged);
  const stageId = identity(staged), omitted = new Set(left.map(path => path.replace(/\/$/, "")));
  const inside = base.inside ?? locations.inside ?? "";
  const protect = () => exclusions(root, join(root, inside), locations, base.privatePaths);
  const { privatePath, privatePaths, relativeLogs } = protect();
  const excluded = new Set<string>();
  const original = new Map(base.files), remote = await incoming(staged, omitted, privatePath, undefined, excluded);
  // L’index neuf provient du commit de départ, pas des fichiers reçus ni de l’index source.
  const tracked = base.head && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base.head) && stat(join(root, ".git"))
    ? await git(root, ["ls-tree", "-rz", "--name-only", base.head]).catch(() => undefined) : undefined;
  if (tracked !== undefined) {
    for (const path of names(tracked)) {
      if (!allowed(path, privatePath) || privatePath(path, true)) excluded.add(path);
    }
  }
  const local = new Map<string, string>(), same = new Map<string, string>();
  const details: Change[] = [], conflicts: string[] = [];
  for (const path of [...new Set([...original.keys(), ...remote.keys()])].sort()) {
    // Une ancienne base peut encore contenir un fichier désormais privé : ne pas en déduire une suppression.
    if (privatePath(path, true)) continue;
    if (!allowed(path, privatePath)) throw new AgentRunError("Invalid project snapshot.");
    const before = original.get(path) ?? "", after = remote.get(path) ?? "";
    if (before === after || path.split("/").some((_, i, parts) => omitted.has(parts.slice(0, i + 1).join("/")))) continue;
    const current = parents(root, path) ? await version(join(root, path)) : blocked;
    if (current === after) { same.set(path, current); continue; }
    local.set(path, current);
    details.push({ path, kind: !after ? "delete" : !current ? "add" : "modify" });
    if (current !== before) conflicts.push(path);
  }
  const worktree = tracked !== undefined ? nextWorktree(root) : undefined;
  const needsApproval = conflicts.length > 0;
  return { changes: [...local.keys()], details, conflicts, excluded: [...excluded].sort(), worktree, async apply(separate, overwriteConflicts, signal, prepare) {
    signal?.throwIfAborted();
    if (separate && !worktree) throw new AgentRunError("A separate worktree requires a Git commit at departure.");
    if (!separate && needsApproval && overwriteConflicts !== true) throw new AgentRunError("Confirm overwriting conflicts or choose a separate worktree.");
    const current = protect();
    if (identity(root) !== base.identity || identity(staged) !== stageId || !isDeepStrictEqual(privatePaths, current.privatePaths)
      || !isDeepStrictEqual(relativeLogs, current.relativeLogs)
      || !isDeepStrictEqual(remote, await incoming(staged, omitted, privatePath, signal))) throw stale();
    if (!separate) {
      for (const [path, value] of same) if (!parents(root, path) || await version(join(root, path), signal) !== value) throw stale();
      if (identity(root) !== base.identity) throw stale();
      await install(root, staged, local, remote, privatePath, signal, prepare);
      return root;
    }
    const target = worktree!;
    checkDestination(target, inside, locations);
    if (stat(target) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base.head!) ||
      (await git(root, ["rev-parse", "--show-toplevel"])).trimEnd() !== root) throw stale();
    // Pas de checkout implicite (filtres, fichiers secrets, hooks). Seul l’index neuf part du commit d’origine.
    mkdirSync(target, { mode: 0o700 });
    let registered = false;
    try {
      await git(root, ["worktree", "add", "--no-checkout", "--detach", target, base.head!]);
      registered = true;
      await git(target, ["read-tree", "HEAD"]);
      await install(target, staged, new Map([...remote.keys()].map(path => [path, ""])), remote, privatePath, signal, prepare);
      return target;
    } catch (error) {
      if (error instanceof RollbackFailed) throw error;
      try {
        if (registered && readdirSync(target).every(name => name === ".git")) await git(root, ["worktree", "remove", "--force", target]);
        else if (!registered && stat(target) && !readdirSync(target).length) rmdirSync(target);
        if (stat(target)) throw stale();
      } catch { throw new RollbackFailed(`Could not roll back the separate worktree at ${target}.`); }
      throw error;
    }
  } };
}

/** Une nouvelle racine (projet complet ou worktree) ne doit pas recouvrir un profil local. */
export function checkDestination(root: string, inside: string, locations: Locations, staged?: string) {
  const { privatePath, privatePaths } = exclusions(root, join(root, inside), locations);
  if (privatePaths.length) throw new AgentRunError("Choose a project folder outside private account and service locations.");
  // Sans origine, le dossier est publié d’un bloc, y compris les fichiers extraits du paquet Git.
  // Refuser l’ensemble plutôt que de retirer silencieusement une partie du projet.
  function check(source: string, folder: string) {
    for (const entry of readdirSync(join(source, folder), { withFileTypes: true })) {
      if (!folder && entry.name === ".git" && entry.isDirectory()) continue; // Dépôt créé localement.
      const path = join(folder, entry.name);
      if (privatePath(path)) throw new AgentRunError("The project contains a private account or service path.");
      if (entry.isDirectory()) check(source, path);
      if (entry.isSymbolicLink()) checkLink(source, path, join(source, path), privatePath);
    }
  }
  if (staged) check(staged, "");
}

/** Aucun lien importé ne doit viser un chemin privé ou pouvoir sortir par un autre lien. */
function checkLink(root: string, path: string, file: string, privatePath: PrivatePath) {
  const link = readlinkSync(file), target = relative(root, resolve(root, dirname(path), link));
  // « lien/.. » n’est pas nécessairement le dossier de départ, même si resolve() le simplifie.
  const parts = link.split("/").filter(part => part && part !== ".");
  while (parts[0] === "..") parts.shift();
  if (isAbsolute(link) || parts.includes("..") || !allowed(target, privatePath) || !parents(root, target) || stat(join(root, target))?.isSymbolicLink())
    throw new AgentRunError(`Unsafe symbolic link: ${path}.`);
}

/** La publication synchrone des journaux est la dernière opération qui puisse annuler l’installation.
 * Les verrous restent tenus pendant la remise en place des originaux. */
async function install(root: string, staged: string, expected: Map<string, string>, remote: Map<string, string>, privatePath: PrivatePath, signal?: AbortSignal, prepare?: Prepare) {
  signal?.throwIfAborted();
  const sessions = await prepare?.(root);
  try {
    signal?.throwIfAborted();
    if (expected.size) await installFiles(root, staged, expected, remote, privatePath, signal, sessions);
    else sessions?.publish();
  } finally { await sessions?.close(); }
}

/** Prépare toutes les copies, puis réserve les originaux par renommage. linkSync refuse un nom repris entre-temps.
 * Le répertoire de secours reste hors des futurs transferts et n’est effacé que si la reprise a réussi. */
async function installFiles(root: string, staged: string, expected: Map<string, string>, remote: Map<string, string>, privatePath: PrivatePath, signal?: AbortSignal, sessions?: PreparedSessions) {
  const state = join(root, ".harness-state"), existing = stat(state);
  if (existing && !existing.isDirectory()) throw new AgentRunError("Unsafe project state folder.");
  if (!existing) mkdirSync(state, { mode: 0o700 });
  const temp = mkdtempSync(join(state, "return-")), created: string[] = [];
  const jobs = [...expected].map(([path, before], i) => ({ path, before, after: remote.get(path) ?? "", target: join(root, path),
    old: join(temp, `${i}.old`), fresh: join(temp, `${i}.new`), moved: false, installed: false }));
  let keep = false;
  try {
    writeFileSync(join(temp, "paths.json"), JSON.stringify([...expected.keys()]), { mode: 0o600 });
    for (const { path, before, after, target, fresh } of jobs) {
      if (before === blocked || !parents(root, path)) throw new AgentRunError(`Cannot replace a folder or traverse a link: ${path}.`);
      if (await version(target, signal) !== before) throw stale();
      if (after && (!parents(staged, path) || await version(join(staged, path), signal, fresh) !== after)) throw stale();
    }
    for (const job of jobs) {
      const { path, before, target, old, fresh, after } = job;
      signal?.throwIfAborted();
      if (!parents(root, path, created)) throw stale();
      if (before) {
        if (stat(target)?.isDirectory()) throw stale();
        renameSync(target, old);
        job.moved = true;
        if (await version(old, signal) !== before) throw stale();
      }
      signal?.throwIfAborted();
      if (after) {
        if (!parents(root, path)) throw stale();
        if (after.startsWith("link:")) checkLink(root, path, fresh, privatePath);
        linkSync(fresh, target);
        job.installed = true;
      }
    }
    // Une création plus tardive peut désormais masquer la cible d’un lien.
    for (const { path, after, fresh } of jobs) if (after.startsWith("link:")) checkLink(root, path, fresh, privatePath);
    signal?.throwIfAborted();
    sessions?.publish();
  } catch (error) {
    for (const { path, target, old, installed, moved, after } of jobs.reverse()) {
      if (!installed && !moved) continue;
      try {
        if (!parents(root, path)) throw stale();
        if (installed) {
          if (await version(target) !== after) throw stale();
          unlinkSync(target);
        }
        if (moved) linkSync(old, target);
      } catch { keep = true; }
    }
    for (const folder of created.reverse()) try { rmdirSync(folder); } catch { /* Ne retirer que les dossiers encore vides. */ }
    if (keep) throw new RollbackFailed(`${error instanceof RollbackFailed ? error.message + " " : ""}Another change prevented rollback. Original files are in ${temp}.`);
    throw error;
  } finally {
    if (!keep) try { rmSync(temp, { recursive: true, force: true }); } catch { /* Un reste privé n’annule pas une publication. */ }
    if (!existing) try { rmdirSync(state); } catch { /* Le journal ou une sauvegarde l’utilise. */ }
  }
}
