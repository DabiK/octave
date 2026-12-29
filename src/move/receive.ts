// Côté serveur de `octave move` : `octave move --receive ÉTAPE`, lancé par SSH. Tout s'assemble dans un dossier provisoire à côté de
// la destination ; la dernière étape vérifie la session puis le renomme. Une coupure avant ne laisse rien à la place définitive.
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AgentRunError } from "../agent-run.ts";
import { createModelAuth, hasModelAuth, modelAuthDirectory } from "../model-auth.ts";
import { createModelAccess } from "../models.ts";
import { PLATFORM } from "../resume-notice.ts";
import { SESSION_ID_PATTERN, sessionLogRoot } from "../session-log.ts";
import { loadResume } from "../session-resume.ts";
import { git, gitMaybe, output } from "./git.ts";
import type { GitState } from "./project.ts";
import { unpack } from "./tar.ts";

/** Change dès qu'une étape ou un champ change de sens : deux versions différentes refusent de se parler. */
/** 2 : `octave --resume ID --here`, la commande affichée à la fin, ouvre l'écran partagé. Avant, elle demandait `--chat`. */
export const PROTOCOL = 2;
export interface HelloRequest { name: string; to?: string; model: string }
export interface Hello { protocol: number; platform: string; free: number; folder: string; home: string; command: string; /** Le modèle de la session est connecté ici. */ model: boolean }
export interface OpenRequest {
  folder: string; inside: string; session: string;
  /** Sauvegarde qui doit se relire à l'arrivée, avec ses variables Python si elle en a. */
  version: string; python: boolean;
  replaced: string[];
  git?: Pick<GitState, "branch" | "head" | "index" | "format" | "upstream" | "user" | "known" | "added" | "skipped" | "assumed"> & { url?: string; clonable: boolean };
}
export interface Opened { cloned: boolean; have: string[] }
export interface Settled { folder: string; /** Le dossier provisoire n'a pas pu être effacé. */ remains?: boolean }
export type AbortRequest = Pick<OpenRequest, "folder" | "inside" | "session">;
/** La session a pris sa place, est en train de la prendre, ou il ne reste rien du déplacement. */
export interface Aborted { state: "moved" | "running" | "gone"; remains?: boolean }

/** Nom du dossier provisoire, choisi par l'ordinateur de départ : il peut l'annuler même si la réponse à `open` s'est perdue. */
export const PREFIX = ".octave-move-";
// `finish` et `abort` commencent par renommer MANIFEST : un seul des deux y arrive. Le nom pris par `finish` finit par son numéro de processus.
const MANIFEST = "move.json", FINISHING = "finishing.", ABORTING = "aborting";
const outward = (path: string) => path === ".." || path.startsWith("../") || isAbsolute(path);
const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Dossier de destination : celui demandé, depuis le dossier personnel, sinon le premier nom libre. */
function destination({ name, to }: Pick<HelloRequest, "name" | "to">, home: string): string {
  if (to !== undefined) {
    const folder = resolve(home, to.replace(/^~(?=\/|$)/, "."));
    if (present(folder) && !(lstatSync(folder).isDirectory() && !readdirSync(folder).length)) throw new AgentRunError(`${folder} already exists on the server. Choose another folder with --to.`);
    return folder;
  }
  for (let rank = 1; ; rank++) {
    const folder = join(home, rank === 1 ? name : `${name}-${rank}`);
    if (!present(folder)) return folder;
  }
}

/** Premier dossier existant au-dessus de la destination : son disque est celui qui recevra tout. */
function existing(folder: string): string {
  while (!existsSync(folder)) folder = dirname(folder);
  return folder;
}

async function modelReady(selector: string): Promise<boolean> {
  const directory = modelAuthDirectory();
  try {
    const access = createModelAccess(process.env, hasModelAuth(directory) ? await createModelAuth(directory) : {});
    await access.initialize();
    access.resolve(selector);
    return true;
  } catch { return false; }
}

async function hello({ name, to, model }: HelloRequest): Promise<Hello> {
  const home = homedir(), folder = destination({ name, to }, home), disk = statfsSync(existing(folder));
  await git(home, ["--version"]);
  return { protocol: PROTOCOL, platform: PLATFORM, free: disk.bavail * disk.bsize, folder, home, command: process.env.OCTAVE_COMMAND || "octave", model: await modelReady(model) };
}

interface Stage<Request = OpenRequest> { directory: string; project: string; cwd: string; sessions: string; /** Dossier des journaux, s'il est réglé hors du projet. */ outside?: string; request: Request }

function checked(directory: string | undefined, { folder, session, inside }: AbortRequest): string {
  if (!isAbsolute(folder) || !SESSION_ID_PATTERN.test(session) || isAbsolute(inside) || inside.split("/").includes("..")
    || !directory || !basename(directory).startsWith(PREFIX) || resolve(directory) !== directory || dirname(directory) !== dirname(folder)) throw new AgentRunError("Invalid move.");
  return directory;
}

