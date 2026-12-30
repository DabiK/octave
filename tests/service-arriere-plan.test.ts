// Vie du service d'arrière-plan : il possède les moteurs, les fenêtres vont et viennent, et lui seul les arrête.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ServiceBusy, readService, serviceEnvironment, serviceStatus, stopService, stopSession } from "../gui/server/service-client.ts";
import { alive, family, gone, http, openPage, processes, release, running, sandbox, services, timeout, until } from "./fixtures/service.ts";

/** Sans point de reprise en cours de tour, la sauvegarde de fin de tour est la seule copie de Python. Sa limite dépasse les attentes de l'essai. */
const ONE_COPY = { OCTAVE_CHECKPOINT_EVERY: "100", OCTAVE_SNAPSHOT_TIMEOUT: "120" };

test("fermer la fenêtre pendant un tour le laisse finir ; une nouvelle fenêtre lit sa réponse et retrouve Python", timeout, async t => {
  const box = sandbox(t), first = box.open(), before = await openPage(await first.link());
  assert.equal(await before.turn("retiens la valeur"), "variable posée");
  await before.send("attends la fermeture");
  await until(() => running(box), "tour en cours");
  const service = readService(box.directory)!, engines = family(service.pid).map(row => row.pid);
  before.socket.terminate();
  await first.close();
  assert.match(first.output, /Octave keeps running in the background with 1 open session \(1 running a turn\)/, "le terminal dit ce qui reste");
  assert.equal(await running(box), true, "le tour continue sans fenêtre");
  assert.equal((await serviceStatus(service))!.windows, 0);
  writeFileSync(box.free, "");
  await until(async () => !await running(box), "fin du tour sans fenêtre");

  const after = await openPage(await box.open().link());
  assert.equal(after.session, before.session, "la fenêtre rouverte montre la même session");
  assert.ok(after.texts().some(text => text.includes("fini sans fenêtre")), "la réponse arrivée sans fenêtre est dans le journal rejoué");
  assert.equal(await after.turn("relis la valeur"), "la variable vaut 42", "le même Python répond");
  assert.deepEqual(family(service.pid).map(row => row.pid).sort(), engines.sort(), "ni nouveau moteur, ni nouveau Python");
});

test("deux fenêtres ouvertes ensemble partagent un seul service, chacune avec sa session", timeout, async t => {
  const box = sandbox(t), windows = [box.open(), box.open()], links = await Promise.all(windows.map(window => window.link()));
  await until(() => services(box).length === 1, "le service en trop se retire");
  assert.equal(services(box)[0]!.pid, readService(box.directory)!.pid);
  assert.equal(new Set(links.map(link => new URL(link).origin)).size, 1);
  assert.equal(new Set(links.map(link => new URL(link).pathname)).size, 2, "deux fenêtres du même dossier ne partagent pas une session");
  assert.equal((await serviceStatus(readService(box.directory)))!.windows, 2);
});

test("un arrêt propre sauvegarde la session, ferme la fenêtre et ne laisse ni moteur ni Python", timeout, async t => {
  const box = sandbox(t), window = box.open(), page = await openPage(await window.link()), service = readService(box.directory)!;
  await page.turn("retiens la valeur");
  const rows = family(service.pid);
  assert.ok(rows.length >= 3, `service, moteur et Python : ${rows.map(row => row.command).join("\n")}`);
  await until(async () => !await running(box), "session au repos");
  assert.equal(await stopService(box.directory, service), true);
  await gone(rows);
  assert.equal(await window.exited, 0, window.output);
  assert.doesNotMatch(window.output, /\[error\]|keeps running/);
  assert.equal(readService(box.directory), undefined, "le fichier de connexion est retiré");
  assert.equal(existsSync(join(box.project, ".harness-state", "sessions", page.session, "engine.json")), false);

  const resumed = await openPage(await box.open({ engine: ["--resume", page.session] }).link());
  assert.notEqual(resumed.session, page.session);
  assert.equal(await resumed.turn("relis la valeur"), "la variable vaut 42", "la sauvegarde contient les variables");
});

test("une fenêtre rouverte pendant la sauvegarde de fin de tour attend le moteur pour lui écrire", timeout, async t => {
  const box = sandbox(t), window = box.open({ env: ONE_COPY }), before = await openPage(await window.link());
  // La réponse de ce premier tour est rejouée à la fenêtre rouverte : elle ne dit rien du tour qui se sauvegarde.
  assert.equal(await before.turn("retiens la valeur"), "variable posée");
  await before.send("freine la sauvegarde");
  await until(async () => existsSync(box.copying) && !await running(box), "sauvegarde commencée, session annoncée au repos");
  before.socket.terminate();
  await window.close();
  const after = await openPage(await box.open().link());
  assert.equal(after.session, before.session);
  assert.equal(after.busy(), true, "le moteur se dit occupé jusqu'à la fin de sa sauvegarde");
  const answer = after.turn("relis la valeur");
  writeFileSync(box.free, "");
  assert.equal(await answer, "la variable vaut 42");
});

