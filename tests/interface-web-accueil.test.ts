import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request, Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import test from "node:test";
import type { TestContext } from "node:test";
import WebSocket from "ws";
import { readHome, readJournal, rememberFolder, sessionDefaults } from "../gui/server/home.ts";
import { choiceFlags, Engines } from "../gui/server/launch.ts";
import { createFolderPicker, folderDialogs, runDialog } from "../gui/server/pick-folder.ts";
import type { DialogOutcome } from "../gui/server/pick-folder.ts";
import { startGuiServer } from "../gui/server/static.ts";
import type { EngineAccess } from "../gui/server/static.ts";
import { parseHome } from "../gui/src/protocol/launcher.ts";
import { pageAccess } from "../gui/src/protocol/access.ts";
import { DEFAULT_MODEL } from "../src/models.ts";
import { writePreferences } from "../src/preferences.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import { loadResume } from "../src/session-resume.ts";
import { SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 60_000 };
const selector = "openai/gpt-4.1-mini";

/**
 * Dossier du test, supprimé à la fin, après l'arrêt des moteurs ajoutés à `running`. Un moteur vivant y réécrirait ses fichiers et ferait échouer
 * la suppression ; Node abandonnerait alors les nettoyages suivants, le moteur survivrait et la suite ne se terminerait jamais.
 */
function temporary(t: TestContext, running: Engines[] = []): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-accueil-")));
  t.after(async () => {
    await Promise.all(running.map(engines => engines.stop("SIGKILL")));
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}
function http(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
      response.on("error", reject);
    });
    req.on("error", reject);
    req.end(options.body);
  });
}
async function until(check: () => boolean) { for (let i = 0; i < 200 && !check(); i++) await new Promise(done => setTimeout(done, 20)); assert.ok(check()); }
const alive = (pid: number | undefined) => { try { return pid !== undefined && process.kill(pid, 0); } catch { return false; } };

