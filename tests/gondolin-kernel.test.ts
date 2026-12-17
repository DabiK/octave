import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { VM, type ExecOptions, type VMOptions, type VirtualProvider } from "@earendil-works/gondolin";
import { gondolinKernel } from "../src/infra/gondolin-kernel.ts";
import type { Authorize } from "../src/ports/authorize.ts";

function temporary(t: TestContext) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "octave-gondolin-")));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fake(t: TestContext) {
  const launch = { agentId: "enfant", kind: "spawn" as const, cwd: temporary(t) };
  const result = deferred<{ exitCode: number; signal?: number }>();
  const stdout = new PassThrough(), stderr = new PassThrough();
  const close = t.mock.fn(async () => {});
  const exec = t.mock.fn((_command: string[], options: ExecOptions) => {
    options.signal?.addEventListener("abort", () => result.reject(new Error("exec aborted")));
    return { stdout, stderr, result: result.promise };
  });
  const create = t.mock.method(VM, "create", async (_options: VMOptions) => ({ exec, close }));
  function finish(exitCode = 0, signal?: number) {
    stdout.end();
    stderr.end();
    result.resolve({ exitCode, signal });
  }
  return { launch, exec, close, create, finish, stdout, stderr, result,
    options: () => create.mock.calls[0]!.arguments[0]! };
}

const allow = () => true;

test("Gondolin monte uniquement l’espace de travail en écriture et exécute le REPL sans environnement hôte", async t => {
  const vm = fake(t);
  const snapshot = temporary(t);
  const child = await gondolinKernel({ authorize: allow, image: "image-locale" }).start({ ...vm.launch, kind: "fork", snapshot });
  const options = vm.options();
  assert.equal(options.sandbox?.imagePath, "image-locale");
  if (process.platform === "darwin" && process.arch === "arm64") assert.equal(options.sandbox?.vmm, "krun");
  assert.equal(options.rootfs?.mode, "readonly");
  assert.deepEqual(options.dns, { mode: "synthetic" });
  assert.equal(options.allowWebSockets, false);
  assert.equal(options.tcp, undefined);
  assert.equal(options.ssh, undefined);
  assert.equal(options.env, undefined);
  const mounts = options.vfs!.mounts!;
  assert.deepEqual(Object.keys(mounts).sort(), ["/tmp/deps/dill", "/tmp/harness", "/tmp/py", "/tmp/snapshot", "/tmp/workspace"]);
  for (const [path, mount] of Object.entries(mounts)) {
    if (path !== "/tmp/workspace") await assert.rejects(mount.open("/x", "w"));
  }
  assert.equal(child.guestCwd, "/tmp/workspace");
  assert.equal(child.guestSnapshot, "/tmp/snapshot");
  const [command, run] = vm.exec.mock.calls[0]!.arguments;
  assert.deepEqual(command, ["/tmp/py/bin/python3", "-B", "-P", "-s", "-m", "rlm.repl"]);
  assert.equal(run.cwd, child.guestCwd);
  assert.deepEqual(run.env, { PYTHONPATH: "/tmp/harness:/tmp/deps", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8",
    PATH: "/tmp/py/bin:/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", HARNESS_NETWORK_MODE: "restricted" });
  assert.equal(run.stdout, "pipe");
  assert.equal(run.stderr, "pipe");
  assert.equal(run.stdin, child.stdin);
  let input = "", output = "", error = "";
  const ended: string[] = [];
  child.stdout.on("end", () => ended.push("stdout"));
  child.stderr.on("end", () => ended.push("stderr"));
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { error += chunk; });
  (run.stdin as PassThrough).on("data", chunk => { input += chunk; });
  child.stdin.end("requête\n");
  vm.stdout.write("résultat\n");
  vm.stderr.write("diagnostic");
  vm.finish(3);
  await child.closed;
  assert.deepEqual([input, output, error], ["requête\n", "résultat\n", "diagnostic"]);
  assert.deepEqual(ended.sort(), ["stderr", "stdout"]);
  assert.equal(child.exitCode, 3);
  assert.equal(child.signalCode, null);
  assert.equal(child.kill("SIGKILL"), false);
  assert.ok(child.stdin.closed && child.stdout.closed && child.stderr.closed);
  assert.equal(vm.close.mock.callCount(), 1);
});

