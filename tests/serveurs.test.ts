// Serveurs de la personne et déplacement depuis l'app : la même liaison que `octave move`, sans terminal pour répondre à ssh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { readJournalIn } from "../gui/server/home.ts";
import { readService, serviceStatus, stopService, stopSession } from "../gui/server/service-client.ts";
import { Servers, sshAliases, stepScript } from "../gui/server/servers.ts";
import type { ServersOptions, TerminalScript } from "../gui/server/servers.ts";
import type { MoveView, ServerCheck, ServerReply, ServerRequest } from "../gui/server-contract.ts";
import { checkServer, readFacts, setupSteps } from "../src/move/check.ts";
import type { ServerFacts } from "../src/move/check.ts";
import { PROTOCOL } from "../src/move/receive.ts";
import { REPLY, connectionProblem } from "../src/move/ssh.ts";
import { loadResume } from "../src/session-resume.ts";
import { limit, saved, server, sessions, simple } from "./fixtures/serveur.ts";
import { alive, openPage, post, sandbox, until } from "./fixtures/service.ts";

const MODEL = "openai/gpt-4.1-mini";
const facts = (change: Partial<ServerFacts> = {}): ServerFacts => ({ user: "octave", root: false, system: "Ubuntu 24.04 LTS", systemd: true, apt: true,
  tools: { git: "git version 2.43.0", node: "v24.13.0", uv: "uv 0.9.0" }, octave: true, moves: true, linger: true, boot: true, account: false, accountOctave: false,
  hello: { protocol: PROTOCOL, model: true }, ...change });
const step = (id: string, change: Partial<ServerFacts>, admin?: string) => setupSteps("vps", facts(change), MODEL, admin).find(item => item.id === id)!;

/** Les serveurs, comme le service les tient, avec un terminal qui ne s'ouvre pas. */
function servers(t: TestContext, box: { home: string; project: string }, more: Partial<ServersOptions> = {}) {
  const scripts: TerminalScript[] = [], settings = join(box.home, "reglages");
  const held = new Servers({ settings, service: join(box.home, ".harness/service"), home: box.home, model: () => MODEL, environment: () => process.env, open: () => false,
    locate: async id => ({ id, folder: box.project, environment: { PATH: process.env.PATH, HOME: process.env.HOME } }), terminal: async script => { scripts.push(script); }, ...more });
  t.after(() => held.close());
  /** Attend une phase. Une autre fin échoue aussitôt, avec sa raison. */
  const wait = async <P extends MoveView["phase"]>(id: string, phase: P) => {
    let view!: MoveView;
    await until(async () => { ({ move: view } = await held.request({ action: "progress", move: id })); return view.phase !== "working"; }, phase);
    assert.equal(view.phase, phase, JSON.stringify(view));
    return view as Extract<MoveView, { phase: P }>;
  };
  return { held, settings, scripts, wait };
}

