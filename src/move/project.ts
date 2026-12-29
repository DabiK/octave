// Ce qui part du projet : l'état exact du dépôt (commit, index, fichiers modifiés et nouveaux), ou tout le dossier sans Git.
// Rien n'est écrit dans le dépôt de la personne : les objets créés restent dans un dépôt temporaire.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { git, gitMaybe, names, startGit } from "./git.ts";

export interface Origin { /** Vide : adresse illisible, qui peut cacher un accès. */ url: string; /** Adresse à afficher. */ shown: string; /** Le serveur peut essayer de la cloner. */ clonable: boolean }
export interface GitState {
  branch?: string; head?: string;
  /** Commit temporaire dont l'arbre est l'index, avec ses changements déjà ajoutés. */
  index: string;
  format: string; origin?: Origin; upstream?: string; user?: { name: string; email: string };
  /** Commits que le serveur peut déjà avoir par son clone. */
  known: string[];
  /** Fichiers déjà ajoutés à l'index. */ staged: string[];
  unpushed: number; branches: number; stashes: number; tags: number; shallow: boolean;
  /** Marques de l'index que `git status` ne montre pas et qu'un arbre ne garde pas : ajout prévu, fichiers dont Git cache les modifications. */
  added: string[]; skipped: string[]; assumed: string[];
  /** Octets du dépôt et de ses fichiers suivis, pour vérifier la place sur le serveur. */
  size: number;
  /** Dépôt temporaire qui lit les objets du projet. */
  store: string;
}
export interface Project {
  /** Racine copiée : celle du dépôt, sinon le dossier de la session. */
  root: string;
  /** Dossier de la session sous cette racine. */
  inside: string;
  git?: GitState;
  /** Fichiers envoyés tels quels, relatifs à la racine. */
  files: string[];
  bytes: number;
  /** Fichiers suivis modifiés ou supprimés : l'ancienne version doit d'abord disparaître. */
  replaced: string[];
  /** Ce qui reste sauf demande : fichiers ignorés, dépôts imbriqués et, sans Git, secrets évidents. */
  left: string[];
  notes: string[];
}

const STATE = ".harness-state";
/** Sans Git, rien ne dit ce qui se reconstruit : ces dossiers dépendent du système et ne partent que sur demande. */
const REBUILT = new Set(["node_modules", ".venv", "venv", "__pycache__", ".DS_Store"]);
/** Noms de secrets. Nouveaux pour Git, ou sans Git, personne n'a dit qu'ils étaient privés : ils ne partent que sur demande. */
const SECRETS = /^(\.env(\.(?!(example|sample|template|dist)$).+)?|\.netrc|\.npmrc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx))$/i;
export const secret = (path: string) => SECRETS.test(basename(path));
const outsideState = [".", `:(exclude,glob)**/${STATE}/**`];
const inProgress = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "BISECT_LOG"];
const slashes = (path: string) => path.split(sep).join("/");

/** Fichiers, liens et dossiers (finis par « / ») sous `path`. L'état d'Octave ne part jamais par ici, ni ce que tar ne sait pas copier. */
function walk(root: string, path: string, skip: (path: string, entry: Stats) => boolean, found: string[] = []): string[] {
  const entry = lstatSync(join(root, path));
  if (path && skip(path, entry)) return found;
  if (entry.isFile() || entry.isSymbolicLink()) found.push(path);
  if (!entry.isDirectory()) return found;
  if (path) found.push(`${path}/`);
  for (const name of readdirSync(join(root, path)).sort()) if (name !== STATE) walk(root, path ? `${path}/${name}` : name, skip, found);
  return found;
}

/** Lit ce qui se trouve vraiment à un chemin suivi. Sous un parent devenu fichier ou lien, il n'y a plus rien : suivre le lien sortirait du projet. */
function reader(root: string): (path: string) => Stats | undefined {
  const folders = new Map([["", true]]), parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
  const read = (path: string) => folder(parent(path)) ? lstatSync(join(root, path), { throwIfNoEntry: false }) : undefined;
  const folder = (path: string): boolean => {
    const known = folders.get(path) ?? read(path)?.isDirectory() ?? false;
    folders.set(path, known);
    return known;
  };
  return read;
}

