import assert from "node:assert/strict";
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Engines } from "../gui/server/launch.ts";
import { conversations, folderSessions, readHome, readJournal, rememberFolder, resumePoint } from "../gui/server/home.ts";
import { parseHome } from "../gui/src/protocol/launcher.ts";
import { startGuiServer } from "../gui/server/static.ts";
import { replayJournal } from "../gui/src/store/journal.ts";
import { loadLineage } from "../gui/src/store/lineage.ts";
import { agentRows, folderGroups, folderOpen, sessionEntries } from "../gui/src/store/sessions.ts";
import { lineageRoot } from "../src/execution-store.ts";
import { SessionLog } from "../src/session-log.ts";

function http(port: number, path: string, headers: Record<string, string>, body: unknown) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers }, response => {
      let text = "";
      response.setEncoding("utf8").on("data", chunk => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

test("la page relit une session passée depuis son journal sans lancer de moteur", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-sessions-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "reglages"), project = join(root, "projet");
  mkdirSync(project);
  const environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  const log = new SessionLog({ cwd: project, mode: "chat", model: "openai/gpt-essai", environment });
  let listener: ((event: unknown) => void) | undefined;
  log.onAgent({ subscribe: (next: (event: unknown) => void) => { listener = next; return () => {}; } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
  listener!({ type: "message_start", message: { role: "user", content: [{ type: "text", text: "Résume le dépôt" }] } });
  listener!({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "## Résumé\nTrois modules." }], stopReason: "stop" } });
  log.finish("finished");
  rememberFolder(settings, project);
  const id = log.identity.sessionId;

  const journal = await readJournal(settings, id, environment);
  assert.equal(journal.session.folder, project);
  assert.equal(journal.truncated, false);
  const state = replayJournal(id, journal.session.model, journal.events);
  assert.deepEqual(state.thread.map(item => item.kind), ["user", "assistant"]);
  assert.equal(state.thread[1]?.kind === "assistant" && state.thread[1].text, "## Résumé\nTrois modules.");
  assert.equal(state.session?.activity, "closed");
  for (const bad of ["00000000-0000-4000-8000-000000000000", "../../etc/passwd", 3]) await assert.rejects(readJournal(settings, bad, environment), /Unknown session/);

  const dist = join(root, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<!doctype html>");
  const asked: string[] = [];
  const server = await startGuiServer({ root: dist, engine: () => ({ url: "ws://127.0.0.1:4999/", token: "a".repeat(64) }), supervisor: {
    async home() { return {}; }, async start() { return "principal"; },
    async journal(sessionId) { asked.push(sessionId); return readJournal(settings, sessionId, environment); },
  } });
  t.after(() => server.close());
  const origin = server.origins[0]!, headers = { Origin: origin, "Content-Type": "application/json" };
  const key = /#cle=([0-9a-f]{64})$/.exec(server.mintLink("principal"))![1];
  const { launcher } = JSON.parse((await http(server.port, "/api/session", headers, { key })).body) as { launcher: string };
  assert.equal((await http(server.port, "/api/journal", headers, { session: id })).status, 403, "sans secret");
  assert.equal((await http(server.port, "/api/journal", headers, { launcher: "b".repeat(64), session: id })).status, 403);
  assert.equal((await http(server.port, "/api/journal", headers, { launcher, session: 3 })).status, 400);
  assert.equal((await http(server.port, "/api/journal", headers, { launcher, session: "../x" })).status, 422);
  const reply = await http(server.port, "/api/journal", headers, { launcher, session: id });
  assert.equal(reply.status, 200);
  assert.equal((JSON.parse(reply.body) as { events: unknown[] }).events.length, journal.events.length);
  assert.ok(!reply.body.includes("a".repeat(64)), "aucun jeton dans le journal servi");
  assert.deepEqual(asked, ["../x", id]);
});

test("une session arrêtée en plein travail se relit sans cellule ni worker en cours", () => {
  const id = "11111111-2222-4333-8444-555555555555", at = "2026-12-01T10:00:00.000Z";
  let seq = 0;
  const event = (type: string, data: Record<string, unknown>, agentId?: string) => ({ schemaVersion: 1, sessionId: id, seq: ++seq, at, type, data, ...(agentId ? { agentId } : {}) });
  const state = replayJournal(id, "openai/gpt-essai", [
    event("turn_started", {}, "main"),
    event("tool_started", { toolName: "python_repl", toolCallId: "c1", code: "x = 1" }, "main"),
    event("worker_created", { name: "testeur", parentAgentId: "main", kind: "spawn", depth: 1 }, "child:1"),
  ]);
  assert.deepEqual(Object.values(state.cells).map(cell => cell.status), ["interrupted"]);
  assert.equal(state.agents["child:1"]?.status, "cancelled");
});

