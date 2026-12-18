import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, posix } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { VM, type ExecOptions, type VMOptions, type VirtualProvider } from "@earendil-works/gondolin";
import { childSandbox } from "../src/child-sandbox.ts";
import { gondolinKernel } from "../src/infra/gondolin-kernel.ts";
import { localKernelRoot } from "../src/infra/local-kernel.ts";
import type { Authorize, KernelAction } from "../src/ports/authorize.ts";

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

async function router(options: VMOptions) {
  // Même routeur et mêmes hooks que VM.create en 0.14.0, sans démarrer le VMM.
  const sdk = new URL("./vm/core.js", import.meta.resolve("@earendil-works/gondolin"));
  const { __test } = await import(sdk.href);
  const { provider }: { provider: VirtualProvider } = __test.resolveVmVfs(options.vfs);
  return provider;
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
    PATH: "/tmp/py/bin:/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", HARNESS_NETWORK_MODE: "restricted", HARNESS_NETWORK_GUARD: "host" });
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

test("Gondolin transmet OCTAVE_SESSION_ID pour une session valide", async t => {
  const vm = fake(t);
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const child = await gondolinKernel({ authorize: allow }).start({ ...vm.launch, sessionId });
  const env = vm.exec.mock.calls[0]!.arguments[1].env as Record<string, string>;
  assert.equal(env.OCTAVE_SESSION_ID, sessionId);
  vm.finish();
  await child.closed;
});

