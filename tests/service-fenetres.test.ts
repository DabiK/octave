// Ce que chaque fenêtre trouve et apporte au service d'arrière-plan : session montrée, environnement, version, échecs.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readService, serviceStatus, stopSession } from "../gui/server/service-client.ts";
import { family, gone, openPage, post, release, running, sandbox, services, timeout, until } from "./fixtures/service.ts";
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
  const late = await start(projects[3]!);
  assert.equal(received(projects[3]!), undefined, "sans le modèle simulé de la fenêtre, le moteur n'a rien reçu d'elle");
  assert.ok(!late.body.includes("secret-a"));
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
  await fresh.link();
  assert.equal(readService(box.directory)!.release.fingerprint, "v2");
  await gone(rows);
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
