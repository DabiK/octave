// Comportements Windows vérifiables hors ligne, sans toucher au registre de la personne ni ouvrir de dialogue.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { runBotCommand } from "../bin/bot.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runServiceCommand, type ServiceRuntime } from "../bin/service.ts";
import { launcherProcess, nodeCommand, parentRunning } from "../desktop/rules.mjs";
import { Engines, reopenEnvironment } from "../gui/server/launch.ts";
import { createFolderPicker } from "../gui/server/pick-folder.ts";
import { privateServiceDirectory, publishService, serviceEnvironment } from "../gui/server/service-client.ts";

test("Windows : Node du PATH, jamais le node.exe du projet ; le service ne garde ni PATH du projet ni clés", () => {
  const node = String.raw`C:\Program Files\nodejs\node.exe`;
  const env = { Path: String.raw`.;bin;"C:\Program Files\nodejs"`, SystemRoot: String.raw`D:\Windows`,
    USERPROFILE: String.raw`D:\Users\éloïse`, NODE_OPTIONS: "--import=projet", OPENAI_API_KEY: "secret" };
  assert.equal(nodeCommand(env, path => path === node, "win32"), node);
  assert.throws(() => nodeCommand({ PATH: ".;bin" }, () => true, "win32"), /Node.js was not found/);
  const service = serviceEnvironment(env, "win32");
  assert.equal(service.USERPROFILE, env.USERPROFILE);
  assert.equal(service.SystemRoot, env.SystemRoot);
  assert.ok(service.PATH?.split(";").includes(String.raw`D:\Windows\System32`));
  for (const name of ["NODE_OPTIONS", "OPENAI_API_KEY", "Path"]) assert.equal(service[name], undefined);
  assert.deepEqual(reopenEnvironment(env, "win32"), { PATH: env.Path });
});

test("Windows : la mise à jour détecte la sortie d’Electron même si le PID du parent n’a pas changé", t => {
  const pid = process.ppid;
  t.mock.method(process, "kill", (target: number, signal: number) => {
    assert.equal(target, pid);
    assert.equal(signal, 0);
    throw Object.assign(new Error("Gone"), { code: "ESRCH" });
  });
  assert.equal(parentRunning(pid, "win32"), false);
});

test("Windows : le choix du dossier ne met jamais le chemin dans PowerShell et distingue annulation et erreur", async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "dossier d'été $; ")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let code = 0;
  const picker = createFolderPicker({ platform: "win32", run: async (command, args, _signal, env) => {
    assert.match(command, /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    assert.ok(args.includes("-STA") && args.includes("-NoProfile"));
    assert.ok(!args.join(" ").includes(root));
    assert.equal(env?.OCTAVE_PICKER_START, root);
    return { code, stdout: `${root}\r\n`, stderr: "" };
  } });
  assert.equal(await picker.pick(root), root);
  code = 2;
  assert.equal(await picker.pick(root), undefined);
  code = 1;
  await assert.rejects(picker.pick(root), /folder picker failed/);
});

test("Windows : seule une demande explicite modifie le démarrage à la connexion, sans écraser une autre commande", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave login ")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let value: string | undefined;
  const runtime: ServiceRuntime = { node: String.raw`C:\Program Files\nodejs\node.exe`, home: String.raw`D:\mon dépôt`,
    directory: join(root, "service"), environment: { HARNESS_AUTH_DIR: String.raw`D:\mes réglages` }, say() {},
    login: { read: () => value, write: command => { value = command; } } };
  const run = (action: string) => runServiceCommand([action], runtime);
  assert.equal(await run("status"), 0);
  assert.equal(value, undefined);
  assert.equal(await run("enable"), 0);
  assert.equal(await run("enable"), 0);
  assert.equal(value, String.raw`"C:\Program Files\nodejs\node.exe" "D:\mon dépôt\bin\service.ts" --windows-login "D:\mes réglages"`);
  assert.equal(await run("disable"), 0);
  assert.equal(value, undefined);
  value = "autre programme";
  await assert.rejects(run("disable"), /not managed/);
  await assert.rejects(run("enable"), /not managed/);
  assert.equal(value, "autre programme");
});

