import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { projectPython } from "./infra/platform.ts";

// Les lecteurs de fichiers privés sont synchrones. Un seul interpréteur isolé par moteur,
// pas de PowerShell par fichier ni de cache d'autorisations devenu faux après un changement d'ACL.
type Query = ["stop"] | ["check", string, boolean, boolean] | ["started", number] | ["move", string, string, boolean];
const waiting = -3n, unavailable = -4n;
let worker: Worker | undefined;

function serve() {
  const root = resolve(import.meta.dirname, "..");
  const child = spawn(projectPython(root), ["-I", "-S", "-B", join(root, "python", "windows_private.py")], {
    cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, LOCALAPPDATA: process.env.LOCALAPPDATA },
  });
  let pending: BigInt64Array | undefined, failed = false;
  function reply(value: bigint) {
    if (!pending) return;
    const result = pending;
    pending = undefined;
    Atomics.store(result, 0, value);
    Atomics.notify(result, 0);
  }
  function fail() { failed = true; reply(unavailable); }
  let stopping = false;
  child.on("error", fail).on("close", () => {
    if (stopping) { reply(1n); parentPort!.close(); }
    else fail();
  });
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  createInterface({ input: child.stdout }).on("line", line => {
    if (/^-?\d{1,18}$/.test(line)) reply(BigInt(line)); else fail();
  });
  parentPort!.on("message", ({ query, result }: { query: Query; result: BigInt64Array }) => {
    pending = result; // A single caller, blocked until we acknowledge this request.
    if (failed) reply(unavailable);
    else if (query[0] === "stop") { stopping = true; child.stdin.end(); }
    else child.stdin.write(JSON.stringify(query) + "\n");
  });
}
if (parentPort && workerData === "octave-private-store") serve();

function call(query: Query): bigint {
  if (!worker) {
    worker = new Worker(new URL(import.meta.url), { workerData: "octave-private-store", execArgv: [] });
    worker.on("error", () => { /* The timeout below also covers a failure to start the worker. */ });
    worker.unref();
  }
  const result = new BigInt64Array(new SharedArrayBuffer(8));
  Atomics.store(result, 0, waiting);
  worker.postMessage({ query, result });
  Atomics.wait(result, 0, waiting, 10_000);
  const value = Atomics.load(result, 0);
  if (value === waiting || value === unavailable) {
    void worker.terminate();
    worker = undefined;
    throw new Error("Windows private storage helper unavailable. Check the Octave Python installation.");
  }
  return value;
}

/** La mise à jour peut devoir recréer le venv. Attendre que Windows ait libéré python.exe. */
export function closePrivateHelper() {
  if (!worker) return;
  call(["stop"]);
  worker = undefined;
}

export function windowsPrivate(path: string, directory: boolean, create = false) {
  return call(["check", resolve(path), directory, create]);
}

export function windowsStart(pid: number): string | null {
  try {
    const started = call(["started", pid]);
    if (started > 0n) return `win32:${started}`;
  } catch { /* A failed query proves neither identity nor death. */ }
  return null;
}

/** Sur le même volume, publication en une fois avec MOVEFILE_WRITE_THROUGH. */
export function windowsMove(source: string, destination: string, replace: boolean) {
  const result = call(["move", resolve(source), resolve(destination), replace]);
  if (result === -2n) throw Object.assign(new Error("Private file already exists."), { code: "EEXIST" });
  if (result !== 1n) throw new Error("Could not publish a private file on Windows.");
}