test("le lanceur ne sert l'accueil et les lancements qu'à une page qui a échangé sa clé", timeout, async t => {
  const base = temporary(t), dist = join(base, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>Octave</title>");
  const engines: Record<string, EngineAccess> = { principal: { url: "ws://127.0.0.1:4999/", token: "a".repeat(64) } };
  const started: { folder: string; resume?: string }[] = [];
  const server = await startGuiServer({ root: dist, engine: id => engines[id ?? "principal"], supervisor: {
    async workflows(engine) { return { engine }; },
    async home(engine) { return { folders: [], sessions: [], current: engine, live: [] }; },
    async journal() { return { events: [] }; },
    async start(request) { started.push(request); engines.m1 = { url: "ws://127.0.0.1:5111/", token: "b".repeat(64) }; return "m1"; },
  } });
  t.after(() => server.close());
  const origin = server.origins[0]!;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => http(server.port, path,
    { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const exchange = async (link: string) => {
    const reply = await post("/api/session", { key: /#cle=([0-9a-f]{64})$/.exec(link)![1] });
    assert.equal(reply.status, 200);
    return JSON.parse(reply.body) as EngineAccess & { launcher: string };
  };

  const first = await exchange(server.mintLink("principal"));
  assert.match(first.launcher, /^[0-9a-f]{64}$/);
  const refused = [await post("/api/home", {}), await post("/api/home", { launcher: "c".repeat(64) }), await post("/api/home", { launcher: first.launcher }, { Origin: "https://ailleurs.test" }),
    await post("/api/home", { launcher: first.launcher }, { "Content-Type": "text/plain" }), await http(server.port, "/api/home"),
    await post("/api/start", { launcher: first.launcher, folder: 3 }), await post("/api/start", { launcher: "c".repeat(64), folder: base }),
    await post("/api/start", { launcher: first.launcher, folder: "/".repeat(20_000) })];
  assert.deepEqual(refused.map(reply => reply.status), [403, 403, 403, 403, 405, 400, 403, 413]);
  assert.deepEqual(started, [], "aucun moteur lancé par une requête refusée");

  const home = await post("/api/home", { launcher: first.launcher });
  assert.equal(home.status, 200);
  assert.deepEqual(parseHome(JSON.parse(home.body)), { folders: [], sessions: [], current: "principal", live: [] });
  const start = await post("/api/start", { launcher: first.launcher, folder: base });
  assert.equal(start.status, 200);
  const { link, engine } = JSON.parse(start.body) as { link: string; engine: string };
  assert.equal(engine, "m1");
  assert.match(link, new RegExp(`^${origin}/\\?moteur=m1#cle=[0-9a-f]{64}$`));
  assert.deepEqual(started, [{ folder: base }]);
  const page = await http(server.port, "/?moteur=m1");
  assert.match(String(page.headers["content-security-policy"]), /connect-src 'self' ws:\/\/127\.0\.0\.1:5111;/, "la nouvelle page n'autorise que son moteur");
  const second = await exchange(link);
  assert.deepEqual({ url: second.url, token: second.token }, engines.m1);
  assert.notEqual(second.launcher, first.launcher);
  assert.equal((await post("/api/workflows", {})).status, 403);
  const viewed = await post("/api/workflows", { launcher: second.launcher, folder: base, engine: "principal" });
  assert.deepEqual(JSON.parse(viewed.body), { engine: "m1" });
  for (const reply of [...refused, home, start]) assert.ok(!reply.body.includes("a".repeat(64)) && !reply.body.includes("b".repeat(64)), "aucun jeton hors de l'échange de clé");
});

test("le lanceur refuse un dossier ou une session invalide", timeout, async t => {
  const running: Engines[] = [], root = temporary(t, running), file = join(root, "fichier.txt");
  writeFileSync(file, "x");
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(root, "reglages"), environment: { HARNESS_SESSION_LOG_DIR: join(root, "sessions") } });
  running.push(engines);
  const cases: [{ folder: string; resume?: string }, RegExp][] = [
    [{ folder: "relatif/projet" }, /absolute/], [{ folder: join(root, "absent") }, /not found/], [{ folder: file }, /not a folder/],
    [{ folder: "" }, /Invalid folder path/], [{ folder: `${root}\0` }, /Invalid folder path/],
    [{ folder: root, resume: "../../etc" }, /Unknown session/], [{ folder: root, resume: "00000000-0000-4000-8000-000000000000" }, /Unknown session/],
  ];
  for (const [request, reason] of cases) await assert.rejects(engines.start(request), reason, JSON.stringify(request));
  assert.deepEqual(engines.sessions(), [], "aucun moteur lancé");
});

test("un Node retiré depuis le lancement du service est dit à la personne, avec quoi faire", timeout, async t => {
  const root = temporary(t), node = process.execPath;
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(root, "reglages"), environment: {}, envFile: join(root, "absent.env") });
  t.after(() => { process.execPath = node; });
  process.execPath = join(root, "node-retire");
  await assert.rejects(engines.start({ folder: root }), /Node\.js was removed.*octave service restart/);
});

test("l'accueil liste les dossiers et les sessions récents tirés des journaux", timeout, async t => {
  const root = temporary(t), settings = join(root, "reglages"), a = join(root, "projet-a"), b = join(root, "projet-b");
  mkdirSync(a); mkdirSync(b);
  const environment = { HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const log = new SessionLog({ cwd: a, mode: "chat", model: selector, environment, secrets: ["cle-secrete-accueil"] });
  let listener: ((event: unknown) => void) | undefined;
  log.onAgent({ subscribe: (next: (event: unknown) => void) => { listener = next; return () => {}; } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
  listener!({ type: "message_start", message: { role: "user", content: [{ type: "text", text: "Compare  les deux\nparseurs avec cle-secrete-accueil" }] } });
  log.finish("finished");
  rememberFolder(settings, b, new Date("2026-12-01T10:00:00Z"));
  rememberFolder(settings, a, new Date("2026-12-02T10:00:00Z"));
  rememberFolder(settings, join(root, "disparu"), new Date("2026-12-03T10:00:00Z"));
  assert.equal(statSync(join(settings, "dossiers.json")).mode & 0o777, 0o600);
  assert.equal(statSync(settings).mode & 0o777, 0o700);

  const home = await readHome(settings, environment);
  assert.deepEqual(home.folders.map(({ path, sessions, active }) => ({ path, sessions, active })), [{ path: a, sessions: 1, active: 0 }, { path: b, sessions: 0, active: 0 }]);
  assert.equal(home.sessions.length, 1);
  assert.equal(home.sessions[0]!.folder, a);
  assert.equal(home.sessions[0]!.status, "finished");
  assert.equal(home.sessions[0]!.title, "Compare les deux parseurs avec [REDACTED]");
  assert.ok(parseHome({ ...home, live: [] }), "la page lit la réponse du lanceur");
});

test("sans projet, le moteur d'attente ne propose ni son dossier ni sa session", { timeout: 60_000 }, async t => {
  const running: Engines[] = [], root = temporary(t, running), project = join(root, "projet"), settings = join(root, "auth");
  mkdirSync(project);
  const environment = { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
    HARNESS_AUTH_DIR: settings, HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings, environment, envFile: join(root, "absent.env") });
  running.push(engines);
  // Rien à reprendre sans projet : le moteur d'attente démarre quand même.
  const waiting = engines.launchWaiting(["--resume"]);
  await waiting.ready;
  assert.ok(waiting.folder.startsWith(settings), "son dossier reste dans les réglages privés");
  assert.equal(statSync(waiting.folder).mode & 0o777, 0o700);
  const home = parseHome(await engines.home("principal"))!;
  assert.deepEqual([home.choosing, home.current, home.currentSession, home.live, home.folders, home.sessions], [true, undefined, undefined, [], [], []]);
  assert.deepEqual([engines.access()?.id, engines.access()?.waiting], ["principal", true], "la page sait qu'elle attend avant toute liste");
  const id = await engines.start({ folder: project });
  assert.deepEqual([engines.access()?.id, engines.access()?.waiting], [id, undefined], "recharger les réglages rejoint la session ouverte, pas l'attente");
  const chosen = parseHome(await engines.home(id))!;
  assert.deepEqual([chosen.choosing, chosen.current, chosen.live.length, chosen.folders.map(folder => folder.path)], [undefined, project, 1, [project]]);
});

test("la session d'un bot est une session ordinaire : nommée, comptée, et gardée si une fenêtre l'a montrée", { timeout: 120_000 }, async t => {
  const running: Engines[] = [], root = temporary(t, running), project = join(root, "projet"), settings = join(root, "auth");
  mkdirSync(project);
  const environment = { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", HARNESS_AUTH_DIR: settings, HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings, environment, envFile: join(root, "absent.env"), max: 2 }), ended: boolean[] = [];
  running.push(engines);
  const first = await engines.startFor({ folder: project, name: "Test de connexion" }, requested => ended.push(requested));
  const home = await engines.home() as { live: string[]; sessions: { id: string; name?: string }[] };
  assert.ok(home.live.includes(first.session));
  assert.equal(home.sessions.find(item => item.id === first.session)?.name, "Test de connexion");
  // Une fenêtre qui s'ouvre ne tombe pas sur elle : la personne n'a rien demandé.
  assert.equal(engines.access(), undefined);
  // Au prochain démarrage de la machine, le bot décidera de la sienne. Celle que la personne a montrée est à elle.
  assert.deepEqual([first.kept, engines.openList()], ["nothing", []]);
  const second = await engines.startFor({ folder: project, name: "Vue par la personne" }, requested => ended.push(requested));
  await assert.rejects(engines.startFor({ folder: project, name: "De trop" }, () => {}), /already has 2 sessions open/);
  engines.opened(engines.engineForSession(second.session)!, "fenetre");
  assert.equal(second.leave(), false);
  assert.deepEqual(engines.openList().map(item => item.id), [second.session]);
  assert.equal(first.leave(), true);
  await until(() => ended.length === 1);
  assert.deepEqual(ended, [true]);
  assert.ok(engines.engineForSession(second.session), "la session montrée reste ouverte");
});

test("un bot poursuit la suite que la personne a donnée à sa session, ou la précédente si rien n'y est enregistré", async t => {
  const running: Engines[] = [], root = temporary(t, running), project = join(root, "projet"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  mkdirSync(project);
  const session = (message: string, resumedFrom?: string) => {
    const log = new SessionLog({ cwd: project, mode: "chat", model: selector, environment, resumedFrom });
    let emit: (event: unknown) => void = () => {};
    log.onAgent({ subscribe(next: (event: unknown) => void) { emit = next; return () => {}; } } as never, "main");
    emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: message }] } });
    log.finish("finished");
    return log.identity.sessionId;
  };
  const save = (id: string) => { mkdirSync(join(root, "sessions", id, "resume"), { recursive: true }); writeFileSync(join(root, "sessions", id, "resume", "current.json"), "{}"); };
  const first = session("Mission du bot"), second = session("Message de la personne", first);
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(root, "auth"), environment, envFile: join(root, "absent.env"), max: 2 }), tried: (string | undefined)[] = [];
  engines.start = async ({ resume }) => { tried.push(resume); throw new Error("Engine stopped: Access not configured."); };
  const ask = () => engines.startFor({ folder: project, resume: first, name: "Session" }, () => {});
  // Aucune n'a de sauvegarde : rien à reprendre, et le service relancera la mission.
  await assert.rejects(ask(), /No saved session found to resume/);
  save(first);
  await assert.rejects(ask(), /Access not configured/);
  save(second);
  await assert.rejects(ask(), /Access not configured/);
  assert.deepEqual(tried, [first, second]);
  // Archivée, elle attend la personne : le bot sait à qui le demander.
  rememberFolder(join(root, "auth"), project);
  await engines.manageSessions("archive", [second]);
  await assert.rejects(ask(), /The person archived or deleted this session\. Only they can restore it/);
  assert.equal(tried.length, 2);
});

