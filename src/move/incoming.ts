// Staging privé du client SSH. Les journaux restent séparés du projet, y compris quand Git vient du serveur.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ExecutionStore } from "../execution-store.ts";
import { privateEntry } from "../private-entry.ts";
import { SESSION_ID_PATTERN, sessionLogRoot } from "../session-log.ts";
import type { ExportRequest, Survey } from "./export.ts";
import { attachSessions } from "./attachment.ts";
import { git } from "./git.ts";
import { readMoved } from "./mark.ts";
import type { Origin } from "./origin.ts";
import { copyPrivate, Intake, safePath } from "./parcels.ts";
import { indexFlags, restoreCode } from "./receive.ts";
import type { OpenRequest } from "./receive.ts";
import { RollbackFailed } from "./reconcile.ts";
import type { PreparedSessions } from "./reconcile.ts";
import { readSaved } from "./saved.ts";
import type { Remote } from "./ssh.ts";
import { checkDirectory } from "./staging.ts";

const present = (file: string) => lstatSync(file, { throwIfNoEntry: false }) !== undefined;

/** Un nouveau dossier doit être choisi localement, jamais fourni par le serveur. Son parent existe déjà. */
export function newFolder(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value || present(value))
    throw new Error("Choose an absolute path to a new local folder that does not exist yet.");
  return join(realpathSync(dirname(value)), basename(value));
}

/** Aucun clone, aucune configuration d'accès du serveur et aucune adresse de forge imposée par le serveur. */
async function restore(directory: string, project: string, request: OpenRequest) {
  const state = request.git, bundle = join(directory, "bundle");
  if (!state || !["sha1", "sha256"].includes(state.format) || state.head && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(state.head))
    throw new Error("Invalid Git metadata.");
  if (state.branch) await git(project, ["check-ref-format", `refs/heads/${state.branch}`]);
  await git(project, ["init", "-q", "--template=", `--object-format=${state.format}`]);
  const refs = await git(project, ["bundle", "list-heads", bundle]);
  const index = /^([a-f0-9]{40}|[a-f0-9]{64}) refs\/octave\/index$/m.exec(refs)?.[1];
  if (!index) throw new Error("The Git index is missing from the move.");
  state.index = index;
  state.clonable = false;
  delete state.url; delete state.upstream; delete state.user;
  await restoreCode(project, request, bundle);
}

export async function download(source: Remote, operation: ExportRequest, survey: Survey, directory: string, progress: (bytes: number) => void) {
  const { request, lineage } = survey, project = join(directory, "project"), sessions = join(directory, "sessions");
  if (!SESSION_ID_PATTERN.test(request.session) || !lineage.every(id => SESSION_ID_PATTERN.test(id)) || request.session !== lineage[0])
    throw new Error("Invalid session lineage.");
  mkdirSync(project, { mode: 0o700 });
  mkdirSync(sessions, { mode: 0o700 });
  const files: string[] = [];
  let restored = false, bytes = 0;
  const intake = new Intake(directory, async () => { await restore(directory, project, request); restored = true; });
  try {
    await source.run("export", operation, { part: async parcel => {
      if ("section" in parcel && parcel.section === "project") {
        if (request.git && !restored) throw new Error("Missing Git bundle.");
        files.push(parcel.path + (parcel.kind === "directory" ? "/" : ""));
      }
      await intake.accept(parcel);
      if ("data" in parcel) progress(bytes += Buffer.byteLength(parcel.data, "base64"));
    } });
    intake.finish();
  } finally { intake.close(); }
  if (Boolean(request.git) !== restored) throw new Error("Missing Git bundle.");
  if (request.git) {
    for (const path of [...request.git.added, ...request.git.skipped, ...request.git.assumed]) safePath(project, path);
    await indexFlags(project, request.git);
  }
  const cwd = sessionFolder(project, request.inside);
  const saved = await readSaved(sessions, cwd, request.session, true);
  if (saved.lineage.join() !== lineage.join() || readdirSync(sessions).length !== lineage.length || basename(saved.base.versionDirectory) !== request.version
    || (saved.base.snapshot !== null) !== request.python) throw new Error("The session arrived incomplete. Try again.");
  return { project, files, saved };
}

export type Download = Awaited<ReturnType<typeof download>>;

function ensureDirectory(path: string, created: string[]) {
  checkDirectory(path);
  const first = mkdirSync(path, { recursive: true, mode: 0o700 });
  if (first) for (let folder = path; folder !== dirname(folder); folder = dirname(folder)) {
    created.push(folder);
    if (folder === first) break;
  }
}

function sessionFolder(root: string, inside: string, created: string[] = []) {
  if (realpathSync(root) !== root) throw new Error("The destination changed during the move.");
  const cwd = inside ? safePath(root, inside) : root;
  if (!present(cwd)) ensureDirectory(cwd, created);
  if (!lstatSync(cwd).isDirectory() || realpathSync(cwd) !== cwd) throw new Error("Unsafe session folder.");
  return cwd;
}

function identity(path: string) {
  const info = lstatSync(path, { bigint: true });
  return `${info.dev}:${info.ino}`;
}