const size = (root: string, files: readonly string[]) => files.reduce((total, path) => { const entry = lstatSync(join(root, path)); return total + (entry.isFile() ? entry.size : 0); }, 0);

/** Dépôt imbriqué, avec ou sans fichiers extraits. Sa configuration peut contenir un accès. */
const nested = (folder: string) => existsSync(join(folder, ".git")) || ["HEAD", "objects", "refs"].every(name => existsSync(join(folder, name)));

/** Retire tout mot de passe ou jeton de l'adresse : il ne part pas sur le serveur et ne s'affiche pas. */
export function readOrigin(value: string): Origin {
  // utilisateur@machine:chemin, ou raccourci:chemin. Une arobase dans ce dernier peut suivre un mot de passe.
  if (/^([^/:@]+@[^/:@]+:(?!\/\/|:)|[\w.][\w.-]*:(?!\/\/|:)[^@?]*$)/.test(value)) return { url: value, shown: value.slice(value.indexOf("@") + 1).replace(":", "/").replace(/\.git$/, ""), clonable: true };
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") url.username = "";
    url.password = url.search = url.hash = "";
    if (["https:", "http:", "ssh:", "git:", "file:"].includes(url.protocol)) return { url: url.href, shown: `${url.host}${url.pathname}`.replace(/\.git$/, ""), clonable: url.protocol === "https:" || url.protocol === "ssh:" };
  } catch { /* Un chemin, ou une forme inconnue. */ }
  return /[:@?]/.test(value) ? { url: "", shown: "its address", clonable: false } : { url: value, shown: value, clonable: false };
}