function stage(directory: string | undefined): Stage {
  if (!directory || !isAbsolute(directory) || !basename(directory).startsWith(PREFIX) || !present(join(directory, MANIFEST))) throw new AgentRunError("Unknown move.");
  return layout(directory, JSON.parse(readFileSync(join(directory, MANIFEST), "utf8")) as OpenRequest);
}

function layout<Request extends AbortRequest>(directory: string, request: Request): Stage<Request> {
  const project = join(directory, "project");
  const final = sessionLogRoot(join(request.folder, request.inside)), path = relative(request.folder, final), within = !outward(path);
  return { directory, project, cwd: join(project, request.inside), sessions: within ? join(project, path) : join(final, basename(directory)), ...(within ? {} : { outside: final }), request };
}

/** `signal` : plus personne n'attend la réponse. */
async function open(directory: string | undefined, request: OpenRequest, signal: AbortSignal): Promise<Opened> {
  const { folder } = request, staging = checked(directory, request), project = join(staging, "project");
  destination({ name: "", to: folder }, "/");
  mkdirSync(dirname(folder), { recursive: true });
  mkdirSync(staging, { mode: 0o700 });
  try {
    writeFileSync(join(staging, MANIFEST), JSON.stringify(request), { mode: 0o600, flag: "wx" });
    const state = request.git;
    let cloned = false;
    if (state?.url && state.clonable) {
      cloned = await git(staging, ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=30", "clone", "-q", "--no-checkout", "--template=", "--", state.url, "project"], { signal }).then(() => true, () => false);
      if (!cloned) rmSync(project, { recursive: true, force: true });
    }
    if (!cloned) mkdirSync(project);
    if (state && !cloned) await git(project, ["init", "-q", "--template=", `--object-format=${state.format}`]);
    const have = state && cloned ? (await git(project, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { input: [...state.known, state.head ?? ""].filter(Boolean).join("\n") + "\n" }))
      .split("\n").filter(line => line.endsWith(" commit")).map(line => line.split(" ")[0]!) : [];
    // Sans clone, tout va plus vite que la lecture de l'entrée, qui dit si quelqu'un attend encore.
    await new Promise(done => setTimeout(done, 50));
    signal.throwIfAborted();
    return { cloned, have };
  } catch (error) { remove(staging); throw error; }
}

/** Une autre étape peut encore écrire dans ce dossier : on réessaie jusqu'à ce qu'il soit vide. */
const remove = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** Reçoit le paquet Git, puis remet la branche, le commit et l'index comme ils étaient. Les fichiers modifiés arrivent ensuite. */
async function code({ directory, project, request }: Stage, input: Readable): Promise<void> {
  const state = request.git!, bundle = join(directory, "code.bundle");
  await pipeline(input, createWriteStream(bundle, { mode: 0o600, flags: "wx" }));
  await git(project, ["bundle", "unbundle", bundle]);
  rmSync(bundle);
  if (state.branch) await git(project, ["symbolic-ref", "HEAD", `refs/heads/${state.branch}`]);
  // Un clone a pu créer la branche, à un autre commit et avec un autre suivi.
  if (state.branch) {
    await gitMaybe(project, ["config", "--remove-section", `branch.${state.branch}`]);
    if (!state.head) await git(project, ["update-ref", "-d", `refs/heads/${state.branch}`]);
  }
  if (state.head) await git(project, ["update-ref", ...(state.branch ? [`refs/heads/${state.branch}`] : ["--no-deref", "HEAD"]), state.head]);
  await git(project, ["read-tree", "--reset", "-u", `${state.index}^{tree}`]);
  for (const path of request.replaced) {
    const target = resolve(project, path);
    if (outward(relative(project, target))) throw new AgentRunError("Invalid move.");
    rmSync(target, { recursive: true, force: true });
    // Un dossier vidé peut être devenu un fichier ou un lien.
    for (let folder = dirname(target); folder !== project && present(folder) && !readdirSync(folder).length; folder = dirname(folder)) rmdirSync(folder);
  }
  if (state.url && !await gitMaybe(project, ["config", "remote.origin.url"])) await git(project, ["remote", "add", "origin", "--", state.url]);
  if (state.branch && state.upstream) for (const [key, value] of [["remote", "origin"], ["merge", state.upstream]]) await git(project, ["config", `branch.${state.branch}.${key}`, value!]);
  if (state.user && !await gitMaybe(project, ["config", "user.email"])) for (const key of ["name", "email"] as const) await git(project, ["config", `user.${key}`, state.user[key]]);
}

async function extract(root: string, input: Readable): Promise<void> {
  const child = unpack(root), done = output("tar", child);
  await Promise.all([done, pipeline(input, child.stdin).catch(() => { /* tar dit pourquoi il s'est arrêté. */ })]);
}

async function session({ sessions }: Stage, input: Readable): Promise<void> {
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  await extract(sessions, input);
}

/** Prend le déplacement pour lui seul, puis le termine. Un refus le rend : `abort` peut alors tout effacer. */
async function finish(current: Stage): Promise<Settled> {
  const free = join(current.directory, MANIFEST), taken = join(current.directory, FINISHING + process.pid);
  try { renameSync(free, taken); } catch { throw new AgentRunError("This move was cancelled."); }
  try { return await settle(current); } catch (error) { renameSync(taken, free); throw error; }
}

/** Remet les marques de l'index, vérifie la session là où elle est, puis donne à l'ensemble sa place définitive. */
async function settle(current: Stage): Promise<Settled> {
  const { project, cwd, sessions, outside, request } = current, state = request.git;
  if (state) for (const [paths, args] of [[state.added, ["add", "-N", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"]], [state.skipped, ["update-index", "--skip-worktree", "-z", "--stdin"]], [state.assumed, ["update-index", "--assume-unchanged", "-z", "--stdin"]]] as const)
    if (paths.length) await git(project, args, { input: paths.join("\0") + "\0", env: { GIT_LITERAL_PATHSPECS: "1" } });
  mkdirSync(cwd, { recursive: true });
  const base = await loadResume(sessions, cwd, request.session, undefined, true);
  // Une reprise ordinaire se contente d'une sauvegarde plus ancienne ou de la conversation seule. Ici, l'original existe encore.
  if (basename(base.versionDirectory) !== request.version || (base.snapshot !== null) !== request.python) throw new AgentRunError("The session arrived incomplete on the server. Try again.");
  destination({ name: "", to: request.folder }, "/");
  const ids = outside ? readdirSync(sessions) : [], placed: string[] = [];
  if (outside) {
    const known = ids.find(id => present(join(outside, id)));
    if (known) throw new AgentRunError(`Session ${known.slice(0, 8)} is already in ${outside} on the server.`);
  }
  try {
    for (const id of ids) { renameSync(join(sessions, id), join(outside!, id)); placed.push(id); }
    renameSync(project, request.folder);
  } catch (error) {
    for (const id of placed) renameSync(join(outside!, id), join(sessions, id));
    throw error;
  }
  // La session a pris sa place : un reste ne change rien à cette réponse.
  const folder = join(request.folder, request.inside);
  try { discard(current); return { folder }; } catch { return { folder, remains: true }; }
}

function discard({ directory, sessions, outside }: Stage<unknown>): void {
  if (outside) remove(sessions);
  remove(directory);
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Efface le déplacement, sauf si la dernière étape l'a déjà pris. Peut se répéter, et arriver avant ou après n'importe quelle étape. */
function abort(directory: string | undefined, request: AbortRequest): Aborted {
  const current = layout(checked(directory, request), request), { project } = current, { folder, inside, session: id } = request;
  let state: Aborted["state"] = "gone";
  try { renameSync(join(current.directory, MANIFEST), join(current.directory, ABORTING)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    let entries: string[] = [];
    try { entries = readdirSync(current.directory); } catch { /* Déjà effacé. */ }
    const owner = entries.find(name => name.startsWith(FINISHING));
    if (owner && alive(Number(owner.slice(FINISHING.length)))) return { state: "running" };
    if (!present(project) && present(join(folder, inside)) && present(join(sessionLogRoot(join(folder, inside)), id))) state = "moved";
  }
  try { discard(current); return { state }; }
  catch (error) { if (state === "gone") throw error; return { state, remains: true }; }
}

/** Lit la demande sans attendre la fin de l'entrée : l'autre bout la garde ouverte tant qu'il attend la réponse. */
async function held(input: Readable): Promise<{ text: string; signal: AbortSignal }> {
  const gone = new AbortController(), parts: Buffer[] = [];
  const text = await new Promise<string>((done, fail) => {
    input.on("data", (chunk: Buffer) => { parts.push(chunk); if (chunk.includes("\n")) done(Buffer.concat(parts).toString("utf8")); });
    for (const event of ["end", "error"]) input.once(event, () => { gone.abort(new AgentRunError("The connection was lost.")); fail(new AgentRunError("Invalid move.")); });
  });
  return { text, signal: gone.signal };
}

export async function receive([step, directory, ...extra]: readonly string[], input: Readable): Promise<object> {
  if (extra.length) throw new AgentRunError("Invalid move.");
  const json = async () => { const parts: Buffer[] = []; for await (const chunk of input) parts.push(chunk as Buffer); return JSON.parse(Buffer.concat(parts).toString("utf8")); };
  switch (step) {
    case "hello": return hello(await json() as HelloRequest);
    case "open": { const { text, signal } = await held(input); return open(directory, JSON.parse(text) as OpenRequest, signal); }
    case "code": await code(stage(directory), input); return {};
    case "files": await extract(stage(directory).project, input); return {};
    case "session": await session(stage(directory), input); return {};
    case "finish": return finish(stage(directory));
    case "abort": return abort(directory, await json() as AbortRequest);
    default: throw new AgentRunError("Unknown move step.");
  }
}
