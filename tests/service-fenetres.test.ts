// Ce que chaque fenêtre trouve et apporte au service d'arrière-plan : session montrée, environnement, version, échecs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { depositEvent } from "../src/event-inbox.ts";
import { sessionLogRoot } from "../src/session-log.ts";
import { Engines } from "../gui/server/launch.ts";
import { readService, serviceStatus, stopSession } from "../gui/server/service-client.ts";
import { startGuiServer } from "../gui/server/static.ts";
import { alive, family, gone, openPage, post, release, running, sandbox, services, timeout, until } from "./fixtures/service.ts";
import type { Extra } from "./fixtures/service.ts";

test("l'environnement d'une fenêtre ne sert qu'à ses sessions, et disparaît avec elle", timeout, async t => {
  const box = sandbox(t), projects = ["a", "b", "c", "d"].map(name => { const path = join(box.root, name); mkdirSync(path); return path; });
  const window = box.open({ cwd: projects[0], env: { ESSAI_SECRET: "secret-a" }, engine: ["--effort", "low"] }), page = await openPage(await window.link());
  await box.open({ cwd: projects[1] }).link();
  const start = (folder: string) => post(page.origin, "/api/start", { launcher: page.access.launcher, folder });
  assert.equal((await start(projects[2]!)).status, 200);
  const received = (folder: string) => box.engines().find(item => item.cwd === folder);
  assert.equal(received(projects[0]!)!.secret, "secret-a");
  assert.equal(received(projects[1]!)!.secret, null, "l'autre fenêtre garde son environnement");
  assert.ok(!received(projects[1]!)!.args.includes("--effort"), "et ses options");
  assert.equal(received(projects[2]!)!.secret, "secret-a", "une session lancée depuis la page suit sa fenêtre");
  assert.ok(received(projects[2]!)!.args.includes("--effort"));
  // La page survit à sa fenêtre le temps de l'essai : elle ne peut plus rien lancer avec l'environnement oublié.
  await window.close();
  assert.equal((await start(projects[3]!)).status, 403);
  assert.equal(received(projects[3]!), undefined);
});

test("rouvrir retrouve la session du dossier ; des options en lancent une autre ; --resume rejoint une session ouverte", timeout, async t => {
  const box = sandbox(t), other = join(box.root, "autre");
  mkdirSync(other);
  const session = async (extra?: Extra) => { const window = box.open(extra), link = new URL(await window.link()); return { window, path: link.pathname, id: link.pathname.split("/")[2]! }; };
  const first = await session();
  await first.window.close();
  const elsewhere = await session({ cwd: other });
  await elsewhere.window.close();
  const again = await session();
  assert.equal(again.id, first.id, "même dossier, même session");
  await again.window.close();
  const last = await session({ chooseFolder: true });
  assert.equal(last.id, first.id, "sans dossier, la dernière session montrée");
  assert.equal((await serviceStatus(readService(box.directory)))!.sessions.length, 2, "aucune session de plus");
  await last.window.close();
  const chosen = await session({ engine: ["--effort", "low"] });
  assert.notEqual(chosen.id, first.id, "des options demandent une nouvelle session");
  const joined = await session({ engine: ["--resume", first.id.slice(0, 8)] });
  assert.equal(joined.id, first.id, "la session est déjà ouverte : elle n'est pas reprise une seconde fois");
  assert.equal((await serviceStatus(readService(box.directory)))!.sessions.length, 3);
});

test("sans projet ni session, la fenêtre s'ouvre sur l'accueil", timeout, async t => {
  const box = sandbox(t), window = box.open({ chooseFolder: true });
  assert.equal(new URL(await window.link()).pathname, "/sessions/new");
  await window.close();
  assert.match(window.output, /with 0 open sessions/, "le moteur d'attente n'est pas une session");
});

test("sans projet, l'accueil s'ouvre toujours sur son propre moteur, même s'il n'est pas le premier du service", timeout, async t => {
  const box = sandbox(t), home = async () => {
    const window = box.open({ chooseFolder: true }), link = await window.link(), page = await openPage(link);
    assert.equal(new URL(link).pathname, "/sessions/new");
    return { window, page };
  };
  const project = await openPage(await box.open().link());
  const beside = await home();
  assert.notEqual(beside.page.access.url, project.access.url, "la seule session est montrée par l'autre fenêtre");
  await beside.window.close();
  writeFileSync(join(box.root, "absent.env"), "ESSAI_CLE=nouvelle\n");
  assert.notEqual((await home()).page.access.url, beside.page.access.url, "le moteur d'attente prend la nouvelle clé");
});

