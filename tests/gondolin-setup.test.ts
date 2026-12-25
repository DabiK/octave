import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PythonStartError } from "../src/python-runtime.ts";
import { localKernelRoot } from "../src/infra/local-kernel.ts";
import type { SetupDependencies } from "../src/infra/gondolin-setup.ts";

const signal = new AbortController().signal;
async function setup(overrides: Partial<SetupDependencies> = {}) {
  const { createGondolinSetup } = await import("../src/infra/gondolin-setup.ts");
  return createGondolinSetup({
    platform: "darwin", arch: "arm64", exists: () => true, executable: name => name, image: async () => "/cache/alpine",
    run: async () => assert.fail("commande inattendue"), start: async () => assert.fail("lancement inattendu"), ...overrides,
  });
}

test("les six vérifications restent locales et partent de la racine du harnais", async t => {
  // Un dossier courant étranger prouve que rien ne part du projet ouvert.
  const elsewhere = mkdtempSync(join(tmpdir(), "octave-ailleurs-")), previous = process.cwd();
  process.chdir(elsewhere);
  t.after(() => { process.chdir(previous); rmSync(elsewhere, { recursive: true, force: true }); });
  const paths: string[] = [];
  const checks = await (await setup({
    exists: path => { paths.push(path); return !path.includes("/guest/"); },
    executable: path => { paths.push(path); return path; }, image: async () => undefined,
  })).status();
  assert.equal(checks.length, 6);
  assert.deepEqual(checks.filter(c => !c.ok).map(c => c.id), ["guest", "image"]);
  assert.ok(paths.includes(join(localKernelRoot, ".venv/lib/python3.14/site-packages/dill")));
  assert.ok(paths.includes(join(localKernelRoot, ".venv/guest/cpython-3.14.2-linux-aarch64-musl/bin/python3")));
  assert.ok(paths.every(path => !path.startsWith(elsewhere)), paths.join("\n"));
  assert.ok(paths.some(path => path.includes("gondolin-krun-runner-darwin-arm64")));
  assert.ok(paths.includes("uv"));
  const linux = await (await setup({ platform: "linux", arch: "x64", executable: name => name === "qemu-system-x86_64" ? undefined : name })).status();
  assert.deepEqual(linux.filter(c => !c.ok).map(c => c.id), ["vmm"]);
  assert.equal((await (await setup({ platform: "win32" })).status()).find(c => c.id === "platform")?.ok, false);
});

test("la préparation installe le Python compatible puis inspecte Alpine depuis le harnais", async () => {
  const commands: string[][] = [], messages: string[] = [];
  const host = await setup({ run: async (file, args, options) => {
    assert.equal(options.cwd, localKernelRoot);
    assert.equal(options.signal, signal);
    commands.push([file, ...args]);
  } });
  await host.prepare(signal, message => messages.push(message));
  assert.deepEqual(commands, [["uv", "python", "install", "--no-bin", "--install-dir", ".venv/guest", "cpython-3.14.2-linux-aarch64-musl"],
    [join(localKernelRoot, "node_modules/.bin/gondolin"), "image", "inspect", "alpine-base:latest"]]);
  assert.deepEqual(messages, ["Guest Linux Python…", "Alpine image…"]);
});

test("la préparation indique comment installer uv et situe un échec du téléchargement", async () => {
  const missing = await setup({ executable: name => name === "uv" ? undefined : name });
  await assert.rejects(missing.prepare(signal, () => {}), /Guest Linux Python.*install uv/i);
  const failed = await setup({ run: async file => { if (file !== "uv") throw new Error("archive endommagée"); } });
  await assert.rejects(failed.prepare(signal, () => {}), /Alpine image.*archive endommagée/);
});

test("une préparation concurrente est refusée et une annulation libère la suivante", async () => {
  const controller = new AbortController();
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const host = await setup({ run: async (_file, _args, options) => {
    if (options.signal === signal) return;
    started();
    await new Promise<void>(resolve => options.signal.addEventListener("abort", () => resolve()));
  } });
  const first = host.prepare(controller.signal, () => {});
  await waiting;
  await assert.rejects(host.prepare(signal, () => {}), /already in progress/);
  controller.abort();
  await assert.rejects(first, /canceled/);
  await host.prepare(signal, () => {});
});

test("le test lance l’enfant comme un vrai, sans chemin imposé, exécute une cellule, le ferme et rend les deux durées", async () => {
  let directory = "", executed = false, closed = false;
  const host = await setup({ start: async (...args: unknown[]) => {
    assert.equal(args.length, 3, "ni image ni moteur de VM imposés : ceux d’un vrai enfant");
    const [profile, cwd, abort] = args as [string, string, AbortSignal];
    assert.equal(profile, "gondolin");
    assert.equal(abort.aborted, false);
    directory = cwd;
    assert.deepEqual(readdirSync(cwd), []);
    return { startup: { launchMs: 100, readyMs: 2000 }, async execute(code) { executed = !!code; return { status: "ok" }; },
      async close() { closed = existsSync(cwd); } };
  } });
  assert.deepEqual(await host.test("gondolin", signal), { ok: true, launchMs: 100, readyMs: 2000 });
  assert.ok(executed && closed && !existsSync(directory));
});