test("un arrêt demandé pendant la sauvegarde de fin de tour la laisse finir", timeout, async t => {
  const box = sandbox(t), window = box.open({ env: ONE_COPY }), page = await openPage(await window.link()), service = readService(box.directory)!;
  await page.send("freine la sauvegarde");
  await until(async () => existsSync(box.copying) && !await running(box), "sauvegarde commencée, session annoncée au repos");
  const rows = family(service.pid), journal = join(box.project, ".harness-state", "sessions", page.session, "events.jsonl");
  const stopped = stopService(box.directory, service);
  await until(() => readFileSync(journal, "utf8").includes('"session_cancelled"'), "le moteur a reçu l'arrêt");
  // Le temps, pour un moteur qui n'attendrait pas, de fermer Python.
  await sleep(500);
  assert.deepEqual(rows.filter(row => !alive(row.pid)), [], "le service, le moteur et Python attendent la sauvegarde");
  assert.equal(readService(box.directory)?.instance, service.instance, "l'arrêt n'est pas annoncé fini : aucun autre service ne démarre");
  writeFileSync(box.free, "");
  assert.equal(await stopped, true);
  await gone(rows);
  const resumed = await openPage(await box.open({ engine: ["--resume", page.session] }).link());
  assert.equal(await resumed.turn("relis la valeur"), "la variable vaut 42", "la sauvegarde en cours à l'arrêt est complète");
});

test("un tour en cours refuse l'arrêt sans accord ; une seule session s'arrête sans toucher aux autres", timeout, async t => {
  const box = sandbox(t), first = await openPage(await box.open().link()), other = await openPage(await box.open().link()), service = readService(box.directory)!;
  await first.send("attends la fermeture");
  await until(() => running(box), "tour en cours");
  await assert.rejects(stopService(box.directory, service), error => error instanceof ServiceBusy && /running a turn/.test(error.message));
  await assert.rejects(stopSession(service, first.session, false), ServiceBusy);
  await assert.rejects(stopSession(service, crypto.randomUUID(), false), /No open session has this ID/);
  await stopSession(service, other.session, false);
  const status = (await serviceStatus(service))!;
  assert.deepEqual(status.sessions.map(({ id, running }) => ({ id, running })), [{ id: first.session, running: true }], "le tour refusé n'a pas été touché");
  const rows = family(service.pid);
  assert.equal(await stopService(box.directory, service, { force: true }), true);
  await gone(rows);
});

test("un service tué ne laisse ni moteur ni Python ; la fenêtre le dit et la suivante en lance un autre", timeout, async t => {
  const box = sandbox(t), window = box.open(), page = await openPage(await window.link()), service = readService(box.directory)!;
  await page.turn("retiens la valeur");
  const rows = family(service.pid);
  process.kill(service.pid, "SIGKILL");
  await gone(rows);
  assert.equal(await window.exited, 1);
  assert.match(window.output, /\[error\] The background service stopped unexpectedly/);
  assert.ok(existsSync(join(box.directory, "service.json")), "le fichier laissé par le service tué est encore là");
  await box.open().link();
  assert.notEqual(readService(box.directory)!.instance, service.instance);
});

test("un fichier de connexion périmé ou abîmé est remplacé, et les fichiers du service sont privés", timeout, async t => {
  const box = sandbox(t);
  mkdirSync(box.directory, { mode: 0o700 });
  // Ce PID vit (celui de l'essai) mais n'est pas un service : le PID seul ne prouve rien.
  writeFileSync(join(box.directory, "service.json"), JSON.stringify({ version: 1, instance: "ancien", pid: process.pid, url: "http://127.0.0.1:9/", token: "0".repeat(64), startedAt: "", release: release(box, "v1") }));
  const window = box.open();
  await window.link();
  const service = readService(box.directory)!;
  assert.notEqual(service.instance, "ancien");
  const mode = (path: string) => statSync(path).mode & 0o777;
  assert.deepEqual([box.directory, join(box.directory, "service.json"), join(box.directory, "service.log")].map(mode), [0o700, 0o600, 0o600]);
  await stopService(box.directory, service, { force: true });
  writeFileSync(join(box.directory, "service.json"), "{abîmé");
  await box.open().link();
  assert.ok(readService(box.directory));
});

test("le canal de contrôle exige son jeton et son adresse exacte, et refuse toute page", timeout, async t => {
  const box = sandbox(t), window = box.open(), link = await window.link(), page = await openPage(link), service = readService(box.directory)!;
  const authorization = { Authorization: `Bearer ${service.token}` }, ask = (headers: Record<string, string>) => http(`${service.url}status`, { headers }).then(({ status }) => status);
  assert.equal(await ask(authorization), 200);
  assert.equal(await ask({}), 401);
  assert.equal(await ask({ Authorization: `Bearer ${"0".repeat(64)}` }), 401);
  assert.equal(await ask({ ...authorization, Origin: page.origin }), 403, "même la page d'Octave");
  assert.equal(await ask({ ...authorization, Host: `localhost:${new URL(service.url).port}` }), 403);
  assert.equal((await http(`${service.url}stop`, { method: "POST", headers: { ...authorization, Origin: "null" }, body: "{}" })).status, 403);
  assert.doesNotMatch((await http(`${page.origin}/status`, { headers: authorization })).body, /"instance"/, "la page ne sert pas ce canal");
  assert.equal((await serviceStatus(service))!.stopping, false);

  const engine = JSON.parse(readFileSync(join(box.project, ".harness-state", "sessions", page.session, "engine.json"), "utf8")) as { token: string };
  const log = readFileSync(join(box.directory, "service.log"), "utf8"), args = family(service.pid).map(row => row.command).join("\n") + processes().find(row => row.pid === window.child.pid)!.command;
  for (const [name, secret] of Object.entries({ service: service.token, moteur: engine.token, page: new URL(link).hash.slice(5), launcher: page.access.launcher, clé: "essai-sans-reseau" }))
    for (const [place, text] of Object.entries({ journal: log, arguments: args, terminal: window.output })) assert.ok(!text.includes(secret), `secret « ${name} » dans : ${place}`);
  assert.match(log, /engine principal started session=/);
});