test("un service d'une autre version sans session est remplacé sans question", timeout, async t => {
  const box = sandbox(t), first = box.open({ chooseFolder: true });
  await first.link();
  const service = readService(box.directory)!, rows = family(service.pid);
  await first.close();
  writeFileSync(join(box.root, "version.json"), JSON.stringify(release(box, "v2")));
  const window = box.open({ release: release(box, "v2"), env: { OCTAVE_WINDOW_DIALOGS: "1" } });
  await window.link();
  assert.equal(readService(box.directory)!.release.fingerprint, "v2");
  assert.equal(window.messages.length, 1, "aucune question");
  await gone(rows);
});

test("avec des sessions, un service d'une autre version ne s'arrête que si la personne le choisit", timeout, async t => {
  const box = sandbox(t), page = await openPage(await box.open().link()), service = readService(box.directory)!;
  await page.send("attends la fermeture");
  await until(() => running(box), "tour en cours");
  writeFileSync(join(box.root, "version.json"), JSON.stringify(release(box, "v2")));
  const later = (dialogs = true) => box.open({ release: release(box, "v2"), env: dialogs ? { OCTAVE_WINDOW_DIALOGS: "1" } : {} });
  const answer = async (choice: string) => {
    const window = later(), question = await window.message("outdated");
    assert.deepEqual(question, { type: "outdated", sessions: 1, running: 1, windows: question.windows });
    window.child.send({ type: "answer", choice });
    return window;
  };
  const old = later(false);
  await old.link();
  assert.match(old.output, /still runs a previous version/, "une app qui ne sait pas poser la question garde l'ancien service");
  await old.close();
  await until(async () => (await serviceStatus(service))!.sessions.length === 2, "la fenêtre sans question a sa session");
  await stopSession(service, (await serviceStatus(service))!.sessions.find(item => item.id !== page.session)!.id!, false);

  assert.equal(await (await answer("cancel")).exited, 0);
  assert.equal(await running(box), true, "annuler ne touche à rien");
  const kept = await answer("keep");
  await kept.link();
  assert.equal(readService(box.directory)!.instance, service.instance);
  await kept.close();
  await stopSession(service, (await serviceStatus(service))!.sessions.find(item => item.id !== page.session)!.id!, false);

  const rows = family(service.pid), fresh = await answer("restart");
  const restored = await openPage(await fresh.link());
  assert.equal(restored.session, page.session);
  const journal = await post(restored.origin, "/api/journal", { launcher: restored.access.launcher, session: restored.session });
  assert.equal(journal.status, 200);
  assert.equal(JSON.parse(journal.body).continuation, undefined, "le dernier tour interrompu exige une reprise explicite");
  assert.equal(readService(box.directory)!.release.fingerprint, "v2");
  await gone(rows);
});

test("après accord, seul le dernier fil revient ; deux fenêtres ne peuvent enchaîner deux fois le premier envoi", timeout, async t => {
  const box = sandbox(t), first = await openPage(await box.open().link()), second = await openPage(await box.open().link());
  await first.turn("retiens la valeur");
  await second.turn("hors du fil choisi");
  // Retour au premier fil après consultation de l'autre ; une lecture tardive ne change pas ce choix.
  const show = (session: string) => post(first.origin, "/api/view", { launcher: first.access.launcher, session });
  assert.equal((await show(second.session)).status, 200);
  assert.equal((await show(first.session)).status, 200);
  assert.equal((await post(first.origin, "/api/journal", { launcher: first.access.launcher, session: second.session })).status, 200);
  const version = release(box, "v2");
  writeFileSync(join(box.root, "version.json"), JSON.stringify(version));
  const next = box.open({ release: version, env: { OCTAVE_WINDOW_DIALOGS: "1" } });
  assert.equal((await next.message("outdated")).sessions, 2);
  next.child.send({ type: "answer", choice: "restart" });
  const view = await openPage(await next.link());
  assert.equal(view.session, first.session);
  const status = () => serviceStatus(readService(box.directory));
  assert.deepEqual((await status())!.sessions.map(item => item.waiting), [true]);
  const read = async () => JSON.parse((await post(view.origin, "/api/journal", { launcher: view.access.launcher, session: view.session })).body);
  const { continuation } = await read();
  assert.match(continuation, /^[1-9]\d*$/);
  assert.equal((await read()).continuation, continuation);
  assert.equal(box.engines().filter(engine => engine.args.includes("--resume")).length, 0);
  const beside = await openPage(await box.open({ release: version, chooseFolder: true }).link());
  const resume = (launcher: string, generation: string) => post(view.origin, "/api/start", { launcher, folder: box.project, resume: first.session, continuation: generation });
  assert.equal((await resume(view.access.launcher, continuation + "0")).status, 422, "génération périmée");
  const replies = await Promise.all([resume(view.access.launcher, continuation), resume(beside.access.launcher, continuation)]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 422], replies.filter(reply => reply.status !== 200).map(reply => reply.body).join("; "));
  const live = await openPage(JSON.parse(replies.find(reply => reply.status === 200)!.body).link);
  assert.equal(await live.turn("relis la valeur"), "la variable vaut 42");
  // Une mise à jour intégrée peut repartir du dossier initial de la fenêtre, différent du projet affiché.
  const joined = box.open({ cwd: box.root, release: version, env: { OCTAVE_RESTART_VIEW: first.session } });
  assert.equal((await openPage(await joined.link())).session, live.session, "un moteur vivant est rejoint");
  assert.equal(box.engines().filter(engine => engine.args.includes("--resume")).length, 1);
  assert.equal((await status())!.sessions.filter(item => !item.waiting).length, 1);
});