test("le journal et le lanceur reconnaissent un reçu accepté avant la première sauvegarde", async t => {
  const root = temporary(t), settings = join(root, "auth"), environment = { HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  rememberFolder(settings, root);
  const log = new SessionLog({ cwd: root, mode: "chat", model: selector, environment });
  const sessionId = log.identity.sessionId;
  log.finish("finished");
  const journal = () => readJournal(settings, sessionId, environment);
  assert.equal((await journal()).resumable, false);
  const store = await ExecutionStore.open(log.directory);
  try {
    store.admit(crypto.randomUUID(), "Analyse", { schemaVersion: 1, sessionId, providerSessionId: "p", model: selector,
      effort: "low", subagents: "enabled", maxDepth: 2 }, 1);
  } finally { await store.close(); }
  assert.equal((await journal()).resumable, true);
  assert.equal((await loadResume(environment.HARNESS_SESSION_LOG_DIR, root, sessionId)).pending?.prompt, "Analyse");
  const engines = new Engines({ origins: [], settings, environment });
  engines.launch = (_folder, flags) => { assert.deepEqual(flags, ["--resume", sessionId]); throw new Error("Launch reached"); };
  await assert.rejects(engines.start({ folder: root, resume: sessionId }), /Launch reached/);
});

test("le lanceur lance un moteur dans un autre dossier et les arrête tous avec lui", { timeout: 120_000 }, async t => {
  const running: Engines[] = [], root = temporary(t, running), project = join(root, "projet");
  mkdirSync(project);
  const environment = { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
    HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(root, "auth"), environment, envFile: join(root, "absent.env"), max: 2 });
  const pids: (number | undefined)[] = [];
  running.push(engines);
  const principal = engines.launch(root);
  pids.push(principal.process.pid);
  await principal.ready;
  const id = await engines.start({ folder: project });
  assert.notEqual(id, "principal");
  const other = engines.access(id);
  assert.match(other?.url ?? "", /^ws:\/\/127\.0\.0\.1:\d+\/$/);
  assert.notDeepEqual(other, engines.access("principal"));
  const home = await engines.home(id) as { current?: string; currentSession?: string; live: string[]; folders: { path: string }[] };
  assert.equal(home.current, project);
  assert.ok(home.currentSession && home.live.includes(home.currentSession));
  assert.equal(engines.engineForSession(home.currentSession), id);
  assert.equal(other?.sessionId, home.currentSession);
  assert.ok(home.folders.some(folder => folder.path === project), "le dossier lancé est retenu");
  assert.equal(await engines.start({ folder: project, resume: home.currentSession }), id, "une session ouverte n'est pas reprise deux fois");
  await assert.rejects(engines.start({ folder: root, resume: home.currentSession }), /Unknown session/, "la session appartient à son dossier");
  const children = (engines as unknown as { engines: Map<string, { process: ChildProcess; exited: Promise<number> }> }).engines;
  // La session devient passée : son moteur s'arrête.
  const first = children.get(id)!;
  first.process.kill("SIGTERM");
  await first.exited;
  // Le journal sans sauvegarde reste lisible, mais deux demandes simultanées ne doivent lancer aucun moteur.
  const spawned = children.size, launch = engines.launch.bind(engines);
  let launches = 0;
  engines.launch = (...args) => { launches++; return launch(...args); };
  const [again, twice] = await Promise.allSettled([engines.start({ folder: project, resume: home.currentSession }), engines.start({ folder: project, resume: home.currentSession })]);
  assert.equal(launches, 0, "aucun moteur pour un journal seul");
  for (const outcome of [again, twice]) {
    assert.equal(outcome.status, "rejected");
    assert.match(String((outcome as PromiseRejectedResult).reason), /No saved session found to resume/, "la page reçoit la raison du lanceur");
  }
  await until(() => children.size === spawned);
  await engines.start({ folder: project });
  await engines.start({ folder: project });
  await assert.rejects(engines.start({ folder: project }), /already has 2 sessions open/);
  for (const engine of children.values()) pids.push(engine.process.pid);
  // Le premier moteur du projet est sorti ; restent le principal et deux sessions.
  assert.equal(new Set(pids).size, 3);
  principal.process.kill("SIGKILL");
  await principal.exited;
  const [next] = children.keys();
  assert.notEqual(next, "principal");
  assert.ok(next && alive(children.get(next)?.process.pid));
  assert.deepEqual(engines.access(), engines.access(next));
  pids.push(first.process.pid);
  await engines.stop();
  assert.ok(pids.length === 5 && pids.every(pid => !alive(pid)), "aucun moteur ne survit au lanceur");
  await assert.rejects(engines.start({ folder: project }), /shutting down/, "plus aucun lancement après l'arrêt");
});