test("le service démarre avec un environnement neutre, le même d'où qu'il soit lancé", () => {
  const environment = serviceEnvironment({ HOME: "/h", USER: "u", LANG: "fr_FR.UTF-8", LC_ALL: "C", HARNESS_AUTH_DIR: "/r", PATH: "/projet/bin", OPENAI_API_KEY: "secret", OCTAVE_ENV_FILE: "/projet/.env.local",
    HARNESS_SESSION_LOG_DIR: "/projet/journaux", PI_MODEL: "x/y", NODE_OPTIONS: "--import=/projet/x.mjs", VIRTUAL_ENV: "/projet/.venv", SSH_AUTH_SOCK: "/s" }, "linux");
  assert.deepEqual(environment, { HOME: "/h", USER: "u", LANG: "fr_FR.UTF-8", LC_ALL: "C", HARNESS_AUTH_DIR: "/r", PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" });
});

test("le service garde sa page en mémoire quand octave update la reconstruit", timeout, async t => {
  const box = sandbox(t), link = await box.open().link();
  rmSync(join(box.root, "page"), { recursive: true });
  const { status, body } = await http(link.split("#")[0]!);
  assert.equal(status, 200);
  assert.match(body, /Octave/);
});

test("un moteur figé ne bloque pas la personne : octave service kill termine tout sans attendre", timeout, async t => {
  const box = sandbox(t), window = box.open();
  await window.link();
  const service = readService(box.directory)!, rows = family(service.pid), engine = rows.find(row => row.command.includes("src/cli.ts"))!;
  process.kill(engine.pid, "SIGSTOP");
  t.after(() => { if (alive(engine.pid)) process.kill(engine.pid, "SIGKILL"); });
  assert.equal(await stopService(box.directory, service, { force: true, timeoutMs: 1000 }), false, "l'arrêt attend la sauvegarde");
  assert.equal((await serviceStatus(service))!.stopping, true);
  assert.equal(await stopService(box.directory, service, { kill: true, timeoutMs: 20_000 }), true);
  await gone(rows);
  assert.equal(readService(box.directory), undefined);
});

test("des fenêtres parties avant la réponse du service ne restent pas comptées et n'accumulent pas de sessions", timeout, async t => {
  const box = sandbox(t), window = box.open();
  await window.link();
  const service = readService(box.directory)!, body = JSON.stringify({ folder: box.project, flags: [], environment: box.environment, envFile: join(box.root, "absent.env") });
  for (let index = 0; index < 20; index++) await new Promise<void>(done => {
    const socket = connect(Number(new URL(service.url).port), "127.0.0.1", () => {
      socket.write(`POST /window HTTP/1.1\r\nHost: ${new URL(service.url).host}\r\nAuthorization: Bearer ${service.token}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, () => { socket.destroy(); done(); });
    });
  });
  await sleep(500);
  const status = (await serviceStatus(service))!;
  assert.equal(status.windows, 1);
  assert.ok(status.sessions.length <= 2, `une session lancée trop tard sert à la fenêtre suivante : ${status.sessions.length}`);
});

test("un journal du service qui refuse les écritures n'arrête ni le service ni ses sessions", timeout, async t => {
  const box = sandbox(t), log = join(box.root, "journal-refuse.log");
  writeFileSync(log, "");
  // Ouvert en lecture seule : chaque ligne est refusée, comme sur un disque plein.
  const refused = openSync(log, "r"), service = spawn(process.execPath, [join(box.root, "service.mjs")],
    { cwd: box.root, env: serviceEnvironment(box.environment), stdio: ["ignore", "ignore", refused] });
  closeSync(refused);
  box.opened.push(service);
  await until(() => readService(box.directory) || service.exitCode !== null, "service publié");
  const window = box.open(), page = await openPage(await window.link());
  assert.equal(await page.turn("retiens la valeur"), "variable posée");
  await window.close();
  await until(async () => (await serviceStatus(readService(box.directory)))?.windows === 0, "fenêtre fermée");
  assert.equal(service.exitCode, null);
  assert.equal((await serviceStatus(readService(box.directory)))!.pid, service.pid);
  assert.equal(readFileSync(log, "utf8"), "");
});