test("abandonner une reprise manuelle du journal avant la connexion ne lance aucun réveil échu", timeout, async t => {
  const box = sandbox(t), first = await openPage(await box.open().link());
  await first.turn("retiens la valeur");
  await stopSession(readService(box.directory)!, first.session, false);
  const directory = join(sessionLogRoot(box.project, box.environment), first.session);
  depositEvent(directory, { schemaVersion: 1, id: "due", source: "test", at: "2026-01-01T00:00:00Z", text: "Rappel", ifActive: "hold", ifIdle: "wake" });
  const view = await openPage(await box.open({ chooseFolder: true }).link());
  const review = () => post(view.origin, "/api/start", { launcher: view.access.launcher, folder: box.project, resume: first.session, continuation: "review" });
  // La page s'en va sans utiliser son lien, puis revient après un passage de l'horloge.
  assert.equal((await review()).status, 200);
  await sleep(1200);
  const live = await openPage(JSON.parse((await review()).body).link);
  const turns = () => live.texts().map(row => JSON.parse(row)).filter(event => event.type === "turn_started");
  assert.equal(turns().length, 0);
  assert.equal(await live.turn("relis la valeur"), "la variable vaut 42");
  await until(() => turns().length === 2, "réveil après la demande");
  assert.equal(turns()[1].data.origin, "event");
  assert.equal(box.engines().filter(engine => engine.args.includes("--resume")).length, 1);
});

test("la fenêtre peut lire l'état du service et l'arrêter ; une fenêtre qui n'a pas pu s'afficher ne le laisse pas derrière elle", timeout, async t => {
  const box = sandbox(t), window = box.open(), page = await openPage(await window.link()), service = readService(box.directory)!;
  window.child.send({ type: "status" });
  const status = await window.message("status");
  assert.deepEqual(status, { type: "status", pid: service.pid, startedAt: service.startedAt, windows: 1, sessions: [{ id: page.session, folder: box.project, running: false }] });
  // Service déjà là avant elle : une fenêtre qui échoue ne l'arrête pas.
  const failed = box.open();
  await failed.link();
  failed.child.send({ type: "unreachable" });
  await failed.exited;
  assert.ok(await serviceStatus(service));
  const rows = family(service.pid);
  window.child.send({ type: "stop" });
  assert.equal(await window.exited, 0, window.output);
  await gone(rows);

  const alone = box.open();
  await alone.link();
  const started = family(readService(box.directory)!.pid);
  alone.child.send({ type: "unreachable" });
  await alone.exited;
  await gone(started);
});

test("un moteur qui refuse de démarrer l'explique, sans laisser un service vide", timeout, async t => {
  const box = sandbox(t), window = box.open({ engine: ["--model", "inconnu/modele"] });
  assert.equal(await window.exited, 1);
  assert.match(window.output, /\[error\]/);
  assert.equal(window.output.match(/\[error\]/g)!.length, 1, `l'erreur n'est dite qu'une fois : ${window.output}`);
  await until(() => services(box).length === 0, "service arrêté");
});