test("les sessions et les agents sont listés séparément", () => {
  const id = "11111111-2222-4333-8444-555555555555", at = "2026-12-01T10:00:00.000Z";
  let seq = 0;
  const event = (type: string, data: Record<string, unknown>, agentId?: string) => ({ schemaVersion: 1, sessionId: id, seq: ++seq, at, type, data, ...(agentId ? { agentId } : {}) });
  const state = replayJournal(id, "openai/gpt-essai", [
    event("user_message", { excerpt: { text: "Audit du dépôt", truncated: false, redactedChars: 0 } }, "main"),
    event("worker_created", { name: "lecteur", parentAgentId: "main", kind: "spawn", depth: 1 }, "child:1"),
    event("worker_created", { name: "vérificateur", parentAgentId: "child:1", kind: "spawn", depth: 2 }, "child:2"),
  ]);
  const row = (sessionId: string, startedAt: string, title?: string) => ({ id: sessionId, folder: "/p", startedAt, status: "finished", model: "m", ...(title ? { title } : {}) });
  const home = { folders: [], live: ["b"], currentSession: id, sessions: [row("a", "2026-11-01", "Ancienne"), row(id, "2026-12-01"), row("b", "2026-11-20", "Autre moteur"), row("c", "2026-11-10")] };
  home.sessions.sort((x, y) => y.startedAt.localeCompare(x.startedAt));
  assert.deepEqual(sessionEntries(state, home).map(entry => [entry.id, entry.kind, entry.title]),
    [[id, "current", "Audit du dépôt"], ["b", "live", "Autre moteur"], ["c", "past", "Session without messages"], ["a", "past", "Ancienne"]]);
  assert.equal(sessionEntries(state, home, 2).length, 3, "la session de la page s'ajoute à la limite");
  assert.deepEqual(agentRows(state).map(agent => [agent.name, agent.depth]), [["lecteur", 1], ["vérificateur", 2]], "le principal ne figure pas parmi les sous-agents");
});

test("la recherche de la barre latérale filtre les sessions par titre et par dossier", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const state = replayJournal(id, "openai/gpt-essai", [{ schemaVersion: 1, sessionId: id, seq: 1, at: "2026-12-01T10:00:00.000Z", type: "user_message",
    data: { excerpt: { text: "Audit du dépôt", truncated: false, redactedChars: 0 } }, agentId: "main" }]);
  state.session = { ...state.session!, cwd: "/Users/moi/Octave" };
  const row = (sessionId: string, folder: string, title?: string) => ({ id: sessionId, folder, startedAt: "2026-11-01", status: "finished", model: "m", ...(title ? { title } : {}) });
  const home = { folders: [], live: [], currentSession: id, sessions: [
    row(id, "/Users/moi/Octave"), row("a", "/Users/moi/Octave", "Réparer la compaction"), row("b", "/Users/moi/site-vitrine", "Écrire la page d’accueil"),
    row("c", "/Users/moi/site-vitrine"), row("d", "/Users/moi/Octave", "Écrire les tests de reprise"), row("e", "/Users/moi/Octave", "Revoir le Cœur du moteur")] };
  const ids = (query: string, limit?: number) => sessionEntries(state, home, limit, query).map(entry => entry.id);
  assert.deepEqual(ids(""), [id, "a", "b", "c", "d", "e"], "sans recherche, la liste ne change pas");
  assert.deepEqual(ids("   "), [id, "a", "b", "c", "d", "e"]);
  assert.deepEqual(ids("ecrire"), ["b", "d"], "sans tenir compte des majuscules ni des accents");
  assert.deepEqual(ids("ÉCRIRE reprise"), ["d"], "chaque mot doit se trouver");
  assert.deepEqual(ids("vitrine"), ["b", "c"], "le nom du dossier compte, même pour une session sans message");
  assert.deepEqual(ids("octave"), [id, "a", "d", "e"], "la session de la page se cherche par son dossier");
  assert.deepEqual(ids("d'accueil"), ["b"], "une apostrophe droite trouve l'apostrophe typographique");
  assert.deepEqual(ids("D’ACCUEIL"), ["b"]);
  assert.deepEqual(ids("coeur"), ["e"], "« oe » trouve « œ »");
  assert.deepEqual(ids("dépôt"), [id]);
  assert.deepEqual(ids("users"), [], "seul le nom du dossier compte, pas son chemin");
  assert.deepEqual(ids("introuvable"), []);
  assert.deepEqual(ids("", 1), [id, "a"]);
  assert.deepEqual(ids("ecrire", 1), ["b"], "la limite s'applique après la recherche");
  assert.deepEqual(ids("reprise", 1), ["d"], "une session trop ancienne pour la liste se trouve par la recherche");
  // Le texte tapé se lit comme le reste de la barre, même hors focus.
  const css = readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.nav-search input \{[^}]*color: var\(--text\)/);
});

