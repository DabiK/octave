import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join, posix, relative } from "node:path";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { normalizeVfsPath, ReadonlyProvider, RealFSProvider, SandboxVfsProvider, VM } from "@earendil-works/gondolin";
import type { VfsHookContext, VirtualProvider, VMOptions } from "@earendil-works/gondolin";
import type { Authorize, KernelAction } from "../ports/authorize.ts";
import type { KernelLaunch, KernelLauncher, KernelProcess } from "../ports/kernel.ts";

const root = fileURLToPath(new URL(
  existsSync(new URL("../../package.json", import.meta.url)) ? "../../" : "../../../", import.meta.url,
));
const guestRoot = "/tmp/workspace";
const guestSnapshot = "/tmp/snapshot";

type Options = { authorize: Authorize; image?: string; readonly?: boolean };

function contains(root: string, path: string) {
  return path === root || path.startsWith(root === "/" ? root : `${root}/`);
}

type FileAction = Extract<KernelAction, { type: "filesystem" }>;

function portableOperation({ operation, flags }: FileAction) {
  switch (operation) {
    case "open":
      // Le RPC convertit les drapeaux Linux en modes Node avant le hook.
      // Seuls les modes explicitement en lecture seule valent une lecture.
      return flags === "r" || flags === "rs" || flags === "sr" || flags === 0 ? "read" : "write";
    case "readFile": case "readlink": return "read";
    case "writeFile": return "write";
    case "lstat": case "access": case "realpath": case "statfs": return "stat";
    case "readdir": return "list";
    default: return operation;
  }
}

function vmOptions({ authorize, image, readonly }: Options,
  { agentId, kind, cwd, snapshot, isolatedRoot }: KernelLaunch, filter?: Authorize): VMOptions {
  async function permits(rule: Authorize, action: KernelAction) {
    try { return await rule({ agentId, kind, cwd }, action) === true; }
    catch { return false; }
  }

  async function allowed(action: KernelAction) {
    if (!await permits(authorize, action)) return false;
    if (filter === undefined) return true;
    if (action.type === "http") return permits(filter, action);
    const operation = portableOperation(action);
    // rename et link : les deux noms doivent passer le même contrôle sur path.
    let granted = true;
    for (const path of [action.path, action.oldPath, action.newPath]) {
      if (path && !await permits(filter, { ...action, operation, path })) granted = false;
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
    if (!await allowed(action)) throw Object.assign(new Error("Accès au projet refusé."), { code: "EACCES", errno: constants.errno.EACCES });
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
  function mountReadonly(guest: string, host: string) {
    const source = new RealFSProvider(host);
    // Des binds invités distincts ne suffisent pas si un même fichier hôte
    // est accessible en écriture via un autre montage (y compris un alias).
    if (!readonly && (contains(workspace.rootPath, source.rootPath) || contains(source.rootPath, workspace.rootPath))) {
      throw new Error("Gondolin : le projet en écriture recouvre un montage en lecture seule.");
    }
    mounts[guest] = new ReadonlyProvider(source);
  }
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  mountReadonly("/tmp/py", join(root, `.venv/guest/cpython-3.14.2-linux-${arch}-musl`));
  mountReadonly("/tmp/deps/dill", join(root, ".venv/lib/python3.14/site-packages/dill"));
  mountReadonly("/tmp/harness", join(root, "python"));
  if (snapshot !== undefined) mountReadonly(guestSnapshot, snapshot);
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

function run(vm: VM, { signal, snapshot, cwd, isolatedRoot }: KernelLaunch): KernelProcess {
  const guestCwd = isolatedRoot ? posix.join(guestRoot, relative(isolatedRoot, cwd)) : guestRoot;
  const stdin = new PassThrough();
  const controller = new AbortController();
  const exec = vm.exec(["/tmp/py/bin/python3", "-B", "-P", "-s", "-m", "rlm.repl"], {
    cwd: guestCwd, stdin, stdout: "pipe", stderr: "pipe", signal: controller.signal,
    env: { PYTHONPATH: "/tmp/harness:/tmp/deps", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8",
      PATH: "/tmp/py/bin:/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", HARNESS_NETWORK_MODE: "restricted" },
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
  return { start, startAuthorized: start };
}