test("une fenêtre restée ouverte sur une session arrêtée n'atteint jamais le projet d'une autre", timeout, async t => {
  const box = sandbox(t), other = join(box.root, "autre");
  mkdirSync(other);
  writeFileSync(join(other, "b.txt"), "contenu du second projet");
  const page = await openPage(await box.open().link()), service = readService(box.directory)!;
  const list = () => post(page.origin, "/api/project", { launcher: page.access.launcher, op: "list", path: "" });
  assert.equal((await list()).status, 200);
  await stopSession(service, page.session, false);
  const window = box.open({ cwd: other }), second = await openPage(await window.link());
  const { status, body } = await list();
  assert.equal(status, 404, body);
  assert.ok(!body.includes("b.txt"));
  await window.close();
  assert.equal((await openPage(await box.open({ cwd: other }).link())).session, second.session, "la seconde fenêtre retrouve la sienne");
});

test("une session en train de se fermer n'est plus proposée ; la reprendre attend sa sauvegarde", timeout, async t => {
  const box = sandbox(t), window = box.open(), page = await openPage(await window.link()), service = readService(box.directory)!;
  await page.turn("retiens la valeur");
  page.socket.terminate();
  await window.close();
  const { pid } = (await serviceStatus(service))!.sessions[0]!;
  process.kill(pid, "SIGSTOP");
  t.after(() => { if (alive(pid)) process.kill(pid, "SIGKILL"); });
  const closing = stopSession(service, page.session, false);
  await until(async () => (await serviceStatus(service))!.sessions.some(item => item.id === page.session && item.closing), "fermeture demandée");
  const other = await openPage(await box.open().link());
  assert.notEqual(other.session, page.session, "la fenêtre ne rejoint pas un moteur qui s'en va");
  // Deux fenêtres demandent la même reprise, l'une par le début de l'identifiant : un seul moteur doit la faire.
  const resuming = [box.open({ engine: ["--resume", page.session.slice(0, 8)] }), box.open({ engine: ["--resume", page.session.slice(0, 8)] })];
  await until(async () => (await serviceStatus(service))!.windows === 3 && resuming.every(item => /still being saved/.test(item.output)), "reprises en attente");
  process.kill(pid, "SIGCONT");
  await closing;
  const [first, second] = await Promise.all(resuming.map(async item => new URL(await item.link()).pathname));
  assert.equal(first, second);
  assert.ok(![page.session, other.session].some(id => first!.includes(id)), "reprise dans un nouveau moteur");
  assert.equal((await serviceStatus(service))!.sessions.length, 2);
});

test("une fenêtre partie en attendant sa reprise ne lance aucun moteur", timeout, async t => {
  const box = sandbox(t), window = box.open(), page = await openPage(await window.link()), service = readService(box.directory)!;
  await page.turn("retiens la valeur");
  page.socket.terminate();
  await window.close();
  const { pid } = (await serviceStatus(service))!.sessions[0]!;
  process.kill(pid, "SIGSTOP");
  t.after(() => { if (alive(pid)) process.kill(pid, "SIGKILL"); });
  const closing = stopSession(service, page.session, false);
  await until(async () => (await serviceStatus(service))!.sessions[0]?.closing, "fermeture demandée");
  const left = box.open({ engine: ["--resume", page.session] });
  await until(() => /still being saved/.test(left.output), "reprise en attente");
  await left.close();
  await until(async () => (await serviceStatus(service))!.windows === 0, "fenêtre oubliée");
  process.kill(pid, "SIGCONT");
  await closing;
  // Un autre lancement suit : à sa réponse, celui de la fenêtre partie aurait déjà commencé.
  await openPage(await box.open({ engine: ["--effort", "low"] }).link());
  assert.equal((await serviceStatus(service))!.sessions.length, 1);
});

test("l'accord donné pour arrêter ne vaut pas pour un tour commencé depuis", timeout, async t => {
  const box = sandbox(t), window = box.open(), page = await openPage(await window.link()), service = readService(box.directory)!;
  window.child.send({ type: "status" });
  assert.equal("confirm" in await window.message("status"), false);
  await page.send("attends la fermeture");
  await until(() => running(box), "tour en cours");
  window.messages.length = 0;
  window.child.send({ type: "stop" });
  const asked = await window.message("status");
  assert.equal(asked.confirm, true, "la question revient, avec le tour en cours");
  assert.deepEqual((asked.sessions as { running: boolean }[]).map(item => item.running), [true]);
  assert.equal((await serviceStatus(service))!.stopping, false);
  window.child.send({ type: "stop" });
  assert.equal(await window.exited, 0, window.output);
});