async function readGit(root: string, store: string): Promise<{ state: GitState; changed: string[] }> {
  const entry = reader(root);
  const busy = [];
  for (const name of inProgress) if (existsSync(resolve(root, (await git(root, ["rev-parse", "--git-path", name])).trim()))) busy.push(name);
  if (busy.length || await git(root, ["ls-files", "-u"])) throw new AgentRunError("A merge, rebase or similar Git operation is in progress. Finish or abort it, then move the session.");
  const head = await gitMaybe(root, ["rev-parse", "--verify", "-q", "HEAD"]), branch = await gitMaybe(root, ["symbolic-ref", "-q", "--short", "HEAD"]);
  const format = await gitMaybe(root, ["rev-parse", "--show-object-format"]) ?? "sha1";
  const [objects, index, shallow] = await Promise.all(["objects", "index", "shallow"].map(async name => resolve(root, (await git(root, ["rev-parse", "--git-path", name])).trim())));
  await git(root, ["init", "-q", "--bare", "--template=", `--object-format=${format}`, store]);
  mkdirSync(join(store, "objects/info"), { recursive: true });
  writeFileSync(join(store, "objects/info/alternates"), `${objects}\n`);
  if (existsSync(shallow!)) copyFileSync(shallow!, join(store, "shallow"));
  // Une copie de l'index : write-tree réécrit celui qu'il lit.
  const copy = join(store, "octave-index");
  if (existsSync(index!)) {
    // Git relit les fichiers modifiés après la date de l'index : une copie plus récente cacherait une modification de la même seconde.
    const date = Math.floor(statSync(index!).mtimeMs) / 1000;
    copyFileSync(index!, copy);
    utimesSync(copy, date, date);
  }
  const tree = (await git(root, ["write-tree"], { env: { GIT_INDEX_FILE: copy, GIT_OBJECT_DIRECTORY: join(store, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects! } })).trim();
  const commit = (await git(store, ["-c", "user.name=Octave", "-c", "user.email=octave@localhost", "commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "Octave move"])).trim();
  await git(store, ["update-ref", "refs/octave/index", commit]);
  // Git cache les modifications des fichiers marqués skip-worktree ou assume-unchanged : la copie de l'index perd ces marques.
  const env = { GIT_INDEX_FILE: copy, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.splitIndex", GIT_CONFIG_VALUE_0: "false" };
  const flagged = names(await git(root, ["ls-files", "-v", "-z"])).filter(line => !line.startsWith("H")).map(line => ({ tag: line[0]!, path: line.slice(2) }));
  const skipped = flagged.filter(({ tag }) => tag.toUpperCase() === "S").map(({ path }) => path), assumed = flagged.filter(({ tag }) => tag !== tag.toUpperCase()).map(({ path }) => path);
  for (const [flag, paths] of [["--no-skip-worktree", skipped], ["--no-assume-unchanged", assumed]] as const)
    if (paths.length) await git(root, ["update-index", flag, "-z", "--stdin"], { env, input: paths.join("\0") + "\0" });
  // Extraction partielle : ces fichiers ne manquent pas, la personne ne les a pas demandés. Le serveur les a tous.
  const partial = await gitMaybe(root, ["config", "--type=bool", "core.sparseCheckout"]) === "true", absent = new Set(partial ? skipped.filter(path => !entry(path)) : []);
  const diff = async (...only: string[]) => names(await git(root, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-relative", "--ignore-submodules=all", ...only, "--", ...outsideState], { env })).filter(path => !absent.has(path));
  const staged = names(await git(root, ["diff", "--cached", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-relative", "--ignore-submodules=all", "--", ...outsideState]));
  const changed = await diff(), added = (await diff("--diff-filter=A")).filter(path => entry(path));
  if (head) await git(store, ["update-ref", "refs/octave/head", head]);
  const address = await gitMaybe(root, ["config", "remote.origin.url"]), origin = address ? readOrigin(address) : undefined;
  const upstream = branch && await gitMaybe(root, ["config", `branch.${branch}.remote`]) === "origin" ? await gitMaybe(root, ["config", `branch.${branch}.merge`]) : undefined;
  const [name, email] = [await gitMaybe(root, ["config", "user.name"]), await gitMaybe(root, ["config", "user.email"])];
  const known = origin ? [...new Set((await git(root, ["for-each-ref", "--format=%(objectname)", "refs/remotes/origin"])).split("\n").filter(Boolean))] : [];
  const counts = await git(root, ["count-objects", "-v"]), packed = [/^size: (\d+)/m, /^size-pack: (\d+)/m].reduce((total, pattern) => total + 1024 * Number(pattern.exec(counts)?.[1] ?? 0), 0);
  const tracked = names(await git(root, ["ls-files", "-z"])).reduce((total, path) => total + (entry(path)?.size ?? 0), 0);
  return { changed, state: { index: commit, format, store, known, size: packed + tracked, shallow: existsSync(shallow!), staged, added, skipped: skipped.filter(path => !absent.has(path)), assumed: assumed.filter(path => !absent.has(path)), ...(head ? { head } : {}), ...(branch ? { branch } : {}), ...(origin ? { origin } : {}),
    ...(origin?.url && upstream ? { upstream } : {}), ...(name && email ? { user: { name, email } } : {}),
    unpushed: head && origin ? Number(await git(root, ["rev-list", "--count", "HEAD", "--not", "--remotes=origin"])) : 0,
    branches: (await git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(item => item && item !== branch).length,
    tags: (await git(root, ["tag", "--list"])).split("\n").filter(Boolean).length,
    stashes: Number(await gitMaybe(root, ["rev-list", "--count", "--walk-reflogs", "refs/stash"]) ?? 0) } };
}

/** Racine du dépôt, ou rien hors d'un dépôt. Une panne de Git n'est pas une absence de dépôt : tout le dossier partirait, secrets compris. */
async function repository(cwd: string): Promise<string | undefined> {
  try { return (await git(cwd, ["rev-parse", "--show-toplevel"])).replace(/\n$/, ""); }
  catch (error) {
    let folder = cwd;
    while (!existsSync(join(folder, ".git")) && folder !== dirname(folder)) folder = dirname(folder);
    if (existsSync(join(folder, ".git")) || await gitMaybe(cwd, ["rev-parse", "--git-dir"])) throw new AgentRunError(`Git could not read this project. ${error instanceof Error ? error.message : ""}`);
    return;
  }
}

/** Inventaire du projet. `temporary` reçoit le dépôt temporaire et reste à l'appelant. */
export async function readProject(folder: string, temporary: string): Promise<Project> {
  const cwd = realpathSync(folder), top = await repository(cwd);
  if (!top) {
    const left: string[] = [], files = walk(cwd, "", (path, entry) => {
      const name = basename(path), folder = entry.isDirectory();
      if (!REBUILT.has(name) && !(folder ? nested(join(cwd, path)) : secret(path))) return false;
      left.push(folder ? `${path}/` : path);
      return true;
    });
    return { root: cwd, inside: "", files, bytes: size(cwd, files), replaced: [], left, notes: [] };
  }
  const root = realpathSync(top), { state, changed } = await readGit(root, join(temporary, "code.git")), entry = reader(root);
  const untracked = names(await git(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...outsideState]));
  const ignored = names(await git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", ...outsideState]));
  // Un fichier suivi devenu dossier : ce qu'il contient est dans les deux autres listes, fichiers ignorés à part.
  const present = changed.filter(path => entry(path)?.isDirectory() === false);
  // Un dépôt imbriqué est rendu comme un dossier : Git ne sait pas ce qu'il contient.
  // Un dépôt sans fichiers extraits a l'air d'un dossier ordinaire : Git énumère son contenu.
  const bare = untracked.filter(path => basename(path) === "HEAD" && path.includes("/") && nested(join(root, dirname(path)))).map(path => `${dirname(path)}/`);
  const stays = (path: string) => path.endsWith("/") || secret(path), loose = untracked.filter(path => !bare.some(folder => path.startsWith(folder)));
  const files = [...present, ...loose.filter(path => !stays(path))].flatMap(path => walk(root, path, () => false));
  const left = [...loose.filter(stays), ...bare, ...ignored].filter(path => basename(path) !== STATE).sort();
  const attributes = await gitMaybe(root, ["grep", "-l", "-e", "filter=lfs", "--", "*.gitattributes", ".gitattributes"]);
  return { root, inside: slashes(relative(root, cwd)), git: state, files, bytes: size(root, files), replaced: changed, left, notes: [
    ...(state.origin?.url === "" ? ["The address of origin. Octave cannot read it, and it may contain a password. Set it on the server with git remote add origin."] : []),
    ...(existsSync(join(root, ".gitmodules")) ? ["Git submodules are not moved. Run git submodule update --init on the server."] : []),
    ...(attributes ? ["Git LFS files are not moved. Run git lfs pull on the server."] : []),
    ...(await gitMaybe(root, ["config", "--type=bool", "core.sparseCheckout"]) === "true" ? ["The sparse checkout setting. The server gets every file."] : [])] };
}

/** Ajoute un fichier ou un dossier laissé de côté. `path` se lit depuis `cwd`, comme il a été tapé. */
export function include(project: Project, cwd: string, path: string): Project {
  const target = resolve(cwd, path), inside = slashes(relative(project.root, target));
  if (!inside || inside.startsWith("../") || inside === ".." || isAbsolute(inside)) throw new AgentRunError(`${path} is not inside the project.`);
  if (inside.split("/").some(part => part === ".git" || part === STATE)) throw new AgentRunError(`${path} cannot be added.`);
  if (!lstatSync(target, { throwIfNoEntry: false })) throw new AgentRunError(`${path} does not exist.`);
  if (!reader(project.root)(inside)) throw new AgentRunError(`${path} is behind a symbolic link. Add the link or the real file.`);
  const sent = new Set(project.files), added = walk(project.root, inside, () => false).filter(item => !sent.has(item));
  return { ...project, files: [...project.files, ...added], bytes: project.bytes + size(project.root, added),
    left: project.left.filter(item => { const name = item.replace(/\/$/, ""); return name !== inside && !name.startsWith(`${inside}/`); }) };
}

/** Paquet Git des commits que le serveur n'a pas, avec l'index. Jamais vide : le commit de l'index vient d'être créé. */
export function packCode(state: GitState, have: readonly string[], signal?: AbortSignal) {
  const child = startGit(state.store, ["bundle", "create", "--quiet", "-", "--stdin"], { signal });
  child.stdin.on("error", () => { /* Le code de sortie de Git fait foi. */ });
  child.stdin.end([...(state.head ? ["refs/octave/head"] : []), "refs/octave/index", ...have.map(commit => `^${commit}`), ""].join("\n"));
  return child;
}
