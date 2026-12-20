import type { Stats } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { constants } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { SESSION_ID_PATTERN } from "../session-log.ts";
import { gondolinPaths } from "./gondolin-paths.ts";
import { normalizeVfsPath, ReadonlyProvider, RealFSProvider, SandboxVfsProvider, VM } from "@earendil-works/gondolin";
import type { VfsHookContext, VirtualProvider, VMOptions } from "@earendil-works/gondolin";
import type { Authorize, KernelAction } from "../ports/authorize.ts";
import type { KernelLaunch, KernelLauncher, KernelProcess } from "../ports/kernel.ts";

const guestRoot = "/tmp/workspace";
const guestSnapshot = "/tmp/snapshot";
const VM_READY_MS = 30_000;

type Options = { authorize: Authorize; image?: string; readonly?: boolean };

function contains(root: string, path: string) {
  return path === root || path.startsWith(root === "/" ? root : `${root}/`);
}

type FileAction = Extract<KernelAction, { type: "filesystem" }>;

/** Quatre catégories seulement. Tout ce qui n’est pas une lecture connue modifie : write. */
function portableOperation({ operation, flags }: FileAction) {
  switch (operation) {
    case "open":
      // Le RPC convertit les drapeaux Linux en modes Node avant le hook.
      // Seuls les modes explicitement en lecture seule valent une lecture.
      return flags === "r" || flags === "rs" || flags === "sr" || flags === 0 ? "read" : "write";
    case "read": case "readFile": case "readlink": return "read";
    case "stat": case "lstat": case "access": case "realpath": case "statfs": return "stat";
    case "readdir": return "list";
    // Écriture, troncature, suppression, renommage, liens, dossiers, droits et opérations futures.
    default: return "write";
  }
}