test("après une mise à jour, un tour commencé pendant la question la fait revenir", timeout, async t => {
  const box = sandbox(t), page = await openPage(await box.open().link()), other = await openPage(await box.open().link());
  const service = readService(box.directory)!, turns = async () => (await serviceStatus(service))!.sessions.filter(item => item.running).length;
  await page.send("attends la fermeture");
  await until(async () => await turns() === 1, "premier tour");
  const later = box.open({ release: release(box, "v2"), env: { OCTAVE_WINDOW_DIALOGS: "1" } });
  assert.equal((await later.message("outdated")).running, 1);
  await other.send("attends la fermeture");
  await until(async () => await turns() === 2, "second tour");
  later.messages.length = 0;
  later.child.send({ type: "answer", choice: "restart" });
  assert.equal((await later.message("outdated")).running, 2, "l'accord ne valait que pour le premier");
  assert.equal(await turns(), 2);
});

test("des clés changées servent à la réouverture : une session vierge est remplacée, une autre le dit et reste", timeout, async t => {
  const box = sandbox(t), keys = join(box.root, "absent.env"), session = async (engine: string[] = []) => {
    const window = box.open({ engine }), page = await openPage(await window.link());
    return { window, page, close: async () => { page.socket.terminate(); await window.close(); } };
  };
  const first = await session();
  await first.close();
  writeFileSync(keys, "ESSAI_CLE=nouvelle\n");
  const second = await session();
  assert.notEqual(second.page.session, first.page.session, "la session vierge gardait l'ancienne clé");
  await until(async () => (await serviceStatus(readService(box.directory)))!.sessions.length === 1, "ancienne session fermée");
  assert.doesNotMatch(second.window.output, /keeps the keys/);
  await second.page.turn("retiens la valeur");
  await second.close();
  writeFileSync(keys, "ESSAI_CLE=encore une autre\n");
  const third = await session();
  assert.equal(third.page.session, second.page.session, "une session qui a servi reste");
  assert.match(third.window.output, /This session keeps the keys and settings it started with/);
  assert.doesNotMatch(third.window.output + readFileSync(join(box.directory, "service.log"), "utf8"), /encore une autre/);
  await third.close();
  await stopSession(readService(box.directory)!, third.page.session, false);
  const resumed = await session(["--resume", third.page.session]);
  await resumed.close();
  writeFileSync(keys, "ESSAI_CLE=la dernière\n");
  assert.equal((await session()).page.session, resumed.page.session, "une reprise pas encore utilisée n'est pas perdue");
});

test("les pages d'une fenêtre n'épuisent pas les droits d'une autre, et les perdent à sa fermeture", async t => {
  const box = sandbox(t), engine = { url: "ws://127.0.0.1:9/", token: "0".repeat(64), id: "principal" };
  const server = await startGuiServer({ root: join(box.root, "page"), engine: () => engine, supervisor: { home: async () => ({}), start: async () => "principal", journal: async () => ({}) } });
  t.after(() => server.close());
  const load = async (window: string) => JSON.parse((await post(server.origins[0]!, "/api/session", { key: server.mintLink("principal", undefined, window).split("#cle=")[1] })).body).launcher as string;
  const home = async (launcher: string) => (await post(server.origins[0]!, "/api/home", { launcher })).status;
  const first = await load("w1"), second = await load("w2");
  for (let index = 0; index < 64; index++) await load("w2");
  assert.deepEqual([await home(first), await home(second)], [200, 403], "la limite vaut par fenêtre");
  server.forgetWindow("w1");
  assert.equal(await home(first), 403);
});

test("le choix de dossier s'ouvre sur l'écran de la fenêtre qui le demande, pas sur celui du service", async t => {
  const box = sandbox(t), seen: (NodeJS.ProcessEnv | undefined)[] = [];
  const engines = new Engines({ origins: [], settings: join(box.root, "auth"), envFile: join(box.root, "absent.env"),
    picker: { pick: async (_start, _signal, environment) => { seen.push(environment); return undefined; }, close() {} } });
  engines.addWindow("w1", { environment: { DISPLAY: ":7", ESSAI_SECRET: "secret-a" }, envFile: "/absent", flags: [] });
  await engines.pickFolder("principal", undefined, "w1");
  assert.equal(seen[0]!.DISPLAY, ":7");
  assert.equal(seen[0]!.ESSAI_SECRET, undefined, "seulement l'écran");
  assert.equal(seen[0]!.PATH, process.env.PATH);
  engines.addWindow("w2", { environment: {}, envFile: "/absent", flags: [] });
  await engines.pickFolder("principal", undefined, "w2");
  assert.equal("DISPLAY" in seen[1]!, false);
});