test("la barre latérale range les dossiers par activité indépendamment de la session de la page", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const state = replayJournal(id, "openai/gpt-essai", [{ schemaVersion: 1, sessionId: id, seq: 1, at: "2026-12-01T10:00:00.000Z", type: "user_message",
    data: { excerpt: { text: "Audit du dépôt", truncated: false, redactedChars: 0 } }, agentId: "main" }]);
  state.session = { ...state.session!, cwd: "/p/octave" };
  const row = (sessionId: string, folder: string, startedAt: string, title?: string) => ({ id: sessionId, folder, startedAt, status: "finished", model: "m", ...(title ? { title } : {}) });
  const home = {
    folders: [{ path: "/p/octave", openedAt: "2026-11-01", sessions: 2, active: 1 }, { path: "/p/site", openedAt: "2026-11-01", lastAt: "2026-12-05", sessions: 2, active: 0 },
      { path: "/p/vide", openedAt: "2026-12-03", sessions: 0, active: 0 }],
    live: [], currentSession: id,
    sessions: [row("b", "/p/site", "2026-12-05", "Page d’accueil"), row("d", "/p/notes", "2026-12-04", "Relire les notes"), row("a", "/p/octave", "2026-12-02", "Compaction"),
      row(id, "/p/octave", "2026-12-01"), row("c", "/p/site/", "2026-11-20")],
  };
  const groups = (query?: string, limit?: number, keep?: string) => folderGroups(state, home, { query, limit, keep }).map(group => [group.name, group.current, group.entries.map(entry => entry.id)]);
  assert.deepEqual(groups(), [["site", false, ["b", "c"]], ["notes", false, ["d"]], ["vide", false, []], ["octave", true, ["a", id]]],
    "du plus récemment actif au plus ancien ; un dossier sans session reste là pour en ouvrir une");
  assert.deepEqual(folderGroups(state, home).map(group => group.path), ["/p/site", "/p/notes", "/p/vide", "/p/octave"], "un chemin terminé par une barre rejoint son dossier");
  for (const grouped of [true, false]) {
    const visible = folderGroups(state, home, { grouped, hidden: { d: true, [id]: true } });
    assert.deepEqual(visible.flatMap(group => group.entries.map(entry => entry.id)).sort(), ["a", "b", "c"],
      "les conversations des bots restent hors des sessions, avec ou sans dossiers");
  }
  assert.deepEqual(groups("", 1), [["site", false, ["b"]], ["notes", false, ["d"]], ["vide", false, []], ["octave", true, ["a", id]]], "la limite vaut par dossier");
  assert.deepEqual(groups("", 1, "c"), [["site", false, ["b", "c"]], ["notes", false, ["d"]], ["vide", false, []], ["octave", true, ["a", id]]],
    "la session relue reste dans son dossier au-delà de la limite");
  assert.deepEqual(groups("site"), [["site", false, ["b", "c"]]], "le nom du dossier trouve toutes ses sessions");
  assert.deepEqual(groups("accueil"), [["site", false, ["b"]]]);
  assert.deepEqual(groups("vide"), [["vide", false, []]], "un dossier sans session se trouve par son nom");
  assert.deepEqual(groups("introuvable"), []);
  // Sans lanceur, seule la session de la page, sous son dossier.
  assert.deepEqual(folderGroups(state, undefined).map(group => [group.path, group.entries.map(entry => entry.id)]), [["/p/octave", [id]]]);
  // Avant que le moteur ne donne son dossier, celui du lanceur sert.
  const early = { ...state, session: { ...state.session!, cwd: "" } };
  assert.deepEqual(folderGroups(early, { ...home, current: "/p/octave" }).filter(group => group.current).map(group => [group.path, group.current, group.entries.map(entry => entry.id)]),
    [["/p/octave", true, ["a", id]]], "pas de dossier inconnu au chargement");

  // Repli : au départ, le dossier de la page et celui de la session relue sont dépliés ; pendant une recherche, tous le sont.
  const [site, notes, , octave] = folderGroups(state, home);
  const open = (folds: Record<string, boolean>, searching: boolean, pastOpen?: string) =>
    [octave!, site!, notes!].map(group => folderOpen(group, { folds, searching, pastOpen }));
  assert.deepEqual(open({}, false), [true, false, false]);
  assert.deepEqual(open({}, false, "d"), [true, false, true]);
  assert.deepEqual(open({ "/p/octave": false, "/p/site": true }, false), [false, true, false], "le choix de l'utilisateur l'emporte");
  assert.deepEqual(open({}, true), [true, true, true]);
  assert.deepEqual(open({ "/p/site": false }, true), [true, false, true]);
});

test("le nom choisi suit la conversation sans rendre une reprise vide durable", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-noms-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "reglages"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  const launcher = new Engines({ origins: [], settings, environment });
  rememberFolder(settings, root);
  const options = { cwd: root, mode: "chat", model: "openai/gpt-essai", environment } as const;
  const first = new SessionLog(options);
  const id = first.identity.sessionId;
  first.finish("finished");
  await assert.rejects(launcher.rename(crypto.randomUUID(), "Autre"), /Unknown session/);
  for (const invalid of ["  ", "deux\nlignes", "a".repeat(121)]) await assert.rejects(launcher.rename(id, invalid), /Invalid session name/);
  await launcher.rename(id, "  Ma conversation  ");
  const next = new SessionLog({ ...options, resumedFrom: id });
  const current = next.identity.sessionId;
  const home = () => readHome(settings, environment, current);
  assert.equal((await home()).currentName, "Ma conversation");
  await launcher.rename(current, "Ma reprise");
  assert.equal((await home()).currentName, "Ma reprise");
  next.finish("finished");
  const rows = (await home()).sessions;
  assert.equal(rows.find(row => row.id === id)?.name, "Ma conversation");
  assert.equal(rows.find(row => row.id === current)?.name, "Ma reprise");
});