test("arrêter une session laisse au moteur le temps de clore son journal et de retirer son accès", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave service "))), settings = join(root, "auth");
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings, envFile: join(root, "absent.env"),
    environment: { ...process.env, HARNESS_AUTH_DIR: settings, HARNESS_SESSION_LOG_DIR: join(root, "sessions"), PI_MODEL: "openai/gpt-4.1-mini", OPENAI_API_KEY: "" } });
  t.after(async () => { await engines.stop("SIGKILL"); rmSync(root, { recursive: true, force: true }); });
  const engine = engines.launch(root);
  await engine.ready;
  assert.ok(engine.sessionId && engine.sessionsRoot);
  const session = join(engine.sessionsRoot, engine.sessionId);
  assert.ok(existsSync(join(session, "engine.json")));
  if (process.platform === "win32") {
    engines.addWindow("isolated", { environment: { OCTAVE_CHILD_SANDBOX: "gondolin" }, envFile: join(root, "absent.env"), flags: [] });
    await assert.rejects(engines.open("isolated", { folder: root, flags: ["--resume", engine.sessionId] }), /Gondolin is unavailable/);
    await assert.rejects(engines.start({ folder: root, resume: engine.sessionId }, "isolated"), /Gondolin is unavailable/);
  }
  assert.ok(await engines.stopSession(engine.sessionId));
  assert.equal(await engine.exited, 143);
  assert.equal(existsSync(join(session, "engine.json")), false);
  assert.equal(JSON.parse(readFileSync(join(session, "presence.json"), "utf8")).status, "cancelled");
});

// Un arrêt ne doit pas lancer le service et réveiller les autres bots pour l’effectuer.
test("Windows : arrêter un bot malgré une demande de VM, sans jamais lancer le service", { skip: process.platform !== "win32" }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave bot ")), directory = privateServiceDirectory(join(root, "service"));
  let stopping = true;
  const actions: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/status") return void res.end(JSON.stringify({ instance: "offline", stopping }));
    let body = "";
    for await (const chunk of req) body += chunk;
    const { action } = JSON.parse(body);
    actions.push(action);
    res.end(JSON.stringify({ bots: [{ name: "Test", id: "offline" }] }));
  });
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  const run = (action: string) => runBotCommand([action, "Test"], { home: root, cwd: root, directory, terminal: false, say() {},
    ask: async () => false, secret: async () => assert.fail(), environment: { OCTAVE_CHILD_SANDBOX: "gondolin" } });
  await assert.rejects(run("disconnect"), /No active background service/);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  publishService(directory, { version: 1, token: "b".repeat(64), pid: process.pid, startedAt: new Date().toISOString(),
    url: `http://127.0.0.1:${address.port}/`, instance: "offline", release: { home: root, fingerprint: "offline" } });
  await assert.rejects(run("stop"), /No active background service/);
  stopping = false;
  assert.equal(await run("stop"), 0);
  assert.deepEqual(actions, ["list", "stop"]);
});

test("le lanceur survit à la fenêtre, pour finir une mise à jour et la rouvrir", { timeout: 30_000 }, async t => {
  // Windows tue avec l'app les processus qu'elle lance sans les détacher : le bouton de mise à jour s'arrêtait là.
  assert.equal(launcherProcess("win32").detached, true);
  assert.equal(launcherProcess("darwin").detached, false, "ailleurs, le terminal garde la main sur lui");
  const folder = mkdtempSync(join(tmpdir(), "octave lanceur ")), proof = join(folder, "fini");
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(join(folder, "lanceur.mjs"), `import { writeFileSync } from "node:fs";
    process.once("disconnect", () => setTimeout(() => { writeFileSync(${JSON.stringify(proof)}, ""); process.exit(0); }, 1500)); process.send("prêt");`);
  writeFileSync(join(folder, "fenetre.mjs"), `import { spawn } from "node:child_process";
    import { launcherProcess } from ${JSON.stringify(new URL("../desktop/rules.mjs", import.meta.url).href)};
    spawn(process.execPath, [${JSON.stringify(join(folder, "lanceur.mjs"))}], { ...launcherProcess(), stdio: ["ignore", "ignore", "inherit", "ipc"] }).once("message", () => process.exit(0));`);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  assert.equal(spawnSync(process.execPath, [join(folder, "fenetre.mjs")], { env, stdio: "ignore", timeout: 15_000 }).status, 0);
  for (let i = 0; !existsSync(proof) && i < 100; i++) await sleep(100);
  assert.ok(existsSync(proof), "le lanceur a fini son travail après la fermeture de la fenêtre");
});
