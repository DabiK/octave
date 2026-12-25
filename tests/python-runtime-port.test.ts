import assert from "node:assert/strict";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { localKernel } from "../src/infra/local-kernel.ts";
import type { KernelLaunch, KernelProcess } from "../src/ports/kernel.ts";
import { PythonRuntime, PythonStartError } from "../src/python-runtime.ts";

function fakeKernel(extra: Partial<KernelProcess> = {}) {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  const requests: object[] = [], signals: NodeJS.Signals[] = [];
  stdin.on("data", chunk => requests.push(JSON.parse(chunk.toString())));
  let finish!: (error?: Error) => void;
  const closed = new Promise<void>((resolve, reject) => {
    finish = error => {
      stdout.end(); stderr.end();
      if (error) reject(error); else resolve();
    };
  });
  const child: KernelProcess = {
    ...extra, stdin, stdout, stderr, closed, exitCode: null, signalCode: null,
    kill(signal) { signals.push(signal); return true; },
  };
  const launches: KernelLaunch[] = [];
  const launcher = { async start(launch: KernelLaunch) { launches.push(launch); return child; } };
  const send = (event: object) => stdout.write(JSON.stringify(event) + "\n");
  const controller = new AbortController();
  const launch = { agentId: "child:2", kind: "fork", snapshot: "/snapshot", signal: controller.signal } as const;
  const start = () => PythonRuntime.start(undefined, undefined, "projet", undefined, { kernel: { launcher, launch } });
  const ready = () => send({ event: "ready", protocol: 3, python: "test" });
  return { start, launch, launches, child, requests, signals, send, ready, controller, finish };
}

test("port Python : transmet le contexte, dialogue en JSONL et attend le nettoyage une seule fois", async () => {
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  assert.deepEqual(kernel.launches, [{ ...kernel.launch, cwd: resolve("projet") }]);
  assert.equal(runtime.process, kernel.child);
  kernel.controller.abort(); // le signal de lancement n’est pas celui des cellules
  const execution = runtime.execute("6 * 7");
  assert.deepEqual(kernel.requests, [{ type: "execute", id: "cell-1", code: "6 * 7" }]);
  kernel.send({ event: "result", id: "cell-1", text: "42" });
  kernel.send({ event: "done", id: "cell-1", status: "ok" });
  assert.equal((await execution).result, "42");
  const closing = runtime.close();
  assert.equal(runtime.close(), closing);
  assert.deepEqual(kernel.requests.at(-1), { type: "shutdown", id: "shutdown" });
  let closed = false;
  void closing.then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false);
  kernel.finish();
  await closing;
  assert.equal(runtime.usable, false);
  assert.deepEqual(kernel.signals, []);
});

test("port Python : valide avant de lancer et conserve l’erreur du lanceur", async () => {
  let attempts = 0;
  const failure = new Error("Échec du lancement");
  const launcher = { async start() { attempts++; throw failure; } };
  const launch = { agentId: "main", kind: "main" } as const;
  const start = (displayChars?: number) => PythonRuntime.start(undefined, undefined, "projet", undefined,
    { displayChars, kernel: { launcher, launch } });
  await assert.rejects(start(1), /displayChars/);
  assert.equal(attempts, 0);
  await assert.rejects(start(), error => error === failure);
  assert.equal(attempts, 1);
});

for (const mode of ["annulation", "délai"] as const) {
  test(`port Python : ${mode} avant ready, SIGKILL et attente du nettoyage`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const kernel = fakeKernel();
    const started = kernel.start();
    await setImmediate();
    if (mode === "annulation") kernel.controller.abort(new Error("Annulé"));
    else t.mock.timers.tick(5000);
    await setImmediate();
    assert.deepEqual(kernel.signals, ["SIGKILL"]);
    assert.equal(kernel.child.stdin.writableEnded, true);
    kernel.finish();
    await assert.rejects(started, mode === "annulation" ? /Annulé/ : /timed out waiting for ready/);
  });
}

test("port Python : le kernel fixe son délai de ready ; l’échec dit l’étape, l’attente et la taille de stderr", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const kernel = fakeKernel({ readyTimeoutMs: 30_000 });
  const started = kernel.start();
  await setImmediate();
  (kernel.child.stderr as PassThrough).write("trace privée");
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.deepEqual(kernel.signals, [], "une VM a plus de 5 s pour démarrer");
  t.mock.timers.tick(25_000);
  await setImmediate();
  assert.deepEqual(kernel.signals, ["SIGKILL"]);
  kernel.finish();
  const error = await started.then(() => assert.fail("ready attendu en échec"), (error: unknown) => error);
  assert.ok(error instanceof PythonStartError);
  assert.match(error.message, /not ready after 30 s, including sandbox startup/);
  assert.deepEqual([error.stage, error.stderrChars], ["ready", "trace privée".length]);
  assert.doesNotMatch(error.message, /trace privée/);
});