test("Gondolin monte la copie Git entière et conserve le sous-dossier de départ", async t => {
  const vm = fake(t);
  mkdirSync(join(vm.launch.cwd, "src"));
  writeFileSync(join(vm.launch.cwd, "base"), "racine");
  const child = await gondolinKernel({ authorize: allow }).start({
    ...vm.launch, kind: "fork", isolatedRoot: vm.launch.cwd, cwd: join(vm.launch.cwd, "src"),
  });
  assert.equal(child.guestRoot, "/tmp/workspace");
  assert.equal(vm.exec.mock.calls[0]!.arguments[1].cwd, "/tmp/workspace/src");
  const file = await vm.options().vfs!.mounts![child.guestRoot!]!.open("/base", "r");
  await file.close();
  vm.finish();
  await child.closed;
});

test("Gondolin sollicite la règle seulement pour le workspace, y compris les handles et les deux chemins de renommage", async t => {
  const vm = fake(t);
  const calls: Parameters<Authorize>[] = [];
  const authorize: Authorize = async (...args) => {
    calls.push(args);
    const action = args[1];
    return action.type === "http" || ["open", "read", "rename"].includes(action.operation);
  };
  const child = await gondolinKernel({ authorize }).start(vm.launch);
  const options = vm.options();
  const before = options.vfs!.hooks!.before!;
  for (const path of ["/tmp", "/tmp/harness/repl.py", "/tmp/py", "/tmp/workspace-bis", "/etc/gondolin/listeners"]) {
    await before({ op: "open", path });
  }
  assert.equal(calls.length, 0);
  writeFileSync(join(vm.launch.cwd, "texte"), "privé");
  // Même routeur et mêmes hooks que VM.create en 0.14.0, sans démarrer le VMM.
  const sdk = new URL("./vm/core.js", import.meta.resolve("@earendil-works/gondolin"));
  const { __test } = await import(sdk.href);
  const { provider }: { provider: VirtualProvider } = __test.resolveVmVfs(options.vfs);
  const file = await provider.open("/tmp/workspace/texte", "r");
  await file.read(Buffer.alloc(10), 0, 10, 0);
  await file.close();
  assert.equal(calls.length, 2, "release ne peut pas être refusé par la règle");
  await assert.rejects(file.read(Buffer.alloc(1), 0, 1, 0), { code: "EBADF" });
  assert.deepEqual(calls[0], [vm.launch, { type: "filesystem", operation: "open", path: "/tmp/workspace/texte", flags: "r" }]);
  assert.deepEqual(calls[1]![1], { type: "filesystem", operation: "read", path: "/tmp/workspace/texte" });
  await before({ op: "rename", oldPath: "/tmp/harness/a", newPath: "/tmp/workspace/b", data: Buffer.from("privé") });
  assert.deepEqual(calls.at(-1)![1], { type: "filesystem", operation: "rename", newPath: "/tmp/workspace/b" });
  const permitted = await options.httpHooks!.isRequestAllowed!(new Request("https://example.org/a?q=secret", {
    method: "POST", body: "privé", headers: { authorization: "privé" },
  }));
  assert.equal(permitted, true);
  assert.deepEqual(calls.at(-1), [vm.launch, { type: "http", method: "POST", origin: "https://example.org", pathname: "/a" }]);
  vm.finish();
  await child.closed;
});

test("Gondolin refuse les exceptions et toute autre réponse que true pour les fichiers comme pour HTTP", async t => {
  const vm = fake(t);
  let answer: unknown = false;
  const child = await gondolinKernel({ authorize: async () => {
    if (answer instanceof Error) throw answer;
    return answer as boolean;
  } }).start(vm.launch);
  const options = vm.options();
  const before = options.vfs!.hooks!.before!;
  for (answer of [false, undefined, "oui", 1, new Error("privé")]) {
    await assert.rejects(async () => before({ op: "unlink", path: "/tmp/py/../workspace/f" }), { code: "EACCES" });
    await assert.rejects(async () => before({ op: "rename", oldPath: "/tmp/workspace/x", newPath: "/tmp/harness/y" }), { code: "EACCES" });
    assert.equal(await options.httpHooks!.isRequestAllowed!(new Request("https://example.org")), false);
  }
  const workspace = options.vfs!.mounts![child.guestCwd!]!;
  await assert.rejects(workspace.symlink!("target", "/lien"), { code: "EACCES" });
  await assert.rejects(workspace.access!("/"), { code: "EACCES" });
  vm.finish();
  await child.closed;
});