test("le lanceur classe les conversations par dernier message de l'utilisateur, même après une reprise", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-ordre-")));
  const settings = join(root, "reglages"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  const options = { cwd: root, mode: "chat", model: "openai/gpt-essai", environment } as const;
  const logs: SessionLog[] = [];
  t.after(() => { for (const log of logs) log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const time = (second: number) => Date.UTC(2026, 11, 1, 10, 0, second);
  t.mock.timers.enable({ apis: ["Date"], now: time(1) });
  rememberFolder(settings, root);
  const start = (resumedFrom?: string) => {
    const log = new SessionLog({ ...options, resumedFrom });
    logs.push(log);
    return log;
  };
  const message = (log: SessionLog, text: string, agent = "main") => {
    let emit!: (event: unknown) => void;
    log.onAgent({ subscribe(next: typeof emit) { emit = next; return () => {}; } } as never, agent);
    emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
  };
  const first = start(), firstId = first.identity.sessionId;
  message(first, "Premier échange");
  first.finish("finished");
  const second = start(), secondId = second.identity.sessionId;
  message(second, "Autre conversation");
  second.finish("finished");
  t.mock.timers.setTime(time(3));
  const [otherId, originId] = [firstId, secondId].sort();
  const resumed = start(originId), resumedId = resumed.identity.sessionId;
  const order = async () => (await readHome(settings, environment)).sessions.map(row => row.id);
  assert.deepEqual(await order(), [otherId, resumedId], "ouvrir une reprise ne rajeunit pas sa conversation");
  t.mock.timers.setTime(time(4));
  message(resumed, "Mission déléguée", "worker:1");
  assert.deepEqual(await order(), [otherId, resumedId], "un message destiné à un worker ne rajeunit pas la conversation");
  t.mock.timers.setTime(time(5));
  message(resumed, "Suite du premier échange");
  assert.deepEqual(await order(), [resumedId, otherId]);
  t.mock.timers.setTime(time(6));
  const third = start(), thirdId = third.identity.sessionId;
  message(third, "Troisième conversation");
  assert.deepEqual(await order(), [thirdId, resumedId, otherId]);
  t.mock.timers.setTime(time(7));
  message(resumed, "Encore une question");
  assert.deepEqual(await order(), [resumedId, thirdId, otherId], "les messages suivants font aussi remonter la conversation");
});

test("une session ouverte reste listée au-delà des trente dernières", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-ouvertes-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "reglages"), project = join(root, "projet"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  mkdirSync(project);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T10:00:00Z") });
  const ids: string[] = [];
  for (let index = 0; index < 32; index++) {
    t.mock.timers.tick(60_000);
    const log = new SessionLog({ cwd: project, mode: "chat", model: "openai/gpt-essai", environment });
    let emit!: (event: unknown) => void;
    log.onAgent({ subscribe(next: typeof emit) { emit = next; return () => {}; } } as never, "main");
    emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: `Échange ${index}` }] } });
    log.finish("finished");
    ids.push(log.identity.sessionId);
  }
  rememberFolder(settings, project);
  const listed = async (open?: ReadonlySet<string>) => (await readHome(settings, environment, undefined, open)).sessions.map(row => row.id);
  assert.deepEqual(await listed(), ids.slice(2).reverse());
  assert.deepEqual(await listed(new Set([ids[0]!])), [...ids.slice(2).reverse(), ids[0]], "sinon rien, ni ici ni dans le terminal, ne permettrait de la fermer");
});

test("un bot reprend une session à sa dernière suite enregistrée", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-suite-"))), project = join(root, "projet");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(project);
  const environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  const session = async (resumedFrom?: string, message?: string) => {
    const log = new SessionLog({ cwd: project, mode: "chat", model: "openai/gpt-essai", environment, resumedFrom }), { sessionId } = log.identity;
    let emit: (event: unknown) => void = () => {};
    log.onAgent({ subscribe(next: (event: unknown) => void) { emit = next; return () => {}; } } as never, "main");
    if (message) emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: message }] } });
    log.finish("finished");
    await new Promise(done => setTimeout(done, 5));
    return sessionId;
  };
  const first = await session(undefined, "Corrige le test"), other = await session(undefined, "Autre sujet");
  const empty = new Set<string>(), opened = new Set<string>();
  const point = async (id: string) => { const found = await resumePoint(project, id, { saved: directory => !empty.has(basename(directory)), open: item => opened.has(item) }, environment); return found && [found.id, found.kept]; };
  assert.deepEqual(await point(first), [first, "all"]);
  const second = await session(first, "Et le port ?"), third = await session(second, "Et le nom ?");
  // Rouverte puis refermée sans un mot : la conversation est restée à la précédente.
  empty.add(await session(third));
  for (const [id, expected] of [[first, [third, "all"]], [third, [third, "all"]], [other, [other, "all"]]] as const) assert.deepEqual(await point(id), expected);
  // Une reprise coupée avant d'enregistrer laisse la place à celle d'avant, qui n'a pas ce qu'elle avait reçu.
  empty.add(third);
  assert.deepEqual([await point(first), await point(third)], [[second, "all"], [second, "before"]]);
  // La personne a continué de son côté depuis la même origine : c'est là que la conversation est allée.
  const cut = await session(second, "Message perdu"), hers = await session(second, "Message de la personne");
  empty.add(cut);
  assert.deepEqual(await point(cut), [hers, "before"]);
  // Rien d'enregistré nulle part : il n'y a rien à reprendre, sauf un moteur qui la sert encore.
  const lone = await session(undefined, "Mission jamais commencée");
  empty.add(lone);
  assert.equal(await point(lone), undefined);
  opened.add(lone).add(cut);
  assert.deepEqual([await point(lone), await point(cut)], [[lone, "nothing"], [cut, "before"]]);
  assert.deepEqual(await point(crypto.randomUUID()).then(found => found?.[1]), "all", "une session inconnue n'est pas une conversation vide");
  // La page relie ainsi toute la conversation à ce qui l'a commencée, sans suivre d'identifiant malformé.
  rememberFolder(join(root, "reglages"), project);
  const row = (await readHome(join(root, "reglages"), environment)).sessions.find(item => item.id === hers)!;
  assert.deepEqual(row.lineage, [second, first]);
  assert.deepEqual(parseHome({ folders: [], sessions: [{ ...row, lineage: [first, "../x"] }] })?.sessions[0]?.lineage, [first]);
});