/** Copie privée sur le volume des journaux. La lignée remplacée et celle qui arrive restent verrouillées
 * pendant l’installation des fichiers et jusqu’au dernier renommage (celui du projet s’il est nouveau). */
export async function prepareSessions(download: Download, root: string, inside: string, environment: NodeJS.ProcessEnv,
  origin?: Origin, destination = root): Promise<PreparedSessions> {
  const { saved } = download, created: string[] = [];
  const final = sessionLogRoot(join(destination, inside), environment);
  const internal = final.startsWith(destination + sep);
  if (final.split(sep).some(name => /^\.git$/i.test(name)) || final === destination || internal && !relative(destination, final).split(sep).includes(".harness-state"))
    throw new Error("Keep session logs outside the project or in its private .harness-state folder.");
  const sessions = internal ? join(root, relative(destination, final)) : final;
  const prior = origin?.sessions === sessions ? origin.lineage : [];
  let store: ExecutionStore | undefined, stage: string | undefined, committed = false, uncertain = false;
  let release: (() => void) | undefined;
  async function close() {
    if (uncertain) return; // Ne jamais supprimer les sauvegardes ni toucher à une lignée indéterminée.
    try {
      if (committed) release!();
      else await store?.close();
    } catch { throw new RollbackFailed(`Could not confirm the session lock release in ${final}.`); }
    if (stage && !(committed && prior.length)) {
      const path = committed ? join(final, basename(stage)) : stage;
      try { rmSync(path, { recursive: true, force: true }); } catch { /* Reste privé, pas une session publiée. */ }
    }
    if (!committed) for (const folder of created.sort((a, b) => b.length - a.length)) try { rmdirSync(folder); } catch { /* Jamais de suppression récursive ici. */ }
  }
  try {
    const cwd = sessionFolder(root, inside, created);
    ensureDirectory(sessions, created);
    privateEntry(sessions, true);
    const rootId = identity(root), logId = identity(sessions), originals = new Map<string, string>();
    for (const id of saved.lineage) {
      const path = join(sessions, id);
      if (prior.includes(id)) { privateEntry(path, true); originals.set(id, identity(path)); }
      else if (present(path)) throw new Error(`Session ${id.slice(0, 8)} already exists here. Nothing will be overwritten.`);
    }
    if (origin && prior.length) {
      const previous = join(sessions, prior[0]!);
      store = await ExecutionStore.open(previous);
      // Une autre réception a pu finir entre la revue et la prise du verrou.
      const mark = readMoved(previous);
      if (!mark || mark.at !== origin.at || mark.folder !== origin.folder || mark.host !== origin.host)
        throw new Error("The original session changed during the move.");
    }
    const pending = stage = mkdtempSync(join(sessions, ".octave-return-")), backup = join(pending, "backup");
    mkdirSync(backup, { mode: 0o700 });
    for (const id of saved.lineage) {
      const copy = join(pending, id);
      copyPrivate(join(saved.root, id), copy);
      // Les générations Python des ancêtres ne sont pas envoyées de nouveau. Ne pas les perdre localement.
      const old = join(sessions, id, "resume");
      if (prior.includes(id) && !existsSync(join(copy, "resume")) && privateEntry(old, true, true))
        copyPrivate(old, join(copy, "resume"));
    }
    await readSaved(pending, cwd, saved.id, true);
    attachSessions(pending, saved.lineage, saved.id, join(destination, inside));
    const incoming = await ExecutionStore.open(join(pending, saved.id));
    // Le fichier de propriété voyage avec la lignée : après renommage, close() ne le trouverait plus.
    const owner = join(incoming.lineageId, "requests", "owner.json"), token = identity(join(pending, owner));
    release = () => {
      const path = join(final, owner);
      if (realpathSync(final) !== final || identity(final) !== logId || identity(path) !== token) throw new Error("Resume lock lost.");
      unlinkSync(path);
    };
    function publish() {
      if (realpathSync(cwd) !== cwd || identity(root) !== rootId || realpathSync(sessions) !== sessions || identity(sessions) !== logId)
        throw new Error("The destination changed during the move.");
      store?.guard(); incoming.guard();
      const undo: (() => void)[] = [];
      function move(from: string, to: string) {
        const id = identity(from);
        if (present(to)) throw new Error("Another session arrived here during the move.");
        renameSync(from, to);
        undo.push(() => {
          if (identity(to) !== id || present(from)) throw new Error("Session folder changed.");
          renameSync(to, from);
        });
      }
      try {
        for (const id of [...saved.lineage].reverse()) {
          const target = join(sessions, id);
          if (prior.includes(id)) {
            if (identity(target) !== originals.get(id)) throw new Error("The original session changed during the move.");
            move(target, join(backup, id));
          }
          move(join(pending, id), target);
        }
        if (destination !== root) {
          if (newFolder(destination) !== destination) throw new Error("The destination changed during the move.");
          renameSync(root, destination);
        }
        committed = true;
      } catch (error) {
        for (const restore of undo.reverse()) try { restore(); } catch { uncertain = true; }
        if (uncertain) throw new RollbackFailed(`Could not roll back the session logs. Check ${sessions} and ${pending}.`);
        throw error;
      }
    }
    return { publish, close };
  } catch (error) { await close(); throw error; }
}