test("Gondolin refuse les racines qui se recouvrent en écriture, même via un lien, et sait monter le workspace en lecture seule", async t => {
  const vm = fake(t);
  const alias = join(temporary(t), "alias");
  symlinkSync(vm.launch.cwd, alias, "dir");
  const invalid = { ...vm.launch, snapshot: alias };
  await assert.rejects(gondolinKernel({ authorize: allow }).start(invalid), /montage/);
  assert.equal(vm.create.mock.callCount(), 0);
  const child = await gondolinKernel({ authorize: allow, readonly: true }).start(vm.launch);
  assert.equal(child.guestSnapshot, undefined);
  await assert.rejects(vm.options().vfs!.mounts![child.guestCwd!]!.open("/x", "w"));
  vm.finish(137, 9);
  await child.closed;
  assert.equal(child.signalCode, "SIGKILL");
  assert.equal(child.exitCode, null);
});

test("Gondolin attend la libération de la VM après une annulation ou un arrêt explicite, une fois seulement", async t => {
  const vm = fake(t);
  const closing = deferred<void>();
  vm.close.mock.mockImplementation(() => closing.promise);
  const controller = new AbortController();
  const child = await gondolinKernel({ authorize: allow }).start({ ...vm.launch, signal: controller.signal });
  controller.abort();
  assert.equal(child.kill("SIGTERM"), false);
  assert.equal(child.signalCode, "SIGKILL");
  assert.equal(vm.exec.mock.calls[0]!.arguments[1].signal?.aborted, true);
  let closed = false;
  void child.closed.then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(vm.close.mock.callCount(), 1);
  assert.equal(closed, false);
  closing.resolve();
  await child.closed;
  assert.ok(child.stdin.closed && child.stdout.closed && child.stderr.closed);
});

test("Gondolin ne lance pas un kernel déjà annulé et referme la VM si l’annulation intervient pendant sa création", async t => {
  const vm = fake(t);
  const controller = new AbortController();
  const launcher = gondolinKernel({ authorize: allow });
  await assert.rejects(launcher.start({ ...vm.launch, signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(vm.create.mock.callCount(), 0);
  const start = launcher.start({ ...vm.launch, signal: controller.signal });
  controller.abort();
  await assert.rejects(start, { name: "AbortError" });
  assert.equal(vm.exec.mock.callCount(), 0);
  assert.equal(vm.close.mock.callCount(), 1);
});

test("Gondolin remonte le crash du VMM, sans laisser les flux ou la VM ouverts", async t => {
  const vm = fake(t);
  const child = await gondolinKernel({ authorize: allow }).start(vm.launch);
  vm.result.reject(new Error("VM déconnectée"));
  await assert.rejects(child.closed, /VM déconnectée/);
  assert.ok(child.stdin.closed && child.stdout.closed && child.stderr.closed);
  assert.equal(vm.close.mock.callCount(), 1);
  assert.equal(child.kill("SIGKILL"), false);
});

test("Gondolin n’utilise aucun repli sur échec de création, de commande ou de fermeture", async t => {
  const vm = fake(t);
  const launcher = gondolinKernel({ authorize: allow });
  vm.create.mock.mockImplementationOnce(async () => { throw new Error("VM indisponible"); });
  await assert.rejects(launcher.start(vm.launch), /VM indisponible/);
  vm.exec.mock.mockImplementationOnce(() => { throw new Error("commande impossible"); });
  await assert.rejects(launcher.start(vm.launch), /commande impossible/);
  assert.equal(vm.close.mock.callCount(), 1);
  vm.close.mock.mockImplementationOnce(async () => { throw new Error("échec du nettoyage"); });
  const child = await launcher.start(vm.launch);
  assert.equal(child.kill("SIGTERM"), true);
  await assert.rejects(child.closed, /échec du nettoyage/);
  assert.equal(vm.create.mock.callCount(), 3);
  assert.equal(vm.close.mock.callCount(), 2);
});

test("Une sortie en pause ne retient pas la VM et ses derniers octets restent lisibles", async t => {
  const vm = fake(t);
  const child = await gondolinKernel({ authorize: allow }).start(vm.launch);
  child.stdout.pause();
  vm.stdout.write("fin");
  vm.finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(vm.close.mock.callCount(), 1);
  assert.equal(child.stdout.read().toString(), "fin");
  child.stdout.resume();
  await child.closed;
});