test("Gondolin omet OCTAVE_SESSION_ID pour un identifiant invalide", async t => {
  const vm = fake(t);
  const child = await gondolinKernel({ authorize: allow }).start({ ...vm.launch, sessionId: "pas-un-uuid" });
  const env = vm.exec.mock.calls[0]!.arguments[1].env as Record<string, string>;
  assert.equal(Object.hasOwn(env, "OCTAVE_SESSION_ID"), false);
  vm.finish();
  await child.closed;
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
  const provider = await router(options);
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

test("Gondolin traduit les lectures pour le filtre sans modifier les actions de l’hôte et bloque les écritures avant effet", async t => {
  const vm = fake(t);
  const host: KernelAction[] = [], filtered: KernelAction[] = [];
  const child = await gondolinKernel({ authorize: (_, action) => {
    host.push(action);
    return true;
  } }).startAuthorized(vm.launch, async (_, action) => {
    filtered.push(action);
    return action.type === "filesystem" && !posix.basename(action.path!).startsWith(".env")
      && ["read", "stat", "list"].includes(action.operation);
  });
  assert.equal(child.readyTimeoutMs, 30_000, "le délai de ready couvre le démarrage de la VM");
  const options = vm.options();
  const provider = await router(options);
  const root = "/tmp/workspace", path = `${root}/texte`;
  writeFileSync(join(vm.launch.cwd, "texte"), "abc");
  writeFileSync(join(vm.launch.cwd, ".env.local"), "privé");
  assert.ok((await provider.readdir(root)).includes("texte"));
  await provider.lstat(path);
  await provider.stat(path);
  await provider.access!(path);
  const file = await provider.open(path, "r");
  const { buffer } = await file.read(Buffer.alloc(3), 0, 3, 0);
  assert.equal(buffer.toString(), "abc");
  const denied = { code: "EACCES" };
  await assert.rejects(file.truncate(0), denied);
  await file.close();
  const operations = (actions: KernelAction[]) => actions.map(a => a.type === "filesystem" && a.operation);
  assert.deepEqual(operations(host), ["readdir", "lstat", "stat", "access", "open", "read", "truncate"]);
  assert.deepEqual(operations(filtered), ["list", "stat", "stat", "stat", "read", "read", "write"]);
  assert.deepEqual(filtered[4], { type: "filesystem", operation: "read", path, flags: "r" });
  await assert.rejects(provider.open(`${root}/.env.local`, "r"), denied);
  await assert.rejects(provider.lstat(`${root}/.env.local`), denied);
  for (const flags of ["w", "w+", "r+", "a", "a+", "wx", "ax"]) {
    await assert.rejects(provider.open(path, flags), denied);
    assert.deepEqual(host.at(-1), { type: "filesystem", operation: "open", path, flags });
    assert.deepEqual(filtered.at(-1), { type: "filesystem", operation: "write", path, flags });
  }
  await assert.rejects(provider.open(`${root}/nouveau`, "w"), denied);
  await assert.rejects(provider.unlink(path), denied);
  assert.equal(readFileSync(join(vm.launch.cwd, "texte"), "utf8"), "abc");
  assert.equal(existsSync(join(vm.launch.cwd, "nouveau")), false);
  assert.equal(await options.httpHooks!.isRequestAllowed!(new Request("https://example.org/a?q=privé")), false);
  assert.deepEqual(filtered.at(-1), { type: "http", method: "GET", origin: "https://example.org", pathname: "/a" });
  vm.finish();
  await child.closed;
});

test("Gondolin contrôle les deux noms d’un renommage ou d’un lien, avec un seul appel brut à l’hôte", async t => {
  const vm = fake(t);
  const host: KernelAction[] = [], filtered: KernelAction[] = [];
  const child = await gondolinKernel({ authorize: (_, action) => {
    host.push(action);
    return true;
  } }).startAuthorized(vm.launch, (_, action) => {
    filtered.push(action);
    return action.type === "filesystem" && !action.path!.endsWith("/.env");
  });
  const provider = await router(vm.options());
  const oldPath = "/tmp/workspace/texte", newPath = "/tmp/workspace/.env";
  writeFileSync(join(vm.launch.cwd, "texte"), "abc");
  for (const operation of ["rename", "link"] as const) {
    await assert.rejects(provider[operation]!(oldPath, newPath), { code: "EACCES" });
    const raw = { type: "filesystem", operation, oldPath, newPath };
    assert.deepEqual(host.splice(0), [raw], "l’hôte garde le nom brut de l’opération");
    const write = { ...raw, operation: "write" };
    assert.deepEqual(filtered.splice(0), [{ ...write, path: oldPath }, { ...write, path: newPath }]);
  }
  assert.equal(existsSync(join(vm.launch.cwd, ".env")), false);
  writeFileSync(join(vm.launch.cwd, ".env"), "privé");
  await assert.rejects(provider.rename(newPath, oldPath), { code: "EACCES" });
  assert.deepEqual(filtered.map(a => a.type === "filesystem" && a.path), [newPath, oldPath]);
  await provider.rename(oldPath, "/tmp/workspace/autre");
  assert.equal(readFileSync(join(vm.launch.cwd, "autre"), "utf8"), "abc");
  vm.finish();
  await child.closed;
});

test("Gondolin range toute modification sous write : refuser write arrête aussi suppression, renommage et création", async t => {
  const vm = fake(t);
  const seen = new Set<string>();
  const child = await gondolinKernel({ authorize: allow }).startAuthorized(vm.launch, (_, action) => {
    if (action.type !== "filesystem") return false;
    seen.add(action.operation);
    return action.operation !== "write";
  });
  const provider = await router(vm.options());
  const cwd = vm.launch.cwd, root = "/tmp/workspace", path = `${root}/texte`, denied = { code: "EACCES" };
  writeFileSync(join(cwd, "texte"), "abc");
  mkdirSync(join(cwd, "dossier"));
  await provider.readdir(root);
  await provider.lstat(path);
  await provider.stat(path);
  await provider.access!(path);
  const file = await provider.open(path, "r");
  await file.read(Buffer.alloc(3), 0, 3, 0);
  await assert.rejects(file.write(Buffer.from("x"), 0, 1, 0), denied);
  await assert.rejects(file.truncate(0), denied);
  await file.close();
  await assert.rejects(provider.open(path, "w"), denied);
  await assert.rejects(provider.writeFile!(path, "x"), denied);
  await assert.rejects(provider.unlink(path), denied);
  await assert.rejects(provider.rename(path, `${root}/autre`), denied);
  await assert.rejects(provider.link!(path, `${root}/double`), denied);
  await assert.rejects(provider.symlink!("texte", `${root}/lien`), denied);
  await assert.rejects(provider.chmod!(path, 0o777), denied);
  await assert.rejects(provider.mkdir(`${root}/neuf`), denied);
  await assert.rejects(provider.rmdir(`${root}/dossier`), denied);
  assert.equal(readFileSync(join(cwd, "texte"), "utf8"), "abc");
  assert.ok(existsSync(join(cwd, "dossier")));
  for (const name of ["autre", "double", "lien", "neuf"]) assert.equal(existsSync(join(cwd, name)), false, name);
  assert.deepEqual([...seen].sort(), ["list", "read", "stat", "write"], "le filtre ne voit que quatre catégories");
  vm.finish();
  await child.closed;
});

/** Filtre « tout sauf les noms .env* », qui note les chemins reçus de l’hôte et du filtre. */
async function nameFilter(t: TestContext) {
  const vm = fake(t);
  const host: (string | undefined)[] = [], filtered: (string | undefined)[] = [];
  const child = await gondolinKernel({ authorize: (_, action) => {
    host.push(action.type === "filesystem" ? action.path : undefined);
    return true;
  } }).startAuthorized(vm.launch, (_, action) => {
    if (action.type !== "filesystem") return false;
    filtered.push(action.path);
    return !posix.basename(action.path!).startsWith(".env");
  });
  return { vm, child, host, filtered, provider: await router(vm.options()) };
}

test("Gondolin donne au filtre les noms enregistrés sur le disque, même si l’invité change la casse", async t => {
  const probe = temporary(t);
  writeFileSync(join(probe, ".env.ſtaging"), "");
  // Pliage d’APFS : la casse, mais aussi ſ pour s, que toLowerCase ne connaît pas.
  if (!existsSync(join(probe, ".ENV.staging"))) return t.skip("volume sans pliage de casse APFS");
  const { vm, child, host, filtered, provider } = await nameFilter(t);
  const cwd = vm.launch.cwd, root = "/tmp/workspace", denied = { code: "EACCES" };
  writeFileSync(join(cwd, ".env"), "privé");
  writeFileSync(join(cwd, "texte"), "abc");
  mkdirSync(join(cwd, "Dossier"));
  mkdirSync(join(cwd, "liens"));
  symlinkSync("../texte", join(cwd, "liens", ".env"));
  symlinkSync("../texte", join(cwd, "liens", ".env.staging"));
  async function refused(operation: Promise<unknown>, seen: string) {
    await assert.rejects(operation, denied);
    assert.equal(filtered.at(-1), `${root}/${seen}`);
  }
  await refused(provider.open(`${root}/.ENV`, "r"), ".env");
  await refused(provider.lstat(`${root}/.Env`), ".env");
  await refused(provider.open(`${root}/.ENV`, "w"), ".env");
  await refused(provider.rename(`${root}/texte`, `${root}/.ENV`), ".env");
  // Un lien final n’est pas suivi : c’est son propre nom qui compte, pas celui de sa cible.
  await refused(provider.lstat(`${root}/liens/.ENV`), "liens/.env");
  await refused(provider.readlink!(`${root}/LIENS/.ENV`), "liens/.env");
  await refused(provider.lstat(`${root}/liens/.ENV.ſtaging`), "liens/.env.staging");
  await refused(provider.rename(`${root}/liens/.ENV.ſtaging`, `${root}/x`), "x");
  assert.equal(filtered.at(-2), `${root}/liens/.env.staging`);
  await (await provider.open(`${root}/TEXTE`, "r")).close();
  assert.equal(filtered.at(-1), `${root}/texte`);
  // Une création garde le nom demandé, dans le dossier tel qu’il est enregistré.
  await (await provider.open(`${root}/DOSSIER/neuf`, "w")).close();
  assert.equal(filtered.at(-1), `${root}/Dossier/neuf`);
  assert.ok(existsSync(join(cwd, "Dossier", "neuf")));
  assert.equal(readFileSync(join(cwd, ".env"), "utf8"), "privé");
  assert.deepEqual(host.slice(0, 2), [`${root}/.ENV`, `${root}/.Env`], "la règle de l’hôte garde le chemin demandé");
  vm.finish();
  await child.closed;
});

test("Gondolin refuse sans consulter le filtre quand le nom enregistré est introuvable", async t => {
  if (process.getuid?.() === 0) return t.skip("chmod 000 n’arrête pas root");
  const { vm, child, filtered, provider } = await nameFilter(t);
  const closed = join(vm.launch.cwd, "ferme");
  mkdirSync(closed);
  writeFileSync(join(closed, "x"), "");
  chmodSync(closed, 0o000);
  try {
    await assert.rejects(provider.lstat("/tmp/workspace/ferme/x"), { code: "EACCES" });
  } finally { chmodSync(closed, 0o755); }
  assert.deepEqual(filtered, [], "aucun repli sur le nom de l’invité");
  vm.finish();
  await child.closed;
});

test("Gondolin juge la source d’un lien physique sous le nom de sa cible, que l’hôte peut suivre", async t => {
  const { vm, child, filtered, provider } = await nameFilter(t);
  const cwd = vm.launch.cwd, root = "/tmp/workspace";
  writeFileSync(join(cwd, ".env"), "privé");
  writeFileSync(join(cwd, "texte"), "abc");
  symlinkSync(".env", join(cwd, "pub"));
  await assert.rejects(provider.link!(`${root}/pub`, `${root}/copie`), { code: "EACCES" });
  assert.deepEqual(filtered.splice(0), [`${root}/.env`, `${root}/copie`]);
  assert.equal(existsSync(join(cwd, "copie")), false);
  await provider.link!(`${root}/texte`, `${root}/double`);
  assert.deepEqual(filtered, [`${root}/texte`, `${root}/double`]);
  vm.finish();
  await child.closed;
});

test("Gondolin exige deux accords stricts pour les fichiers et HTTP, sans soumettre la fermeture au filtre", async t => {
  const vm = fake(t);
  let host = true, answer: unknown = true;
  const child = await gondolinKernel({ authorize: () => host }).startAuthorized(vm.launch, async () => {
    if (answer instanceof Error) throw answer;
    return answer as boolean;
  });
  const options = vm.options();
  const provider = await router(options);
  const request = () => options.httpHooks!.isRequestAllowed!(new Request("https://example.org"));
  assert.equal(await request(), true);
  const path = "/tmp/workspace/texte";
  const file = await provider.open(path, "w");
  host = false;
  assert.equal(await request(), false);
  await assert.rejects(provider.stat(path), { code: "EACCES" });
  host = true;
  for (answer of [false, undefined, "oui", 1, new Error("privé")]) {
    assert.equal(await request(), false);
    await assert.rejects(file.write(Buffer.from("x"), 0, 1, 0), { code: "EACCES" });
  }
  await file.close();
  answer = true;
  await assert.rejects(file.write(Buffer.from("x"), 0, 1, 0), { code: "EBADF" });
  vm.finish();
  await child.closed;
});

for (const profile of ["gondolin", "gondolin-rw"]) {
  test(`Le profil ${profile} applique le filtre sans lever ses propres restrictions`, async t => {
    const vm = fake(t);
    const launcher = await childSandbox(profile);
    assert.ok(launcher?.startAuthorized);
    assert.equal(launcher.sandbox, "gondolin", "l’ancien nom désigne la VM unique, sous son nom au journal");
    const child = await launcher.startAuthorized(vm.launch, (_, action) => action.type !== "filesystem" || action.operation !== "stat");
    const options = vm.options();
    const provider = await router(options);
    await assert.rejects(provider.lstat("/tmp/workspace"), { code: "EACCES" });
    await (await provider.open("/tmp/workspace/texte", "w")).close();
    await assert.rejects(provider.open("/tmp/harness/autre.py", "w"), "le montage du runtime reste en lecture seule");
    vm.finish();
    await child.closed;
  });
}

test("Le profil gondolin sans filtre donne l’accès complet : écriture partagée ou isolée et HTTP(S) public", async t => {
  for (const isolated of [false, true]) {
    const vm = fake(t);
    const launcher = await childSandbox("gondolin");
    const child = await launcher!.start(isolated ? { ...vm.launch, isolatedRoot: vm.launch.cwd } : vm.launch);
    const options = vm.options();
    const provider = await router(options);
    await (await provider.open("/tmp/workspace/texte", "w")).close();
    assert.ok(existsSync(join(vm.launch.cwd, "texte")), "l’écriture touche l’hôte");
    assert.equal(await options.httpHooks!.isRequestAllowed!(new Request("https://example.org")), true);
    assert.equal(options.httpHooks!.isIpAllowed, undefined, "le SDK garde son refus des adresses internes");
    assert.equal((vm.exec.mock.calls[0]!.arguments[1].env as Record<string, string>).HARNESS_NETWORK_GUARD, "host", "web.read laisse l’hôte juger l’adresse");
    vm.finish();
    await child.closed;
    t.mock.restoreAll();
  }
});

test("Un filtre du principal peut refuser HTTP(S) à un enfant gondolin", async t => {
  const vm = fake(t);
  const launcher = await childSandbox("gondolin");
  const child = await launcher!.startAuthorized!(vm.launch, (_, action) => action.type === "filesystem");
  assert.equal(await vm.options().httpHooks!.isRequestAllowed!(new Request("https://example.org")), false);
  vm.finish();
  await child.closed;
});

test("Gondolin démarre sur un projet qui contient son runtime, refuse une copie du parent recouverte et sait monter le workspace en lecture seule", async t => {
  const octave = fake(t);
  // Le dépôt d'Octave lui-même : python/ et .venv/guest sont dans le dossier de l'enfant.
  const own = await gondolinKernel({ authorize: allow }).start({ ...octave.launch, cwd: localKernelRoot });
  await assert.rejects(octave.options().vfs!.mounts!["/tmp/harness"]!.open("/x", "w"), "le montage du runtime reste en lecture seule");
  octave.finish();
  await own.closed;
  t.mock.restoreAll();

  const vm = fake(t);
  const alias = join(temporary(t), "alias");
  symlinkSync(vm.launch.cwd, alias, "dir");
  const invalid = { ...vm.launch, snapshot: alias };
  await assert.rejects(gondolinKernel({ authorize: allow }).start(invalid), /copie du parent/);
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