test("un prérequis absent ou PythonStartError donne la vraie cause sans laisser de dossier", async () => {
  const missing = await setup({ image: async () => undefined });
  assert.match(JSON.stringify(await missing.test("gondolin", signal)), /Alpine image/);
  let directory = "";
  const host = await setup({ start: async (_profile, cwd) => { directory = cwd; throw new PythonStartError("Délai dépassé.", 30000, 0); } });
  assert.deepEqual(await host.test("gondolin", signal), { ok: false, error: "Délai dépassé." });
  assert.ok(directory && !existsSync(directory));
});

test("le script délègue sa préparation au module hôte et dit un échec sans pile", () => {
  // Substitution dans le seul processus du script, sans exécutable dans le PATH.
  const script = (prepare: string) => {
    const hook = `import { registerHooks } from "node:module";
      registerHooks({ load(url, context, next) {
        if (!url.endsWith("/infra/gondolin-setup.ts")) return next(url, context);
        return { shortCircuit: true, format: "module", source: ${JSON.stringify(`export const createGondolinSetup = () => ({ async prepare(signal, report) { ${prepare} } })`)} };
      } });`;
    return spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(hook), "scripts/setup-gondolin.ts"],
      { encoding: "utf8", env: { PATH: "" }, cwd: localKernelRoot });
  };
  const done = script('report("appel simulé");');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /appel simulé\nSetup complete\./);
  const failed = script('throw new Error("Image Alpine : archive endommagée");');
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr, "Image Alpine : archive endommagée\n");
});

test("une inspection réussie sans image pour la bonne architecture ne suffit pas", async () => {
  const host = await setup({ run: async () => {}, image: async () => undefined });
  await assert.rejects(host.prepare(signal, () => {}), /Alpine image.*aarch64/);
});

test("une cellule en échec sans message garde son type et ferme le kernel", async () => {
  let directory = "", closed = false;
  const host = await setup({ start: async (_profile, cwd) => {
    directory = cwd;
    return { startup: { launchMs: 1, readyMs: 2 },
      async execute() { return { status: "error", error: { ename: "AssertionError", evalue: "", traceback: [] } }; },
      async close() { closed = true; } };
  } });
  assert.deepEqual(await host.test("local", signal), { ok: false, error: "AssertionError" });
  assert.ok(closed && !existsSync(directory));
});

test("un test bloqué s’interrompt à son délai et une annulation se dit annulée, l’enfant fermé", { timeout: 10_000 }, async () => {
  let closed = 0;
  const stuck = () => setup({ testTimeoutMs: 50, start: async () => ({ startup: { launchMs: 1, readyMs: 1 }, async close() { closed++; },
    // Comme le vrai : sur une machine chargée, le délai peut expirer avant la cellule.
    execute: (_code, cell) => new Promise((_resolve, reject) => { cell.throwIfAborted(); cell.addEventListener("abort", () => reject(new Error("interrompue"))); }) }) });
  assert.deepEqual(await (await stuck()).test("gondolin", signal), { ok: false, error: "Test timed out after 0.05 s." });
  const controller = new AbortController();
  const cancelled = (await stuck()).test("gondolin", controller.signal);
  await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  assert.deepEqual(await cancelled, { ok: false, error: "Test canceled." });
  assert.equal(closed, 2);
});

test("une commande de préparation en échec dit son code et la fin de sa stderr, bornée", async () => {
  const { runCommand } = await import("../src/infra/gondolin-setup.ts");
  const script = "process.stderr.write('début-' + 'x'.repeat(100000) + '-fin'); process.exitCode = 3";
  const error = await runCommand(process.execPath, ["-e", script], { cwd: localKernelRoot, signal }).then(() => assert.fail("échec attendu"), (error: Error) => error);
  assert.match(error.message, /failed \(code 3\): x+-fin$/);
  assert.ok(error.message.length < 2100, String(error.message.length));
});

test("une préparation annulée tue la commande qui ignore SIGTERM", { timeout: 30_000 }, async t => {
  const { runCommand } = await import("../src/infra/gondolin-setup.ts");
  const directory = mkdtempSync(join(tmpdir(), "octave-sigterm-")), ready = join(directory, "prêt");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const controller = new AbortController();
  t.after(() => controller.abort());
  const running = runCommand(process.execPath, ["-e", "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], ''); setInterval(() => {}, 1000)", ready],
    { cwd: localKernelRoot, signal: controller.signal });
  // L'annulation ne part qu'une fois SIGTERM ignoré : sur une machine chargée, un délai fixe ne le garantit pas.
  // Si la commande meurt avant, ou si le test expire, l'attente et la commande s'arrêtent : sinon ce fichier ne se terminerait jamais.
  while (!existsSync(ready)) await Promise.race([running, delay(20, undefined, { signal: t.signal })]);
  const started = Date.now();
  controller.abort();
  await assert.rejects(running, /signal SIGKILL/);
  assert.ok(Date.now() - started < 10_000);
});