test("Le même navigateur rouvre une adresse simple tant que le lanceur et le moteur vivent", timeout, async t => {
  const root = temporary(t);
  const principal = { url: "ws://127.0.0.1:4999/", token: "a".repeat(64) };
  const engines: Record<string, EngineAccess> = { principal, m1: { url: "ws://127.0.0.1:5000/", token: "b".repeat(64) } };
  const server = await startGuiServer({ root, engine: id => engines[id ?? "principal"],
    supervisor: { async home(engine) { return { engine }; }, async journal() { return {}; }, async start() { return "m1"; } } });
  t.after(() => server.close());
  const origin = server.origins[0]!;
  const post = (body: unknown, from = origin, path = "/api/session") => http(server.port, path,
    { method: "POST", headers: { Origin: from, Host: new URL(from).host, "Content-Type": "application/json", Connection: "close" }, body: JSON.stringify(body) });
  const key = new URL(server.mintLink("principal")).hash.slice(5);
  assert.equal((await post({ engine: "m1", key })).status, 403);
  const first = await post({ engine: "principal", key });
  const { reopen, launcher } = JSON.parse(first.body);
  assert.match(reopen, /^[0-9a-f]{64}$/);
  assert.notEqual(reopen, principal.token);
  assert.notEqual(reopen, launcher);
  assert.equal((await post({ key })).status, 403);
  const request = { engine: "principal", reopen };
  const again = await post(request);
  assert.equal(again.status, 200);
  assert.equal(again.headers["cache-control"], "no-store");
  const second = JSON.parse(again.body);
  assert.equal(second.token, principal.token);
  assert.notEqual(second.launcher, launcher);
  assert.equal((await post({ launcher: second.launcher }, origin, "/api/home")).status, 200);
  assert.equal((await post({ launcher: reopen }, origin, "/api/home")).status, 403);
  assert.equal((await post(request, server.origins[1])).status, 403);
  for (const invalid of [{ engine: "principal" }, { reopen }, { ...request, engine: "m1" },
    { ...request, reopen: "0".repeat(64) }, { ...request, key }]) assert.equal((await post(invalid)).status, 403);
  engines.principal = { ...principal, token: "c".repeat(64) };
  assert.equal((await post(request)).status, 403);
  engines.principal = principal;
  assert.equal((await post(request)).status, 200);
  const pending = new URL(server.mintLink("principal")).hash.slice(5);
  const close = t.mock.method(Server.prototype, "close");
  server.restart();
  assert.equal(close.mock.callCount(), 0, "le redémarrage ne doit pas libérer le port, même brièvement");
  close.mock.restore();
  assert.equal(server.origins[0], origin);
  assert.equal((await post(request)).status, 403);
  assert.equal((await post({ engine: "principal", key: pending })).status, 403);
  assert.equal((await post({ launcher: second.launcher }, origin, "/api/home")).status, 403);
  const fresh = new URL(server.mintLink("principal")).hash.slice(5);
  assert.equal((await post({ engine: "principal", key: fresh })).status, 200);
});

