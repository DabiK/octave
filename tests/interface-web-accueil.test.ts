import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import test from "node:test";
import type { TestContext } from "node:test";
import { readHome, rememberFolder } from "../gui/server/home.ts";
import { createLinkOffer, Engines } from "../gui/server/launch.ts";
import { startGuiServer } from "../gui/server/static.ts";
import type { EngineAccess } from "../gui/server/static.ts";
import { parseHome } from "../gui/src/protocol/launcher.ts";
import { pageAccess } from "../gui/src/protocol/access.ts";
import { SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 60_000 };
const selector = "openai/gpt-4.1-mini";

function temporary(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-accueil-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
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
  const link = (JSON.parse(start.body) as { link: string }).link;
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
  const root = temporary(t), file = join(root, "fichier.txt");
  writeFileSync(file, "x");
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(root, "reglages"), environment: { HARNESS_SESSION_LOG_DIR: join(root, "sessions") } });
  t.after(() => engines.stop());
  const cases: [{ folder: string; resume?: string }, RegExp][] = [
    [{ folder: "relatif/projet" }, /absolu/], [{ folder: join(root, "absent") }, /introuvable/], [{ folder: file }, /pas un dossier/],
    [{ folder: "" }, /invalide/], [{ folder: `${root}\0` }, /invalide/],
    [{ folder: root, resume: "../../etc" }, /Session inconnue/], [{ folder: root, resume: "00000000-0000-4000-8000-000000000000" }, /Session inconnue/],
  ];
  for (const [request, reason] of cases) await assert.rejects(engines.start(request), reason, JSON.stringify(request));
  assert.equal(engines.first, undefined, "aucun moteur lancé");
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

test("le lanceur lance un moteur dans un autre dossier et les arrête tous avec lui", { timeout: 120_000 }, async t => {
  const root = temporary(t), project = join(root, "projet");
  mkdirSync(project);
  const environment = { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
    HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(root, "auth"), environment, envFile: join(root, "absent.env"), max: 2 });
  const pids: (number | undefined)[] = [];
  t.after(async () => { await engines.stop("SIGKILL"); });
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
  assert.ok(home.folders.some(folder => folder.path === project), "le dossier lancé est retenu");
  assert.equal(await engines.start({ folder: project, resume: home.currentSession }), id, "une session ouverte n'est pas reprise deux fois");
  await assert.rejects(engines.start({ folder: root, resume: home.currentSession }), /Session inconnue/, "la session appartient à son dossier");
  const children = (engines as unknown as { engines: Map<string, { process: ChildProcess; exited: Promise<number> }> }).engines;
  // La session devient passée : son moteur s'arrête.
  const first = children.get(id)!;
  first.process.kill("SIGTERM");
  await first.exited;
  // Session sans tour, donc sans sauvegarde : le moteur refuse la reprise. Les deux demandes simultanées partagent un seul moteur et sa raison.
  const spawned = children.size, launch = engines.launch.bind(engines);
  let launches = 0;
  engines.launch = (...args) => { launches++; return launch(...args); };
  const [again, twice] = await Promise.allSettled([engines.start({ folder: project, resume: home.currentSession }), engines.start({ folder: project, resume: home.currentSession })]);
  assert.equal(launches, 1, "deux reprises d'une session passée n'ouvrent qu'un moteur");
  for (const outcome of [again, twice]) {
    assert.equal(outcome.status, "rejected");
    assert.match(String((outcome as PromiseRejectedResult).reason), /Aucune sauvegarde de reprise trouvée/, "la page reçoit la raison du moteur");
  }
  await until(() => children.size === spawned);
  await engines.start({ folder: project });
  await engines.start({ folder: project });
  await assert.rejects(engines.start({ folder: project }), /2 sessions déjà ouvertes/);
  for (const engine of children.values()) pids.push(engine.process.pid);
  // Le moteur refusé et le premier sont sortis ; restent le principal et deux sessions.
  assert.equal(new Set(pids).size, 3);
  principal.process.kill("SIGKILL");
  await principal.exited;
  assert.notEqual(engines.first?.id, "principal");
  assert.ok(engines.first && alive(engines.first.process.pid));
  assert.deepEqual(engines.access(), engines.first.access);
  pids.push(first.process.pid);
  await engines.stop();
  assert.ok(pids.length === 5 && pids.every(pid => !alive(pid)), "aucun moteur ne survit au lanceur");
  await assert.rejects(engines.start({ folder: project }), /arrêt/, "plus aucun lancement après l'arrêt");
});

test("Le même navigateur rouvre une adresse simple tant que le lanceur et le moteur vivent", timeout, async t => {
  const root = temporary(t);
  const principal = { url: "ws://127.0.0.1:4999/", token: "a".repeat(64) };
  const engines: Record<string, EngineAccess> = { principal, m1: { url: "ws://127.0.0.1:5000/", token: "b".repeat(64) } };
  const start = (port?: number) => startGuiServer({ root, port, engine: id => engines[id ?? "principal"],
    supervisor: { async home(engine) { return { engine }; }, async journal() { return {}; }, async start() { return "m1"; } } });
  let server = await start();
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
  await server.close();
  server = await start(server.port);
  assert.equal((await post(request)).status, 403);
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

test("Entrée donne un lien utilisable dans un autre navigateur", async () => {
  const opened: string[] = [], printed: string[] = [];
  const first = "http://127.0.0.1:5000/?moteur=principal#cle=" + "a".repeat(64);
  const next = first.replace(/a{64}$/, "b".repeat(64));
  const offer = createLinkOffer(true, line => printed.push(line), async link => { opened.push(link); return true; });
  await offer(first);
  await offer(next);
  assert.deepEqual(opened, [first]);
  assert.ok(!printed[0]?.includes("#cle="));
  assert.ok(printed[1]?.includes(next));
  const manual = createLinkOffer(false, line => printed.push(line), async () => assert.fail("Ouverture inattendue"));
  await manual(first);
  assert.ok(printed[2]?.includes(first));
});