test("chaque étape de l'installation dit son état et la commande qui l'avance", () => {
  assert.deepEqual(setupSteps("vps", facts(), MODEL).map(({ id, state, command }) => [id, state, command]),
    ["connect", "account", "tools", "octave", "boot", "model"].map(id => [id, "done", undefined]));

  const bare = { octave: false, moves: false, hello: undefined, linger: false, boot: false, tools: {} };
  assert.match(step("tools", bare).detail, /^Missing: Git, Node\.js 24 or later and uv\. Run this from an administrator account/);
  assert.match(step("tools", bare).command!, /sudo apt-get install -y git && curl .*setup_24\.x \| sudo bash - && sudo apt-get install -y nodejs && curl .*uv\/install\.sh \| sh$/);
  assert.equal(step("tools", { ...bare, apt: false }).command, undefined, "sans apt, aucune commande devinée");
  assert.match(step("tools", { ...bare, tools: { git: "git version 2", node: "v20.1.0", uv: "uv 0.9" } }).detail, /^Missing: Node\.js 24 or later\./);
  assert.match(step("octave", bare).command!, /^git clone https:\/\/github\.com\/DabiK\/octave\.git ~\/octave && .*install\.sh --skip-desktop/);
  assert.deepEqual([step("boot", bare).state, step("model", bare).state], ["later", "later"]);
  // Un accès root connu au même serveur sert aux commandes d'administrateur, sans sudo.
  assert.deepEqual([step("tools", bare, "root@vps").on, /sudo/.test(step("tools", bare, "root@vps").command!)], ["root@vps", false]);
  assert.deepEqual([step("boot", { boot: false, linger: false }).command, step("boot", { boot: false, linger: false }, "vps-root").on], ["sudo loginctl enable-linger octave", "vps-root"]);
  assert.equal(step("boot", { boot: false }).command, "octave service enable");

  const root = { ...bare, root: true, user: "root" };
  assert.match(step("account", root).command!, /^useradd --create-home .*octave .*authorized_keys/);
  assert.deepEqual([step("account", { ...root, account: true }).use, step("account", { ...root, account: true }).command], ["octave@vps", undefined]);
  assert.deepEqual([step("octave", root).state, step("octave", root).command], ["later", undefined], "Octave s'installe depuis son compte");
  assert.equal(step("account", { root: true, user: "root" }).state, "optional", "un Octave déjà installé pour root n'est pas refusé");

  assert.deepEqual([step("octave", { moves: false, hello: undefined }).command, step("octave", { hello: { protocol: PROTOCOL - 1, model: true } }).command], ["octave update", "octave update"]);
  const newer = step("octave", { hello: { protocol: PROTOCOL + 1, model: true } });
  assert.deepEqual([newer.command, newer.local], ["octave update", true], "un serveur plus récent : c'est ici qu'il faut mettre à jour");
  assert.deepEqual([step("model", { hello: { protocol: PROTOCOL, model: false } }).state, step("model", { hello: { protocol: PROTOCOL, model: false } }).command], ["optional", "octave"]);
});

test("ce que le serveur imprime autour des réponses n'est pas pris pour un état", () => {
  const read = readFacts("Bienvenue octave=yes\noctave-check:user=moi\noctave-check:uid=1000\noctave-check:system=Ubuntu = 24\noctave-check:git=git version 2.43.0\noctave-check:octave=peut-être\n");
  assert.deepEqual([read.user, read.root, read.system, read.tools, read.octave], ["moi", false, "Ubuntu = 24", { git: "git version 2.43.0" }, false]);
});

test("un refus de ssh devient une phrase qui dit quoi faire", () => {
  for (const [log, expected] of [["Host key verification failed.", /never connected to vps\. Connect once in a terminal/], ["me@vps: Permission denied (publickey).", /refused your SSH key.*ssh-add/],
    ["@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.", /someone may be intercepting/], ["ssh: Could not resolve hostname vps", /No server is called vps/],
    ["ssh: connect to host vps port 22: Operation timed out", /does not answer over SSH/], ["kex: panne", /Could not connect to vps: kex: panne/], ["", /Could not connect to vps\.$/]] as const) assert.match(connectionProblem("vps", log), expected);
});