test("Le navigateur isole les droits de réouverture des moteurs et des profils", async () => {
  const shared = new Map<string, string>();
  const browser = { getItem: (k: string) => shared.get(k) ?? null, setItem: (k: string, v: string) => { shared.set(k, v); } };
  const key = "a".repeat(64), token = "b".repeat(64), launcher = "c".repeat(64);
  const access = { url: "ws://127.0.0.1:5000/", token, launcher };
  const rights = new Map([["principal", "d".repeat(64)], ["m1", "e".repeat(64)]]);
  const send = async (data: { engine: string; key?: string; reopen?: string }) => {
    const reopen = rights.get(data.engine);
    if (!reopen || (data.key !== key && data.reopen !== reopen)) return;
    return { ...access, reopen };
  };
  assert.equal(await pageAccess("principal", undefined, browser, send), undefined);
  for (const id of rights.keys()) assert.deepEqual(await pageAccess(id, key, browser, send), access);
  assert.deepEqual([...shared.values()], [...rights.values()]);
  assert.deepEqual(await pageAccess("principal", undefined, browser, send), access);
  assert.equal(await pageAccess("principal", undefined, undefined, send), undefined);
  const blocked = { getItem() { throw Error(); }, setItem() { throw Error(); } };
  assert.deepEqual(await pageAccess("principal", key, blocked, send), access);
  assert.equal(await pageAccess("principal", undefined, blocked, send), undefined);
  assert.equal(await pageAccess("principal", undefined, browser, async () => undefined), undefined);
  assert.deepEqual(await pageAccess("principal", "f".repeat(64), browser, send), undefined);
});