function missing(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Nom enregistré d’un lien symbolique, que realpath suivrait. Introuvable ou ambigu : erreur. */
async function linkName(parent: string, name: string, link: Stats): Promise<string> {
  const names = await readdir(parent);
  if (names.includes(name)) return name;
  // Le pliage de casse de JavaScript n’est pas celui d’APFS (ſ, ß…) : comparer les inodes.
  const matches: string[] = [];
  for (const candidate of names) {
    const stats = await lstat(join(parent, candidate)).catch(() => undefined);
    if (stats?.ino === link.ino && stats.dev === link.dev) matches.push(candidate);
  }
  if (matches.length !== 1) throw new Error("Could not determine the link name.");
  return matches[0]!;
}

/**
 * Chemin invité réécrit avec les noms enregistrés sur le disque. Sur macOS, « .ENV » ouvre
 * « .env » : un filtre qui compare des noms doit voir « .env ». Un lien final n’est suivi
 * qu’avec follow. Une création garde le nom demandé, dans le dossier tel qu’il est enregistré.
 */
async function storedPath(hostRoot: string, guestPath: string, follow: boolean): Promise<string> {
  const inside = posix.relative(guestRoot, guestPath);
  if (!inside) return guestPath;
  const host = join(hostRoot, ...inside.split("/"));
  let stored: string;
  const entry = await lstat(host).catch(error => { if (missing(error)) return undefined; throw error; });
  if (entry && (follow || !entry.isSymbolicLink())) stored = await realpath(host);
  else {
    let parent: string;
    try { parent = await realpath(dirname(host)); }
    catch (error) { if (missing(error)) return guestPath; throw error; }
    stored = join(parent, entry ? await linkName(parent, basename(host), entry) : basename(host));
  }
  const path = relative(hostRoot, stored);
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error("Path outside the project.");
  return path ? posix.join(guestRoot, ...path.split(sep)) : guestRoot;
}

function vmOptions({ authorize, image, readonly }: Options,
  { agentId, kind, cwd, snapshot, isolatedRoot }: KernelLaunch, filter?: Authorize): VMOptions {
  async function permits(rule: Authorize, action: KernelAction) {
    try { return await rule({ agentId, kind, cwd }, action) === true; }
    catch { return false; }
  }

  // Racine résolue une fois, pour retrouver les chemins invités dans ceux que donne realpath.
  let hostRoot: Promise<string> | undefined;
  async function filterAction(action: FileAction): Promise<FileAction> {
    hostRoot ??= realpath(isolatedRoot ?? cwd);
    const root = await hostRoot;
    const stored: FileAction = { ...action, operation: portableOperation(action) };
    for (const key of ["path", "oldPath", "newPath"] as const) {
      // link(2) sur macOS suit la source d’un lien physique, l’invité Linux non : juger la cible.
      // Sur un hôte Linux, le contrôle est seulement plus strict que nécessaire.
      if (action[key]) stored[key] = await storedPath(root, action[key], action.operation === "link" && key === "oldPath");
    }
    return stored;
  }

  async function allowed(action: KernelAction) {
    if (!await permits(authorize, action)) return false;
    if (filter === undefined) return true;
    if (action.type === "http") return permits(filter, action);
    let stored: FileAction;
    // Un nom introuvable de façon fiable ne doit pas retomber sur celui de l’invité.
    try { stored = await filterAction(action); }
    catch { return false; }
    // rename et link : les deux noms doivent passer le même contrôle sur path.
    let granted = true;
    for (const path of [stored.path, stored.oldPath, stored.newPath]) {
      if (path && !await permits(filter, { ...stored, path })) granted = false;
    }
    return granted;
  }

  // En 0.14 le routeur et les handles remontent les chemins absolus invités,
  // y compris si l'invité passe par le point FUSE /data plutôt que par le bind.
  async function before(context: VfsHookContext) {
    // En 0.14 le routeur retire le handle avant close : refuser release ferait fuir le descripteur hôte.
    if (context.op === "release") return;
    const action: FileAction = { type: "filesystem", operation: context.op };
    for (const key of ["path", "oldPath", "newPath"] as const) {
      const path = context[key] && normalizeVfsPath(context[key]);
      if (path && contains(guestRoot, path)) action[key] = path;
    }
    if (!action.path && !action.oldPath && !action.newPath) return;
    if (context.flags !== undefined) action.flags = context.flags;
    if (!await allowed(action)) throw Object.assign(new Error("Project access denied."), { code: "EACCES", errno: constants.errno.EACCES });
  }

  // Ces opérations sont déléguées directement par SandboxVfsProvider 0.14,
  // sans appeler hooks.before. Le fournisseur reçoit, lui, des chemins locaux au montage.
  class Workspace extends SandboxVfsProvider {
    override async access(path: string, mode?: number) {
      await before({ op: "access", path: guestRoot + path });
      return super.access(path, mode);
    }
    override async readlink(path: string, options?: object) {
      await before({ op: "readlink", path: guestRoot + path });
      return super.readlink(path, options);
    }
    override async symlink(target: string, path: string, type?: string) {
      await before({ op: "symlink", path: guestRoot + path });
      return super.symlink(target, path, type);
    }
    override async realpath(path: string, options?: object) {
      await before({ op: "realpath", path: guestRoot + path });
      return super.realpath(path, options);
    }
  }

  const workspace = new RealFSProvider(isolatedRoot ?? cwd);
  const mounts: Record<string, VirtualProvider> = {
    [guestRoot]: new Workspace(readonly ? new ReadonlyProvider(workspace) : workspace),
  };
  function mountReadonly(guest: string, host: string, guarded = false) {
    const source = new RealFSProvider(host);
    // L'accès complet au projet vaut aussi pour le runtime d'Octave quand le projet le contient (le dépôt
    // d'Octave lui-même) : seul `authorize=` restreint. La copie du parent, que relisent les forks suivants
    // avec dill, ne doit en revanche jamais être modifiable par l'enfant, y compris via un alias.
    if (guarded && !readonly && (contains(workspace.rootPath, source.rootPath) || contains(source.rootPath, workspace.rootPath))) {
      throw new Error("Gondolin: the writable project overlaps the parent’s copy.");
    }
    mounts[guest] = new ReadonlyProvider(source);
  }
  const paths = gondolinPaths(process.arch);
  mountReadonly("/tmp/py", paths.guest);
  mountReadonly("/tmp/deps/dill", paths.dill);
  mountReadonly("/tmp/harness", paths.harness);
  if (snapshot !== undefined) mountReadonly(guestSnapshot, snapshot, true);
  return {
    sandbox: { imagePath: image, ...(process.platform === "darwin" && process.arch === "arm64" ? { vmm: "krun" } : {}) },
    rootfs: { mode: "readonly" },
    vfs: { mounts, hooks: { before } },
    dns: { mode: "synthetic" }, allowWebSockets: false,
    // Conserver la protection IP par défaut du SDK, sans exception SSH/TCP.
    httpHooks: { async isRequestAllowed(request) {
      const { origin, pathname } = new URL(request.url);
      return allowed({ type: "http", method: request.method, origin, pathname });
    } },
  };
}

function run(vm: VM, { signal, snapshot, cwd, isolatedRoot, sessionId }: KernelLaunch): KernelProcess {
  const guestCwd = isolatedRoot ? posix.join(guestRoot, relative(isolatedRoot, cwd)) : guestRoot;
  const stdin = new PassThrough();
  const controller = new AbortController();
  const exec = vm.exec(["/tmp/py/bin/python3", "-B", "-P", "-s", "-m", "rlm.repl"], {
    cwd: guestCwd, stdin, stdout: "pipe", stderr: "pipe", signal: controller.signal,
    env: { PYTHONPATH: "/tmp/harness:/tmp/deps", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8",
      PATH: "/tmp/py/bin:/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", HARNESS_NETWORK_MODE: "restricted",
      // Le DNS de la VM rend des adresses fictives ; l'hôte, lui, refuse les adresses internes.
      HARNESS_NETWORK_GUARD: "host",
      ...(sessionId && SESSION_ID_PATTERN.test(sessionId) ? { OCTAVE_SESSION_ID: sessionId } : {}) },
  });
  const stdout = exec.stdout!, stderr = exec.stderr!;
  let exitCode: number | null = null, signalCode: NodeJS.Signals | null = null;
  let stopped = false;
  function kill(reason: NodeJS.Signals) {
    if (stopped) return false;
    stopped = true;
    signalCode = reason;
    controller.abort();
    return true;
  }
  const abort = () => kill("SIGKILL");
  signal?.addEventListener("abort", abort, { once: true });
  const closed = exec.result.then(result => {
    stopped = true;
    if (signalCode) return;
    if (result.signal) signalCode = (Object.keys(constants.signals) as NodeJS.Signals[])
      .find(name => constants.signals[name] === result.signal) ?? null;
    if (!signalCode) exitCode = result.exitCode;
  }, error => {
    // Abort fait rejeter result, mais ne tue pas le processus dans la VM.
    if (!controller.signal.aborted) throw error;
  }).finally(async () => {
    stopped = true;
    signal?.removeEventListener("abort", abort);
    stdin.destroy();
    await vm.close();
  }).then(async () => {
    if (controller.signal.aborted) return;
    // Le SDK pousse EOF avant result. Laisser passer les dernières données
    // et l'événement end avant de détruire les flux (notamment readline).
    await Promise.all([stdout, stderr].map(stream => {
      if (stream.readableFlowing === null && !stream.listenerCount("readable")) stream.resume();
      return finished(stream, { cleanup: true });
    }));
  }).finally(() => {
    stdout.destroy();
    stderr.destroy();
  });
  return {
    stdin, stdout, stderr, guestRoot, guestCwd, guestSnapshot: snapshot === undefined ? undefined : guestSnapshot,
    // Démarrage de la VM compris : environ 2 s au repos, bien plus sur une machine chargée.
    readyTimeoutMs: VM_READY_MS,
    get exitCode() { return exitCode; }, get signalCode() { return signalCode; }, kill, closed,
  };
}

export function gondolinKernel(options: Options): Required<KernelLauncher> {
  async function start(launch: KernelLaunch, filter?: Authorize) {
    launch.signal?.throwIfAborted();
    const vm = await VM.create(vmOptions(options, launch, filter));
    try {
      launch.signal?.throwIfAborted();
      return run(vm, launch);
    } catch (error) {
      await vm.close();
      throw error;
    }
  }
  return { sandbox: "gondolin", start, startAuthorized: start };
}