test("port Python : un hôte occupé lit le ready déjà reçu avant de conclure au dépassement", { timeout: 20_000 }, async () => {
  const launcher = { async start(launch: KernelLaunch) { return Object.assign(await localKernel.start(launch), { readyTimeoutMs: 700 }); } };
  const started = PythonRuntime.start(undefined, undefined, undefined, undefined, { kernel: { launcher, launch: { agentId: "main", kind: "main" } } });
  await setImmediate();
  // Comme le chargement de Pi sur une machine lente : Python répond pendant que l'hôte ne lit rien.
  for (const end = Date.now() + 1500; Date.now() < end;);
  await (await started).close();
});

test("port Python : un kernel mort avant ready garde son erreur même si la fermeture échoue", async () => {
  const kernel = fakeKernel({ readyTimeoutMs: 30_000 });
  const started = kernel.start();
  await setImmediate();
  kernel.finish(new Error("VM introuvable"));
  const error = await started.then(() => assert.fail("ready attendu en échec"), (error: unknown) => error);
  assert.ok(error instanceof PythonStartError, String(error));
  assert.deepEqual([error.message, error.stage], ["VM introuvable", "ready"]);
});

test("port Python : un délai dépassé reste la cause quand la VM ne se ferme pas proprement", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const kernel = fakeKernel({ readyTimeoutMs: 30_000 });
  const started = kernel.start();
  await setImmediate();
  t.mock.timers.tick(30_000);
  await setImmediate();
  kernel.finish(new Error("fermeture de la VM ratée"));
  await assert.rejects(started, error => error instanceof PythonStartError && /not ready after 30 s/.test(error.message));
});

test("port Python : une ligne illisible sur stdout n’est pas recopiée dans l’erreur", async () => {
  const kernel = fakeKernel();
  const started = kernel.start();
  (kernel.child.stdout as PassThrough).write("sortie-privée\n");
  await setImmediate();
  await setImmediate();
  kernel.finish();
  await assert.rejects(started, error => error instanceof Error && !error.message.includes("sortie-privée") && /Could not parse a line/.test(error.message));
});

test("port Python : un kernel prêt donne ses durées de lancement et d’attente", async () => {
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  assert.ok(Number.isSafeInteger(runtime.startup.launchMs) && Number.isSafeInteger(runtime.startup.readyMs));
  kernel.finish();
  await runtime.close();
});

test("port Python : la défaillance du processus rejette la cellule et remonte à la fermeture", async () => {
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  const execution = runtime.execute("pass");
  const failure = new Error("Échec du nettoyage");
  kernel.finish(failure);
  await assert.rejects(execution, error => error === failure);
  await runtime.exited;
  assert.equal(runtime.usable, false);
  await assert.rejects(runtime.close(), error => error === failure);
});

test("port Python : un kernel injecté ne peut pas faire lire un chemin hôte par repl.image", async t => {
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  runtime.images.enabled = true;
  const add = t.mock.method(runtime.images, "add", async () => assert.fail("Accès au système de fichiers hôte"));
  const execution = runtime.execute("await repl.image('image.png')");
  kernel.send({ event: "host_request", id: "image", data: { type: "repl.image", cell: "cell-1", path: "/image.png" } });
  await setImmediate();
  assert.equal(add.mock.callCount(), 0);
  assert.deepEqual(kernel.requests.at(-1), { type: "host_reply", id: "image",
    data: { status: "error", error: "repl.image is unavailable with an injected kernel." } });
  kernel.send({ event: "done", id: "cell-1", status: "error" });
  await execution;
  kernel.finish();
  await runtime.close();
});

test("port Python : une fermeture sans réponse envoie SIGKILL et attend closed", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  const closing = runtime.close();
  t.mock.timers.tick(2_000);
  assert.deepEqual(kernel.signals, ["SIGKILL"]);
  kernel.finish();
  await closing;
});

test("port Python : une cellule qui ignore l'interruption est tuée après le délai de grâce, pas avant", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  const controller = new AbortController();
  const execution = runtime.execute("sum(range(10**12))", controller.signal);
  controller.abort();
  await setImmediate();
  assert.deepEqual(kernel.requests.at(-1), { type: "interrupt", id: "cell-1" });
  t.mock.timers.tick(3_999);
  assert.deepEqual(kernel.signals, []);
  assert.equal(runtime.usable, true);
  t.mock.timers.tick(1);
  assert.deepEqual(kernel.signals, ["SIGKILL"]);
  await assert.rejects(execution, /no response to interrupt for cell-1/);
  assert.equal(runtime.usable, false);
  kernel.finish();
  await runtime.close();
  assert.deepEqual(kernel.signals, ["SIGKILL"]);
});

test("le délai par défaut libère Pi à 30 s sans interrompre le calcul", async t => {
  const { pythonReplTool } = await import("../src/repl-tool.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const kernel = fakeKernel();
  kernel.ready();
  const runtime = await kernel.start();
  let returned = false;
  const call = pythonReplTool(runtime).execute("slow", { code: "long()" }).then(r => { returned = true; return r; });
  t.mock.timers.tick(29999);
  await setImmediate();
  assert.equal(returned, false);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(returned, true);
  assert.equal((await call).details.status, "running");
  assert.equal(kernel.requests.length, 1);
  kernel.send({ event: "done", id: "cell-1", status: "ok" });
  kernel.finish();
  await runtime.close();
});