test("le lanceur indique de quelle session vient une session reprise", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-lignee-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "reglages"), project = join(root, "projet");
  mkdirSync(project);
  const environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  const first = new SessionLog({ cwd: project, mode: "chat", model: "openai/gpt-essai", environment });
  first.finish("finished");
  const second = new SessionLog({ cwd: project, mode: "chat", model: "openai/gpt-essai", environment, resumedFrom: first.identity.sessionId });
  second.finish("finished");
  rememberFolder(settings, project);

  const listed = (await folderSessions(project, environment)).sessions;
  assert.equal(listed.find(item => item.id === second.identity.sessionId)?.resumedFrom, first.identity.sessionId);
  assert.equal(listed.find(item => item.id === first.identity.sessionId)?.resumedFrom, undefined, "une session neuve ne vient d'aucune autre");
  assert.equal((await readJournal(settings, second.identity.sessionId, environment)).session.resumedFrom, first.identity.sessionId);
  assert.equal((await readJournal(settings, first.identity.sessionId, environment)).session.resumedFrom, undefined);

  // La page garde l'origine telle quelle, et écarte une origine qui n'est pas un identifiant de session.
  const row = { id: second.identity.sessionId, folder: project, startedAt: "2026-12-01", status: "finished", model: "m" };
  assert.equal(parseHome({ folders: [], sessions: [{ ...row, resumedFrom: first.identity.sessionId }] })?.sessions[0]?.resumedFrom, first.identity.sessionId);
  assert.equal(parseHome({ folders: [], sessions: [{ ...row, resumedFrom: "../x" }] })?.sessions[0]?.resumedFrom, undefined);
});

test("la page remonte la lignée d'une session reprise jusqu'à la session d'origine", async () => {
  const journal = (id: string, resumedFrom?: string, truncated = false) => ({ session: { id, folder: "/p", startedAt: "2026-12-01", status: "finished", model: "m",
    ...(resumedFrom ? { resumedFrom } : {}) }, events: [], truncated });
  const known = new Map([["a", journal("a")], ["b", journal("b", "a", true)], ["c", journal("c", "b")], ["x", journal("x", "y")], ["boucle", journal("boucle", "boucle")]]);
  const asked: string[] = [];
  const read = async (id: string) => { asked.push(id); const found = known.get(id); if (!found) throw new Error("Unknown session."); return found; };

  const lineage = await loadLineage(read, "c");
  assert.deepEqual(lineage.journals.map(item => item.session.id), ["a", "b", "c"], "la plus ancienne d'abord");
  assert.equal(lineage.missing, undefined);
  assert.deepEqual(asked, ["c", "b", "a"]);

  const broken = await loadLineage(read, "x");
  assert.deepEqual(broken.journals.map(item => item.session.id), ["x"], "le fil relu jusque-là reste montré");
  assert.equal(broken.missing, "Earlier thread unavailable: Unknown session.");

  assert.deepEqual((await loadLineage(read, "boucle")).journals.map(item => item.session.id), ["boucle"], "une boucle ne relit pas deux fois la même session");
  const capped = await loadLineage(read, "c", 2);
  assert.deepEqual(capped.journals.map(item => item.session.id), ["b", "c"]);
  assert.equal(capped.missing, "Earlier thread skipped. More than 2 resumptions.");
  assert.deepEqual((await loadLineage(read, undefined)).journals, [], "une session neuve n'a pas de fil précédent");
  assert.deepEqual((await loadLineage(read, "c", undefined, "b")).journals.map(item => item.session.id), ["c"], "la session de la page n'est jamais son propre ancêtre");
  const offline = await loadLineage(async () => { throw new TypeError("Failed to fetch"); }, "c");
  assert.equal(offline.missing, "Earlier thread unavailable: launcher unreachable.", "une coupure ne montre pas le message du navigateur");
});