test("le lanceur ouvre la fenêtre de choix de dossier du système pour une page autorisée", timeout, async t => {
  const base = temporary(t), dist = join(base, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>Octave</title>");
  const engines: Record<string, EngineAccess> = { principal: { url: "ws://127.0.0.1:4999/", token: "a".repeat(64) } };
  const asked: string[] = [];
  let next: (signal: AbortSignal) => Promise<string | undefined> = async () => base;
  const supervisor = { async home() { return { folders: [], sessions: [], live: [] }; }, async journal() { return {}; }, async start() { return "principal"; },
    pickFolder(engine: string, signal: AbortSignal) { asked.push(engine); return next(signal); } };
  const server = await startGuiServer({ root: dist, engine: id => engines[id ?? "principal"], supervisor });
  t.after(() => server.close());
  const origin = server.origins[0]!;
  const post = (path: string, body: unknown) => http(server.port, path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const { launcher } = JSON.parse((await post("/api/session", { key: /#cle=([0-9a-f]{64})$/.exec(server.mintLink("principal"))![1] })).body) as { launcher: string };

  assert.deepEqual([(await post("/api/pick-folder", {})).status, (await post("/api/pick-folder", { launcher: "c".repeat(64) })).status], [403, 403]);
  assert.deepEqual(asked, [], "aucune fenêtre pour une page sans secret");

  const chosen = await post("/api/pick-folder", { launcher });
  assert.deepEqual([chosen.status, JSON.parse(chosen.body)], [200, { folder: base }]);
  assert.deepEqual(asked, ["principal"], "la fenêtre part du moteur de la page");
  next = async () => undefined;
  assert.deepEqual(JSON.parse((await post("/api/pick-folder", { launcher })).body), { cancelled: true });
  next = async () => { throw new Error("A folder picker is already open."); };
  const failed = await post("/api/pick-folder", { launcher });
  assert.deepEqual([failed.status, failed.body], [422, "A folder picker is already open."]);

  // Une page qui abandonne sa demande ferme la fenêtre.
  let aborted: () => void = () => {};
  const closed = new Promise<void>(done => { aborted = done; });
  next = signal => new Promise(done => { signal.addEventListener("abort", () => { aborted(); done(undefined); }, { once: true }); });
  const pending = request({ host: "127.0.0.1", port: server.port, path: "/api/pick-folder", method: "POST", headers: { Origin: origin, "Content-Type": "application/json" } });
  pending.on("error", () => {});
  pending.end(JSON.stringify({ launcher }));
  await until(() => asked.length === 4);
  pending.destroy();
  await closed;

  const bare = await startGuiServer({ root: dist, engine: id => engines[id ?? "principal"], supervisor: { ...supervisor, pickFolder: undefined } });
  t.after(() => bare.close());
  const reply = await http(bare.port, "/api/session", { method: "POST", headers: { Origin: bare.origins[0]!, "Content-Type": "application/json" },
    body: JSON.stringify({ key: /#cle=([0-9a-f]{64})$/.exec(bare.mintLink("principal"))![1] }) });
  const refused = await http(bare.port, "/api/pick-folder", { method: "POST", headers: { Origin: bare.origins[0]!, "Content-Type": "application/json" },
    body: JSON.stringify({ launcher: (JSON.parse(reply.body) as { launcher: string }).launcher }) });
  assert.equal(refused.status, 404, "sans sélecteur, la page saisit le chemin");
});

test("la fenêtre de choix de dossier rend un vrai dossier, ou rien quand on l'annule", timeout, async t => {
  const root = temporary(t), file = join(root, "note.txt"), start = join(root, "départ ; \"x\"");
  mkdirSync(start);
  writeFileSync(file, "x");
  const calls: { command: string; args: string[]; signal: AbortSignal }[] = [];
  let reply: (signal: AbortSignal) => Promise<DialogOutcome> = async () => ({ code: 0, stdout: `${root}/\n`, stderr: "" });
  const picker = createFolderPicker({ platform: "darwin", run: (command, args, signal) => { calls.push({ command, args, signal }); return reply(signal); } });

  assert.equal(await picker.pick(start), root, "le chemin rendu par la fenêtre, résolu");
  const script = calls[0]!.args.filter((_, index, args) => args[index - 1] === "-e");
  assert.equal(calls[0]!.command, "osascript");
  assert.ok(script.length > 0 && script.every(line => !line.includes(start)), "le dossier de départ n'entre pas dans le script");
  assert.equal(calls[0]!.args.at(-1), start, "il arrive en argument");
  reply = async () => ({ code: 1, stdout: "", stderr: "execution error: User canceled. (-128)" });
  assert.equal(await picker.pick(), undefined, "annuler ne rend rien");
  reply = async () => ({ code: 0, stdout: `${file}\n`, stderr: "" });
  await assert.rejects(picker.pick(), /not a folder/);
  reply = async () => ({ code: 0, stdout: `${join(root, "disparu")}\n`, stderr: "" });
  await assert.rejects(picker.pick(), /not found/);
  reply = async () => ({ code: 1, stdout: "", stderr: "execution error: autre (-1700)" });
  await assert.rejects(picker.pick(), /picker failed/);

  // Une fenêtre à la fois ; la page qui abandonne, l'arrêt du lanceur ou le délai la ferment.
  reply = signal => new Promise(done => signal.addEventListener("abort", () => done({ code: null, stdout: "", stderr: "" }), { once: true }));
  const left = new AbortController();
  const first = picker.pick(undefined, left.signal);
  await assert.rejects(picker.pick(), /already open/);
  left.abort();
  assert.equal(await first, undefined);
  assert.ok(calls.at(-1)!.signal.aborted, "la fenêtre est fermée");
  const second = picker.pick();
  picker.close();
  assert.equal(await second, undefined, "l'arrêt du lanceur ferme la fenêtre");
  assert.equal(await createFolderPicker({ platform: "darwin", timeoutMs: 20, run: (_command, _args, signal) => reply(signal) }).pick(), undefined, "une fenêtre oubliée se ferme seule");
  reply = async () => ({ code: 0, stdout: `${root}\n`, stderr: "" });
  assert.equal(await picker.pick(), root, "un nouveau choix reste possible");

  // Linux : zenity, puis kdialog s'il manque ; ailleurs, le chemin se saisit.
  const tried: string[] = [];
  const display = { DISPLAY: ":0" };
  const linux = createFolderPicker({ platform: "linux", environment: display, run: async command => { tried.push(command); return command === "zenity" ? { code: null, stdout: "", stderr: "", missing: true } : { code: 0, stdout: `${root}\n`, stderr: "" }; } });
  assert.equal(await linux.pick(start), root);
  assert.deepEqual(tried, ["zenity", "kdialog"]);
  assert.deepEqual(folderDialogs("linux", start).map(dialog => dialog.args.at(-1)), [`--filename=${start}/`, start]);
  await assert.rejects(createFolderPicker({ platform: "linux", environment: display, run: async () => ({ code: null, stdout: "", stderr: "", missing: true }) }).pick(), /No folder picker found/);
  await assert.rejects(createFolderPicker({ platform: "linux", environment: {}, run: async () => assert.fail("aucune fenêtre sans affichage") }).pick(), /requires a graphical display/);
  await assert.rejects(createFolderPicker({ platform: "freebsd", run: async () => assert.fail("aucune fenêtre") }).pick(), /no folder picker/);

  // Le script AppleScript se compile, sans ouvrir de fenêtre.
  if (process.platform === "darwin") {
    const compiled = spawnSync("osacompile", [...folderDialogs("darwin").flatMap(dialog => dialog.args), "-o", join(root, "choix.scpt")], { encoding: "utf8" });
    assert.equal(compiled.status, 0, compiled.stderr);
  }
  // L'exécution réelle, sans fenêtre : sortie lue, commande absente reconnue.
  assert.deepEqual(await runDialog(process.execPath, ["-e", "process.stdout.write('/tmp\\n')"], new AbortController().signal), { code: 0, stdout: "/tmp\n", stderr: "" });
  assert.equal((await runDialog(join(root, "absente"), [], new AbortController().signal)).missing, true);
});

test("une nouvelle session démarre sur le modèle et l'effort choisis, sinon sur ceux annoncés par défaut", { timeout: 120_000 }, async t => {
  const running: Engines[] = [], root = temporary(t, running), project = join(root, "projet"), auth = join(root, "auth"), envFile = join(root, ".env.local");
  mkdirSync(project);
  // Défauts annoncés : options du moteur, PI_MODEL de l'environnement puis du fichier, préférences, réglage d'origine.
  assert.deepEqual(sessionDefaults({ environment: {}, settings: auth }), { model: DEFAULT_MODEL, effort: "medium" });
  writePreferences(auth, { model: "openai/gpt-4.1", effort: "low" });
  assert.deepEqual(sessionDefaults({ environment: {}, settings: auth }), { model: "openai/gpt-4.1", effort: "low" });
  writeFileSync(envFile, "PI_MODEL=gpt-4.1-mini\n");
  assert.deepEqual(sessionDefaults({ environment: {}, envFile, settings: auth }), { model: "openai/gpt-4.1-mini", effort: "low" }, "sans fournisseur : OpenAI");
  assert.equal(sessionDefaults({ environment: { PI_MODEL: "openai/modele-inexistant" }, settings: auth }).model, DEFAULT_MODEL, "comme le moteur, un PI_MODEL inconnu laisse le réglage d'origine");
  assert.equal(sessionDefaults({ environment: { PI_MODEL: "openai/gpt-4o" }, envFile, settings: auth }).model, "openai/gpt-4o", "l'environnement passe avant le fichier");
  assert.deepEqual(sessionDefaults({ flags: ["--model", "openai/gpt-4o-mini", "--effort", "high"], environment: { PI_MODEL: "openai/gpt-4o" }, settings: auth }),
    { model: "openai/gpt-4o-mini", effort: "high" });
  writePreferences(auth, { model: "openai/modele-inexistant", effort: "énorme" });
  assert.deepEqual(sessionDefaults({ environment: {}, settings: auth }), { model: DEFAULT_MODEL, effort: "medium" }, "une préférence inconnue ne s'annonce pas");
  assert.deepEqual(parseHome({ folders: [], sessions: [], live: [], defaults: { model: "openai/gpt-4o", effort: "high" } })?.defaults, { model: "openai/gpt-4o", effort: "high" });
  assert.equal(parseHome({ folders: [], sessions: [], live: [], defaults: { model: 3 } })?.defaults, undefined);

  // Le choix remplace celui de la ligne de commande ; il ne vaut ni pour une reprise ni hors du catalogue des efforts.
  // Une reprise garde son modèle et son effort, même lancée avec --model ou --effort.
  assert.deepEqual(choiceFlags(["--compaction", "off"], {}), ["--compaction", "off"]);
  assert.deepEqual(choiceFlags(["--model", "openai/a", "--effort", "low", "--compaction", "off"], { resume: "x" }), ["--compaction", "off"]);
  assert.deepEqual(choiceFlags(["--model", "openai/a", "--compaction", "off"], { model: "openai/b", effort: "low" }), ["--compaction", "off", "--model", "openai/b", "--effort", "low"]);
  for (const [request, reason] of [[{ resume: "x", model: "openai/b" }, /resumed session/], [{ model: "--resume" }, /Invalid model/], [{ model: "sans-fournisseur" }, /Invalid model/],
    [{ effort: "énorme" }, /Invalid effort/]] as const) assert.throws(() => choiceFlags([], request), reason);

  // La page transmet son choix tel quel : le lanceur seul le valide.
  const dist = join(root, "dist"), started: unknown[] = [];
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>Octave</title>");
  const server = await startGuiServer({ root: dist, engine: () => ({ url: "ws://127.0.0.1:4999/", token: "a".repeat(64) }), supervisor: {
    async home() { return {}; }, async journal() { return {}; }, async start(request) { started.push(request); return "principal"; } } });
  t.after(() => server.close());
  const post = (path: string, body: unknown) => http(server.port, path, { method: "POST", headers: { Origin: server.origins[0]!, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const { launcher } = JSON.parse((await post("/api/session", { key: /#cle=([0-9a-f]{64})$/.exec(server.mintLink("principal"))![1] })).body) as { launcher: string };
  assert.equal((await post("/api/start", { launcher, folder: project, model: "openai/gpt-4o", effort: "low" })).status, 200);
  assert.deepEqual((await Promise.all([post("/api/start", { launcher, folder: project, model: 3 }), post("/api/start", { launcher, folder: project, effort: ["low"] })])).map(reply => reply.status), [400, 400]);
  assert.deepEqual(started, [{ folder: project, model: "openai/gpt-4o", effort: "low" }]);

  // Un vrai moteur démarre sur le choix, avant PI_MODEL et les préférences.
  writePreferences(auth, { model: "openai/gpt-4.1", effort: "medium" });
  const environment = { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
    HARNESS_AUTH_DIR: auth, HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: auth, environment, envFile: join(root, "absent.env") });
  running.push(engines);
  assert.deepEqual((await engines.home("principal") as { defaults: unknown }).defaults, { model: selector, effort: "medium" }, "l'accueil annonce le défaut du moteur");
  const settings = async (id: string) => {
    const access = engines.access(id)!;
    const socket = new WebSocket(`${access.url}?token=${access.token}`);
    t.after(() => socket.terminate());
    return new Promise<{ model: string; effort: string }>((done, fail) => {
      socket.on("message", data => { const frame = JSON.parse(String(data)) as { type: string; settings?: { model: string; effort: string } }; if (frame.type === "settings") done(frame.settings!); });
      socket.on("error", fail);
    });
  };
  const chosen = await engines.start({ folder: project, model: "openai/gpt-4o-mini", effort: "low" });
  assert.deepEqual(await settings(chosen).then(({ model, effort }) => ({ model, effort })), { model: "openai/gpt-4o-mini", effort: "low" });
  const plain = await engines.start({ folder: project });
  assert.deepEqual(await settings(plain).then(({ model, effort }) => ({ model, effort })), { model: selector, effort: "medium" }, "sans choix, le défaut annoncé");

  const children = (engines as unknown as { engines: Map<string, unknown> }).engines, before = children.size;
  await assert.rejects(engines.start({ folder: project, model: "openai/modele-inexistant" }), /Unknown model/, "un modèle inconnu arrête le lancement");
  await assert.rejects(engines.start({ folder: project, effort: "énorme" }), /Invalid effort/);
  const session = (await engines.home(chosen) as { currentSession: string }).currentSession;
  await assert.rejects(engines.start({ folder: project, resume: session, model: "openai/gpt-4o" }), /resumed session/);
  await until(() => children.size === before);
  await engines.stop();
  await assert.rejects(engines.pickFolder(chosen), /shutting down/, "aucune fenêtre ne s'ouvre pendant l'arrêt du lanceur");
});