test("les raccourcis de ~/.ssh/config sont proposés, sans motifs, forges ni adresses", t => {
  const home = mkdtempSync(join(tmpdir(), "octave-alias-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.deepEqual(sshAliases(home), []);
  mkdirSync(join(home, ".ssh/conf.d"), { recursive: true });
  writeFileSync(join(home, ".ssh/config"), `Include conf.d/*\nHost vps "maison"\n  HostName 203.0.113.7\n  User secret\nHost *\n  ForwardAgent no\nhost=egal\nHost github.com !vps -oProxyCommand=x vps\nInclude config\n`);
  writeFileSync(join(home, ".ssh/conf.d/travail"), "Host bureau\n");
  assert.deepEqual(sshAliases(home), ["bureau", "vps", "maison", "egal"]);
});

test("la vérification lit un serveur sans rien y changer, et dit s'il peut recevoir une session", limit, async t => {
  const box = server(t), check = (host = "serveur") => checkServer(host, MODEL, { unattended: true }), of = (result: ServerCheck, id: string) => result.steps.find(item => item.id === id)!;
  const good = await check();
  assert.equal(good.ready, true);
  assert.deepEqual([of(good, "connect").state, of(good, "octave").state, of(good, "model").state], ["done", "done", "optional"]);
  assert.deepEqual([box.received(), box.steps()], [[], ["hello"]]);

  box.install(`#!/bin/sh\n[ "$1" = --help ] && { echo "octave move"; exit; }\ncat >/dev/null\necho '${REPLY}{"ok":{"protocol":1}}'\n`);
  const old = await check();
  assert.deepEqual([old.ready, of(old, "octave").state, of(old, "octave").command], [false, "todo", "octave update"]);
  unlinkSync(join(box.remote, ".local/bin/octave"));
  assert.equal((await check()).ready, false);

  const unknown = await check("inconnu");
  assert.deepEqual([unknown.ready, of(unknown, "connect").state, of(unknown, "connect").command, of(unknown, "connect").local, of(unknown, "octave").state], [false, "todo", "ssh inconnu", true, "later"]);
  assert.match(of(unknown, "connect").detail, /No server is called inconnu/);
  await assert.rejects(check("-oProxyCommand=touch"), /is not an SSH host/);
});

test("l'app montre le plan, envoie les fichiers choisis, puis ouvre la session là-bas", { ...limit, timeout: 120_000 }, async t => {
  const box = await simple(t), { held, settings, scripts, wait } = servers(t, box);
  writeFileSync(join(box.project, "secret.txt"), "à garder\n"); writeFileSync(join(box.project, ".env"), "CLE=1\n");
  writeFileSync(join(box.project, ".git/info/exclude"), "config/\n"); mkdirSync(join(box.project, "config")); writeFileSync(join(box.project, "config/prod.pem"), "clé\n");
  assert.deepEqual((await held.request({ action: "state" })).servers, []);
  assert.equal((await held.request({ action: "check", host: " serveur " })).check.ready, true);
  assert.deepEqual((await held.request({ action: "state" })).servers.map(({ host, ready }) => ({ host, ready })), [{ host: "serveur", ready: true }]);
  assert.equal(statSync(join(settings, "serveurs.json")).mode & 0o777, 0o600);
  // Un nom jamais joint n'entre pas dans la liste.
  await held.request({ action: "check", host: "inconnu" });
  assert.equal((await held.request({ action: "state" })).servers.length, 1);

  const { move } = await held.request({ action: "move", session: box.id, host: "serveur" });
  const review = await wait(move.id, "review");
  assert.deepEqual([review.plan.session, review.plan.title, review.plan.folder, review.plan.left], [box.id, "Retiens le compteur", "~/projet", [{ path: ".env", secret: true }, { path: "config/", secret: false }, { path: "secret.txt", secret: false }]]);
  assert.deepEqual(review.plan.goes.map(row => row.name), ["Conversation", "Python", "Code"]);
  assert.deepEqual(box.received(), [], "rien ne part avant l'accord");
  await assert.rejects(held.request({ action: "move", session: crypto.randomUUID(), host: "serveur" }), /Another session is being moved to serveur/);

  // Un ajout refusé se lit dans la réponse même : la fenêtre redonne aussitôt le choix.
  const refused = (await held.request({ action: "confirm", move: move.id, include: ["../dehors"] })).move;
  assert.match(refused.phase === "review" && refused.problem || "", /is not inside the project/);
  // Un dossier ne part pas sur son seul nom : le plan revient avec ce qu'il contient.
  const again = (await held.request({ action: "confirm", move: move.id, include: ["config/"] })).move;
  assert.equal(again.phase, "review");
  if (again.phase === "review") {
    assert.match(again.plan.goes.find(row => row.name === "Changes")!.text, /config\/prod\.pem/);
    assert.match(again.plan.notices[0]!, /^Now includes config\/\. Check what goes/);
    assert.deepEqual(again.plan.left.map(item => item.path), [".env", "secret.txt"]);
  }
  assert.deepEqual(box.received(), []);
  // Une autre fenêtre répond encore à la première revue, sans avoir vu le contenu du dossier.
  await assert.rejects(held.request({ action: "confirm", move: move.id, revision: review.revision, include: [] }), /review changed/);
  await held.request({ action: "confirm", move: move.id, revision: again.revision, include: [".env"] });
  const done = await wait(move.id, "done");
  const there = join(box.remote, "projet");
  assert.deepEqual([".env", "config/prod.pem", "secret.txt"].map(name => existsSync(join(there, name))), [true, true, false]);
  assert.equal((await loadResume(sessions(there), there, box.id, undefined, true)).transcript.sessionId, box.id);

  assert.match(done.command, new RegExp(`^ssh -t serveur 'cd ${there} && ${box.remote}/.local/bin/octave --resume ${box.id.slice(0, 8)} --here'$`));
  await held.request({ action: "terminal", session: box.id });
  assert.deepEqual(scripts, [{ shown: done.command, run: done.command }]);
  // Le journal relu ici garde la même commande.
  const { moved } = await readJournalIn(sessions(box.project), box.id);
  assert.deepEqual([moved?.host, moved?.command], ["serveur", done.command]);
});

test("refuser, annuler ou perdre la liaison ne laisse rien sur le serveur et garde la session ici", { ...limit, timeout: 120_000 }, async t => {
  const box = await simple(t), { held, wait } = servers(t, box), start = async () => (await held.request({ action: "move", session: box.id, host: "serveur" })).move.id;
  let id = await start();
  await wait(id, "review");
  const refused = (await held.request({ action: "cancel", move: id })).move;
  assert.deepEqual([refused.phase, "closed" in refused && refused.closed], ["cancelled", false]);

  id = await start();
  await wait(id, "review");
  box.fail("avant", "session");
  await held.request({ action: "confirm", move: id, include: [] });
  const failed = await wait(id, "failed");
  assert.match(failed.reason, /connection to serveur was lost/);
  assert.equal(failed.unsure, undefined);
  // Le résultat attend qu'une page le lise, puis plus aucune ne le montre.
  assert.equal((await held.request({ action: "state" })).move?.id, id);
  await held.request({ action: "dismiss", move: id });
  assert.equal((await held.request({ action: "state" })).move, undefined);
  // Une seconde fenêtre qui le suivait encore lit sa fin, et non une fausse alerte.
  assert.equal((await held.request({ action: "progress", move: id })).move.phase, "failed");

  // Pendant la copie privée, l’annulation ne tente pas d’effacer un staging qui n’existe pas encore.
  id = await start();
  await wait(id, "review");
  await held.request({ action: "confirm", move: id, include: [] });
  const early = (await held.request({ action: "cancel", move: id })).move;
  assert.equal(early.phase, "cancelled");
  assert.equal("reason" in early && early.reason, "Nothing was moved.");

  // Annulé pendant l'envoi, sans liaison pour nettoyer : ce qui peut rester là-bas est dit.
  id = await start();
  await wait(id, "review");
  await assert.rejects(held.request({ action: "dismiss", move: id }), /still running/);
  box.fail("attente", "open");
  await held.request({ action: "confirm", move: id, include: [] });
  await until(() => !existsSync(join(box.parent, "panne")), "ouverture distante en attente");
  box.fail("avant", "abort");
  const cancelled = (await held.request({ action: "cancel", move: id })).move;
  assert.equal(cancelled.phase, "cancelled");
  assert.match("reason" in cancelled ? cancelled.reason : "", /^Nothing was moved\. A temporary folder may remain on serveur: /);

  id = await start();
  await wait(id, "review");
  await held.close();
  await assert.rejects(held.request({ action: "state" }), /shutting down/);
  assert.equal((await held.request({ action: "progress", move: id })).move.phase, "cancelled", "la page lit que rien n'est parti");
  assert.deepEqual(box.received(), []);
  assert.equal((await loadResume(sessions(box.project), box.project, box.id)).transcript.sessionId, box.id);
  assert.equal((await readJournalIn(sessions(box.project), box.id)).moved, undefined);
});

test("une revue que plus aucune page ne lit rend la session", { ...limit, timeout: 120_000 }, async t => {
  const box = await simple(t), { held, wait } = servers(t, box, { unreadMs: 1500 });
  const { move } = await held.request({ action: "move", session: box.id, host: "serveur" });
  await wait(move.id, "review");
  // Lue, elle attend aussi longtemps que la personne.
  for (const until = Date.now() + 3000; Date.now() < until; await new Promise(done => setTimeout(done, 100))) assert.equal((await held.request({ action: "progress", move: move.id })).move.phase, "review");
  await new Promise(done => setTimeout(done, 3000));
  const { move: left } = await held.request({ action: "state" });
  assert.match(left?.phase === "cancelled" ? left.reason : "", /no window answered/);
  await saved(box.project, "compteur += 1", "Ici tout va bien.", { id: box.id });
});

/** Une session de la page dont l'envoi traîne sur le serveur. */
async function sending(t: TestContext) {
  const box = server(t), open = sandbox(t), page = await openPage(await open.open().link());
  assert.equal(await page.turn("retiens"), "variable posée");
  const ask = async <R extends ServerRequest>(request: R) => JSON.parse((await post(page.origin, "/api/servers", { launcher: page.access.launcher, ...request })).body) as ServerReply<R["action"]>;
  const send = async () => {
    const { move } = await ask({ action: "move", session: page.session, host: "serveur" });
    await until(async () => (await ask({ action: "progress", move: move.id })).move.phase === "review", "revue");
    box.fail("lent", "open", 60);
    await ask({ action: "confirm", move: move.id, include: [] });
    await until(() => box.steps().at(-1) === "open", "envoi commencé");
  };
  return { box, open, page, send };
}

test("arrêter le service sauvegarde les autres sessions sans attendre un serveur muet, et kill ne l'attend pas longtemps", { ...limit, timeout: 120_000 }, async t => {
  const { box, open, page, send } = await sending(t), other = await openPage(await open.open({ engine: ["--effort", "low"] }).link());
  assert.notEqual(other.session, page.session);
  assert.equal(await other.turn("retiens"), "variable posée");
  await send();
  box.fail("lent", "abort", 60);
  const service = readService(open.directory)!, began = Date.now(), stopped = stopService(open.directory, service, { force: true, timeoutMs: 60_000 });
  await until(async () => (await serviceStatus(service))?.sessions.length === 0, "l'autre session est sauvegardée et fermée");
  assert.ok(readService(open.directory), "le service attend encore le nettoyage du serveur");
  await stopService(open.directory, service, { kill: true, timeoutMs: 20_000 });
  assert.equal(await stopped, true);
  await until(() => !alive(service.pid), "aucun processus ne reste", 5000);
  assert.ok(Date.now() - began < 50_000, "sans attendre le serveur");
});

test("kill pendant un envoi ferme quand même la connexion au serveur", { ...limit, timeout: 120_000 }, async t => {
  const { box, open, send } = await sending(t);
  await send();
  box.fail("avant", "abort");
  const service = readService(open.directory)!;
  assert.equal(await stopService(open.directory, service, { kill: true, timeoutMs: 20_000 }), true);
  await until(() => !alive(service.pid), "aucun processus ne reste", 5000);
  assert.equal(box.closed(), true);
});

test("le terminal ne lance que l'étape écrite par le service, à l'identique jusqu'au serveur", limit, async t => {
  const box = server(t), { held, scripts } = servers(t, box);
  await assert.rejects(held.request({ action: "terminal", host: "serveur", step: "octave" }), /Check this server again first/);
  unlinkSync(join(box.remote, ".local/bin/octave"));
  await held.request({ action: "check", host: "serveur" });
  // Ce que la page ajoute à sa demande ne compte pas.
  await held.request({ action: "terminal", host: "serveur", step: "octave", command: "touch pirate" } as ServerRequest);
  assert.match(scripts[0]!.run, /^ssh -t serveur /);
  assert.doesNotMatch(scripts[0]!.run, /pirate/);
  await assert.rejects(held.request({ action: "terminal", host: "serveur", step: "boot" }), /Check this server again first/);

  // Deux échappements, celui d'ici puis celui de ssh : la commande arrive intacte.
  const { run } = stepScript("serveur", { id: "tools", state: "todo", detail: "", command: `printf '%s' "$HOME" > 'deux mots' && echo l\\'été >> 'deux mots'; exit` }), bin = join(box.parent, "bin");
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nshift 2\ncd ${JSON.stringify(box.remote)}\nexec env -i HOME=${JSON.stringify(box.remote)} PATH=/usr/bin:/bin sh -c "$1"\n`); chmodSync(join(bin, "ssh"), 0o755);
  execFileSync("/bin/sh", ["-c", run], { env: process.env, stdio: ["ignore", "ignore", "inherit"] });
  assert.equal(readFileSync(join(box.remote, "deux mots"), "utf8"), `${box.remote}l'été\n`);
});

test("depuis la page, une session ouverte est fermée par son service, déplacée, et ne l'est jamais deux fois", { ...limit, timeout: 120_000 }, async t => {
  const box = server(t), open = sandbox(t), page = await openPage(await open.open().link());
  const ask = async <R extends ServerRequest>(request: R): Promise<ServerReply<R["action"]>> => {
    const reply = await post(page.origin, "/api/servers", { launcher: page.access.launcher, ...request });
    assert.equal(reply.status, 200, reply.body);
    return JSON.parse(reply.body) as ServerReply<R["action"]>;
  };
  assert.equal((await post(page.origin, "/api/servers", { launcher: "faux", action: "state" })).status, 403);
  assert.equal(await page.turn("retiens"), "variable posée");
  const { move } = await ask({ action: "move", session: page.session, host: "serveur" });
  let view!: MoveView;
  const reach = (...phases: MoveView["phase"][]) => until(async () => phases.includes((view = (await ask({ action: "progress", move: move.id })).move).phase), phases.join(" ou "));
  await reach("review", "failed");
  assert.equal(view.phase, "review", JSON.stringify(view));
  assert.equal((await serviceStatus(readService(open.directory)))!.sessions.length, 0, "la session est sauvegardée et fermée avant le plan");
  await ask({ action: "confirm", move: move.id, include: [] });
  await reach("done", "failed");
  assert.equal(view.phase, "done", JSON.stringify(view));
  assert.deepEqual(readdirSync(box.remote).filter(name => name === "projet"), ["projet"]);
  const again = JSON.parse((await post(page.origin, "/api/journal", { launcher: page.access.launcher, session: page.session })).body) as { moved?: { host: string } };
  assert.equal(again.moved?.host, "serveur");
});

test("depuis la page, une session rouverte sans nouveau message part aussi, avec sa conversation", { ...limit, timeout: 120_000 }, async t => {
  server(t);
  const open = sandbox(t), first = open.open(), page = await openPage(await first.link());
  assert.equal(await page.turn("retiens"), "variable posée");
  await first.close();
  await stopSession(readService(open.directory)!, page.session, false);
  const again = await openPage(await open.open({ engine: ["--resume", page.session] }).link());
  assert.notEqual(again.session, page.session);
  const ask = async <R extends ServerRequest>(request: R) => JSON.parse((await post(again.origin, "/api/servers", { launcher: again.access.launcher, ...request })).body) as ServerReply<R["action"]>;
  const { move } = await ask({ action: "move", session: again.session, host: "serveur" });
  let view: MoveView = move;
  await until(async () => (view = (await ask({ action: "progress", move: move.id })).move).phase !== "working", "revue");
  assert.equal(view.phase, "review", JSON.stringify(view));
  assert.deepEqual([view.session, view.phase === "review" && view.plan.session], [page.session, page.session]);
  // Un refus laisse de quoi la rouvrir ici.
  const { move: kept } = await ask({ action: "cancel", move: move.id });
  assert.deepEqual([kept.phase, "closed" in kept && kept.closed], ["cancelled", true]);
});