test("la barre latérale ne garde que la dernière reprise d'une conversation, sous le titre de son premier message", () => {
  const row = (id: string, startedAt: string, options: { title?: string; resumedFrom?: string; status?: string } = {}) => ({ id, folder: "/p", startedAt,
    status: options.status ?? "finished", model: "m", ...(options.title ? { title: options.title } : {}), ...(options.resumedFrom ? { resumedFrom: options.resumedFrom } : {}) });
  const ids = (list: ReturnType<typeof row>[]) => conversations(list).map(session => [session.id, session.title ?? ""]);
  const chain = [row("d", "2026-12-04", { title: "Autre sujet" }), row("c", "2026-12-03", { title: "Ajoute la doc", resumedFrom: "b" }),
    row("b", "2026-12-02", { title: "Continue avec les tests", resumedFrom: "a" }), row("a", "2026-12-01", { title: "Résume le dépôt" })];
  assert.deepEqual(ids(chain), [["d", "Autre sujet"], ["c", "Résume le dépôt"]],
    "les sessions reprises depuis s'effacent devant la dernière, titrée par le premier message de la conversation");
  assert.deepEqual(ids([row("e", "2026-12-06", { title: "Branche", resumedFrom: "a" }), ...chain]).map(([id]) => id), ["e", "d", "c"],
    "deux reprises d'une même session restent deux conversations");
  assert.deepEqual(ids([row("e", "2026-12-06", { resumedFrom: "c" }), ...chain]).map(([id]) => id), ["e", "d", "c"],
    "une reprise abandonnée avant tout message ne masque pas la session qu'elle reprenait, qui reste à reprendre");
  assert.deepEqual(ids([row("e", "2026-12-06", { resumedFrom: "c" }), ...chain])[0], ["e", ""], "ni ne prend son titre");
  assert.deepEqual(ids([row("e", "2026-12-06", { resumedFrom: "c", status: "active" }), ...chain]), [["e", "Résume le dépôt"], ["d", "Autre sujet"]],
    "une reprise dont le moteur tourne continue la conversation avant son premier message");
  assert.deepEqual(ids([row("x", "2026-12-06", { title: "Boucle", resumedFrom: "x" })]), [["x", "Boucle"]], "une session qui se reprendrait elle-même ne s'efface pas");

  // La page : la session reprise par la sienne s'efface aussi, et la sienne prend le titre de la conversation.
  const id = "11111111-2222-4333-8444-555555555555";
  const resumed = replayJournal(id, "openai/gpt-essai", [{ schemaVersion: 1, sessionId: id, seq: 1, at: "2026-12-05T10:00:00.000Z", type: "session_resumed",
    data: { from: "c", messages: 4, turns: 2, restored: 3, failed: ["modele"], python: "python" } }]);
  assert.equal(resumed.session?.resumedFrom, "c");
  const entries = (state: typeof resumed, sessions: ReturnType<typeof row>[]) => sessionEntries(state, { folders: [], live: [], currentSession: id, sessions })
    .map(entry => [entry.id, entry.title]);
  // Relue sans moteur, la session est close ; sa page la montre vivante, au repos.
  const live = { ...resumed, session: { ...resumed.session!, activity: "idle" as const } };
  assert.deepEqual(entries(live, conversations(chain)), [["d", "Autre sujet"], [id, "Résume le dépôt"]]);
  assert.deepEqual(entries(resumed, conversations(chain)), [["d", "Autre sujet"], ["c", "Résume le dépôt"], [id, "New session"]],
    "arrêtée avant son premier message, la session de la page laisse la session reprise à reprendre");
  assert.deepEqual(entries(live, conversations([row(id, "2026-12-05", { resumedFrom: "c", status: "active" }), ...chain])), [[id, "Résume le dépôt"], ["d", "Autre sujet"]],
    "le titre donné par le lanceur sert quand la lignée n'est plus listée");

  // La note de reprise dit ce que le Python relancé a retrouvé.
  const note = (data: Record<string, unknown>) => replayJournal(id, "m", [{ schemaVersion: 1, sessionId: id, seq: 1, at: "2026-12-05T10:00:00.000Z",
    type: "session_resumed", data: { from: "c", messages: 4, turns: 2, ...data } }]).thread.map(item => item.kind === "note" ? item.text : "");
  assert.deepEqual(note({ restored: 3, failed: ["modele"], python: "python" }),
    ["Session resumed · 2 turns and 4 messages recovered · Python restarted, 3 variables restored, 1 not restored."]);
  assert.deepEqual(note({ restored: 1, failed: [], python: "python" }), ["Session resumed · 2 turns and 4 messages recovered · Python restarted, 1 variable restored."]);
  assert.deepEqual(note({ restored: 0, failed: [], python: null }),
    ["Session resumed · 2 turns and 4 messages recovered · Python restarted. Variables could not be restored because the last save could not copy them."]);
  assert.deepEqual(note({ restored: 1, failed: [], python: "python", widgets: 1 }),
    ["Session resumed · 2 turns and 4 messages recovered, 1 widget reopened · Python restarted, 1 variable restored."]);
  assert.deepEqual(note({ restored: 1, failed: [], python: "python", widgets: 3 }),
    ["Session resumed · 2 turns and 4 messages recovered, 3 widgets reopened · Python restarted, 1 variable restored."]);
  assert.deepEqual(note({ restored: 0, failed: [], python: "python", widgets: 0 }),
    ["Session resumed · 2 turns and 4 messages recovered · Python restarted, 0 variables restored."], "sans widget rouvert, la note garde son texte");
});

/** Rend les sessions dont le journal a été relu en entier depuis l'appel précédent. */
function inspected(t: TestContext): () => string[] {
  let ids: string[] = [];
  const open = fs.createReadStream;
  t.mock.method(fs, "createReadStream", (...args: Parameters<typeof open>) => { ids.push(basename(dirname(String(args[0])))); return open(...args); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return () => { const seen = ids; ids = []; return seen.sort(); };
}

test("l'accueil lit une fois un dossier de journaux commun, et ne relit une session finie que si son journal change", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-commun-")));
  const settings = join(root, "reglages"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  const folders = ["a", "b", "c"].map(name => join(root, name));
  for (const folder of folders) { mkdirSync(folder); rememberFolder(settings, folder); }
  const [done, live] = folders.slice(0, 2).map(cwd => new SessionLog({ cwd, mode: "chat", model: "openai/gpt-essai", environment })) as [SessionLog, SessionLog];
  t.after(() => { try { live.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  done.finish("error");
  const first = done.identity.sessionId, second = live.identity.sessionId, read = inspected(t);
  const statuses = async () => { const { sessions } = await readHome(settings, environment); return [first, second].map(id => sessions.find(row => row.id === id)?.status); };

  assert.deepEqual(await statuses(), ["error", "active"]);
  assert.deepEqual(read(), [first, second].sort(), "trois dossiers, une seule lecture de chaque journal");
  assert.deepEqual(await statuses(), ["error", "active"]);
  assert.deepEqual(read(), [second], "la session finie n'est pas relue");
  writeFileSync(join(done.directory, "failure.json"), "{}");
  assert.deepEqual(await statuses(), ["log_error", "active"], "un échec d'écriture signalé ensuite se voit");
  rmSync(join(done.directory, "failure.json"));
  appendFileSync(done.path, "{");
  assert.deepEqual(await statuses(), ["stale", "active"], "un journal modifié est relu");
});

test("reprendre ou renommer une session ne lit que son journal", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-une-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "reglages"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "journaux") };
  rememberFolder(settings, root);
  const [, resumed, renamed] = [1, 2, 3].map(() => {
    const log = new SessionLog({ cwd: root, mode: "chat", model: "openai/gpt-essai", environment });
    log.finish("finished");
    return log.identity.sessionId;
  }) as [string, string, string];
  const resume = join(environment.HARNESS_SESSION_LOG_DIR, resumed, "resume");
  mkdirSync(resume, { mode: 0o700 });
  writeFileSync(join(resume, "current.json"), JSON.stringify({ version: "1" }), { mode: 0o600 });
  const launcher = new Engines({ origins: [], settings, environment }), read = inspected(t);
  launcher.launch = () => { throw new Error("moteur lancé"); };
  await assert.rejects(launcher.start({ folder: root, resume: resumed }), /moteur lancé/);
  assert.deepEqual(read(), [resumed]);
  await launcher.rename(renamed, "Renommée");
  assert.deepEqual(read(), [renamed]);
});

test("l’archive et la corbeille persistent sans casser l’historique des reprises", async t => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "octave-classement-"))), settings = join(project, "reglages");
  const environment = { HARNESS_SESSION_LOG_DIR: join(project, "journaux") };
  rememberFolder(settings, project);
  const opened: SessionLog[] = [];
  t.after(() => {
    try { for (const log of opened) log.finish("finished"); }
    finally { rmSync(project, { recursive: true, force: true }); }
  });
  const thread = (title: string | undefined, resumedFrom?: string, live = false, cwd = project) => {
    const log = new SessionLog({ cwd, mode: "chat", model: "m", environment, resumedFrom });
    opened.push(log);
    log.onAgent({ subscribe(next: (event: unknown) => void) {
      if (title) next({ type: "message_start", message: { role: "user", content: [{ type: "text", text: title }] } });
      return () => {};
    } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
    if (!live) log.finish("finished");
    return log;
  };
  const parent = thread("Démarrage"), left = thread("Reprise A", parent.identity.sessionId, true), right = thread("Reprise B", parent.identity.sessionId);
  const first = left.identity.sessionId, second = right.identity.sessionId, logs = [parent, left, right].map(log => readFileSync(log.path));
  const engines = new Engines({ origins: [], settings, environment });
  const dist = join(project, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<!doctype html>");
  const server = await startGuiServer({ root: dist, engine: () => ({ url: "ws://127.0.0.1:4999/", token: "a".repeat(64) }), supervisor: engines });
  t.after(() => server.close());
  const headers = { Origin: server.origins[0]!, "Content-Type": "application/json" };
  const key = new URL(server.mintLink("principal")).hash.slice("#cle=".length);
  const { launcher } = JSON.parse((await http(server.port, "/api/session", headers, { key })).body) as { launcher: string };
  const post = (operation: string, sessions: string[], secret = launcher) => http(server.port, "/api/manage-sessions", headers, { launcher: secret, operation, sessions });
  const home = () => readHome(settings, environment, first);
  assert.equal((await post("archive", [first], "untrusted")).status, 403);
  assert.equal((await post("archive", [first, "../elsewhere"])).status, 400);
  assert.equal((await post("archive", [first, "00000000-0000-0000-0000-000000000000"])).status, 422);
  assert.deepEqual((await home()).sessions.map(row => row.id).sort(), [first, second].sort(), "un lot invalide ne modifie aucune session");

  assert.equal((await post("archive", [first])).status, 200);
  const archived = await home();
  assert.deepEqual(archived.sessions.map(row => row.id), [second], "la branche sœur reste visible sans faire réapparaître l’ancêtre");
  assert.deepEqual(archived.archived?.map(row => [row.id, row.title]), [[first, "Démarrage"]]);
  assert.equal(archived.currentCollection, "archived");
  const active = replayJournal(first, "m", []);
  const listing = { ...archived, live: [first], currentSession: first, current: project };
  assert.deepEqual(sessionEntries(active, listing).map(row => row.id), [second], "la ligne synthétique de la session active ne réapparaît pas");
  assert.deepEqual(sessionEntries(active, listing, Infinity, "", "archived").map(row => [row.id, row.kind]), [[first, "current"]]);

  assert.equal((await post("delete", [first, second])).status, 200);
  const trashed = await home();
  assert.deepEqual(trashed.sessions, []);
  assert.deepEqual(trashed.trashed?.map(row => row.id).sort(), [first, second].sort());
  assert.equal(trashed.archived, undefined);
  assert.equal(trashed.currentCollection, "trashed");
  await assert.rejects(engines.start({ folder: project, resume: second }), /Restore this session/);
  assert.equal(lineageRoot(right.directory), parent.directory);
  assert.deepEqual([parent, left, right].map(log => readFileSync(log.path)), logs);
  assert.equal((await post("restore", [first, second])).status, 200);
  assert.deepEqual((await home()).sessions.map(row => row.id).sort(), [first, second].sort());

  const origin = parent.identity.sessionId;
  assert.equal((await post("archive", [origin])).status, 200, "une autre fenêtre a pu reprendre le fil après sa sélection");
  const resumed = { ...active, session: { ...active.session!, resumedFrom: origin, activity: "idle" as const } };
  const split = await home();
  assert.deepEqual(sessionEntries(resumed, { ...split, live: [first], currentSession: first }, Infinity, "", "archived").map(row => row.id), [origin]);
  assert.equal((await post("archive", [first, second])).status, 200);
  assert.equal((await post("restore", [origin])).status, 200);
  const ancestorOnly = await home();
  assert.deepEqual(sessionEntries(resumed, { ...ancestorOnly, live: [first], currentSession: first }).map(row => row.id), [origin],
    "une session restaurée reste visible si toutes ses reprises sont encore archivées");
  assert.equal((await post("restore", [first])).status, 200);
  await new Promise(resolve => setTimeout(resolve, 5));
  const newer = Array.from({ length: 31 }, (_, i) => thread(`Session plus récente ${i}`).identity.sessionId);
  const otherFolders = Array.from({ length: 24 }, (_, i) => {
    const folder = join(project, `dossier-${i}`);
    mkdirSync(folder);
    rememberFolder(settings, folder);
    return thread(`Session dossier ${i}`, undefined, false, folder).identity.sessionId;
  });
  const older = await home();
  assert.equal(older.folders.some(row => row.path === project), false);
  assert.deepEqual(older.archived?.map(row => [row.id, row.title]), [[second, "Démarrage"]], "un projet sorti des récents ne perd pas ses archives");
  assert.equal((await readJournal(settings, origin, environment)).session.id, origin, "la session archivée garde accès à son ancien fil");
  assert.equal((await post("archive", otherFolders)).status, 200);
  assert.equal((await post("restore", [second])).status, 200);
  const restored = await home();
  assert.ok(!restored.archived?.some(row => row.id === second));
  assert.equal(restored.folders.some(row => row.path === project), true);
  assert.equal(restored.sessions[0]?.id, second, "le fil restauré reste visible malgré les trente sessions plus récentes");
  const reopened = thread(undefined, second, true).identity.sessionId;
  assert.equal((await home()).sessions[0]?.id, reopened, "une reprise sans message garde le rang du fil restauré");

  const batch = [...newer, ...otherFolders];
  // The new engine has no message yet and is not one of the independent threads in the batch.
  assert.equal((await post("delete", batch)).status, 200);
  assert.equal((await post("restore", batch)).status, 200);
  const listed = new Set((await home()).sessions.map(row => row.id));
  assert.ok(batch.every(id => listed.has(id)), "un lot au-delà des limites de récence reste accessible dans la recherche");

  const a = thread("Conversation commune").identity.sessionId;
  const b = thread("Suite", a).identity.sessionId;
  const c = thread("Dernière reprise", b).identity.sessionId;
  assert.equal((await post("archive", [a, b, c])).status, 200);
  assert.equal((await post("restore", [a, b])).status, 200);
  assert.deepEqual((await home()).sessions.filter(row => [a, b, c].includes(row.id)).map(row => row.id), [b],
    "deux ancêtres restaurés d’une reprise archivée ne dupliquent pas le fil");
});
