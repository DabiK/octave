import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { ENGINE_WORKER } from "../gui/server/engine-worker.ts";
import { resolvePage, startGuiServer } from "../gui/server/static.ts";
import type { EngineAccess } from "../gui/server/static.ts";
import { createLauncher, takePending } from "../gui/src/protocol/launcher.ts";
import { BOT_VIEWS, formatRoute, parseRoute } from "../gui/src/app/route.ts";
import { markReload, otherSessionStep } from "../gui/src/app/session-route.ts";

const first = "11111111-1234-1234-1234-123456789abc";
const second = "22222222-1234-1234-1234-123456789abc";
const previous = "33333333-1234-1234-1234-123456789abc";
const base = `/sessions/${second}`;
const agent = "child:1/été ?#&+";
const encoded = encodeURIComponent(agent);

test("chaque vue retrouve son adresse, sa section, son agent et son numéro de cellule", () => {
  for (const address of ["/", "/?moteur=m2", "/sessions/new", base, `${base}/panel`, `${base}/agents`, `${base}/agents/${encoded}`, `${base}/cells`,
    `${base}/cells?agent=`, `${base}/cells?agent=${encoded}`, `${base}/cells/2`, `${base}/cells/2?agent=main`,
    `${base}/cells/2?agent=main&thread=${encoded}`, `${base}/lots?thread=${encoded}`,
    `${base}/variables`, `${base}/variables?agent=${encoded}`, `${base}/lots`, `${base}/branches`, `${base}/workflows`, `${base}/workflows?thread=${encoded}`,
    "/introduction", "/introduction/agents", "/settings", "/settings/setup", "/settings/providers", "/settings/model", "/settings/sandbox", "/settings/appearance"]) {
    const url = new URL(address, "http://localhost");
    const route = parseRoute(url.pathname, url.search);
    assert.notEqual(route.page, "unknown", address);
    assert.equal(formatRoute(route), address);
  }
  assert.deepEqual(parseRoute(`${base}/agents/${encoded}`, ""), { page: "session", view: "agents", sessionId: second, agentId: agent });
  assert.deepEqual(parseRoute(`${base}/cells/42`, `?agent=${encoded}`), { page: "session", view: "cells", sessionId: second, agentId: agent, cell: 42 });
});

test("Plugins est global, même depuis les anciens liens du panneau, sans changer les adresses des canaux", () => {
  assert.ok(!BOT_VIEWS.some(view => String(view) === "plugins"));
  assert.deepEqual(parseRoute("/plugins", ""), { page: "plugins" });
  const iris = { page: "plugins", bot: "iris" } as const;
  assert.deepEqual(parseRoute("/bots/iris/plugins", ""), iris);
  assert.deepEqual(parseRoute(`${base}/bot/plugins`, ""), { page: "plugins", botSession: second });
  assert.equal(formatRoute(iris), "/plugins?bot=iris");
  assert.deepEqual(parseRoute("/plugins", "?bot=iris"), iris);
  assert.equal(parseRoute("/plugins", "?bot=../bad").page, "unknown");
  for (const path of ["/bots/iris/connections", `${base}/bot/connections/gmail`]) {
    const route = parseRoute(path, "");
    assert.notEqual(route.page, "unknown");
    assert.equal(formatRoute(route), path);
  }
});

test("un bot tout juste créé garde son adresse pendant qu'on lui propose un canal", () => {
  assert.deepEqual(parseRoute("/bots/new", ""), { page: "new-bot" });
  assert.deepEqual(parseRoute("/bots/new", "?bot=b_1f"), { page: "new-bot", bot: "b_1f" });
  assert.equal(formatRoute({ page: "new-bot", bot: "b_1f" }), "/bots/new?bot=b_1f");
  assert.equal(parseRoute("/bots/new", "?bot=../bad").page, "unknown");
});

test("une adresse mal formée ou une vue inconnue ne désigne aucune session", () => {
  for (const path of ["/inconnue", "/sessions", "/sessions/m2", "/sessions/new/cells", `/sessions/${second.slice(1)}`,
    `${base}/autre`, `${base}/agents/`, `${base}/agents/%zz`, `${base}/agents/a/b`, `${base}/cells/0`, `${base}/cells/-1`,
    `${base}/cells/2.5`, `${base}/cells/2/suite`, `${base}/lots/abc`, "/settings/inconnu", "/settings/model/suite", "/introduction/autre", "/introduction/agents/suite"]) {
    const route = parseRoute(path, "?agent=main");
    assert.equal(route.page, "unknown", path);
    assert.equal(formatRoute(route), path + "?agent=main");
  }
});

function directoryFixture() {
  const engines: Record<string, EngineAccess> = {
    principal: { id: "principal", sessionId: first, url: "ws://127.0.0.1:5001/", token: "a".repeat(64) },
    m2: { id: "m2", sessionId: second, url: "ws://127.0.0.1:5002/", token: "b".repeat(64) },
  };
  const directory = {
    engine: (id = "principal") => engines[id],
    engineForSession: (session: string) => session === second || session === previous ? "m2" : session === first ? "principal" : undefined,
  };
  return { engines, directory };
}

test("la résolution d'une adresse sépare l'identité publique du moteur et ses secrets", () => {
  const { engines, directory } = directoryFixture();
  const page = (path: string) => resolvePage(new URL(path, "http://localhost"), directory);
  assert.equal(page("/").redirect, `/sessions/${first}`);
  assert.equal(page("/?moteur=m2").redirect, base);
  assert.equal(page(`/sessions/${previous}/cells/2?agent=a%2Fb`).redirect, base + "/cells/2?agent=a%2Fb");
  const live = page(base + "/lots?moteur=principal");
  assert.equal(live.url, engines.m2!.url);
  assert.match(live.meta, /content="m2".*content="vivante"/s);
  assert.ok(!JSON.stringify(live).includes(engines.m2!.token));
  const past = page(`/sessions/${crypto.randomUUID()}`);
  assert.equal(past.url, engines.principal!.url);
  assert.match(past.meta, /content="defaut"/);
  assert.equal(page("/settings").url, engines.principal!.url);
  assert.equal(page("/introduction/agents").url, engines.principal!.url);
  assert.match(page("/?moteur=m%22%3E%3Cscript%3E%26").meta, /content="m&quot;&gt;&lt;script&gt;&amp;"/);
  assert.equal(page("/?moteur=absent").url, null);
  delete engines.principal;
  assert.equal(page("/").redirect, undefined);
});

async function serve(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-adresses-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "index.html"), "<!doctype html><head><title>Octave</title></head><body>Page</body>");
  const { engines, directory } = directoryFixture();
  const server = await startGuiServer({ root, ...directory });
  t.after(() => server.close());
  const origin = server.origins[0]!;
  const get = (path: string, method = "GET") => fetch(origin + path, { method, redirect: "manual" });
  return { server, engines, origin, get };
}

test("les vues et adresses inconnues reçoivent la page, les fichiers et les API absents restent introuvables", async t => {
  const { get } = await serve(t);
  for (const path of ["/sessions/new", "/settings/model", "/inconnu", "/sessions/faux/cells", `/sessions/${crypto.randomUUID()}/lots`]) {
    const page = await get(path);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy")!, /connect-src 'self' ws:\/\/127\.0\.0\.1:5001;/);
    assert.match(await page.text(), /<meta name="octave-correspondance" content="defaut">.*<body>Page/s);
    const head = await get(path, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), page.headers.get("content-length"));
    assert.equal(await head.text(), "");
  }
  for (const path of ["/assets/absent", "/assets/absent.js", "/absent.xyz", "/api/absente"]) assert.equal((await get(path)).status, 404);
});

test("la CSP et les trois indications publiques désignent uniquement le moteur de l'adresse", async t => {
  const { get, engines } = await serve(t);
  const page = await get(`${base}/cells/1?moteur=principal`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy")!, /connect-src 'self' ws:\/\/127\.0\.0\.1:5002;/);
  const body = await page.text();
  assert.match(body, /<head>\s*<meta name="octave-moteur" content="m2">/);
  assert.ok(body.includes(`<meta name="octave-session" content="${second}">`));
  assert.match(body, /<meta name="octave-correspondance" content="vivante">.*<\/head>/s);
  for (const { token } of Object.values(engines)) assert.ok(!body.includes(token));
  const escaped = await get("/?moteur=" + encodeURIComponent('m"><script>&'));
  assert.equal(escaped.status, 200);
  assert.match(await escaped.text(), /content="m&quot;&gt;&lt;script&gt;&amp;"/);
  assert.match(escaped.headers.get("content-security-policy")!, /connect-src 'self';/);
});

test("la racine, les anciens liens et les reprises redirigent vers le journal servi", async t => {
  const { get, engines } = await serve(t);
  const suffix = "/cells/3?agent=child%3A1%2F2&x=abc";
  for (const [path, destination] of [["/", `/sessions/${first}`], ["/?moteur=m2", base], [`/sessions/${previous}${suffix}`, base + suffix]] as const) {
    const page = await get(path);
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), destination);
    assert.equal(page.headers.get("cache-control"), "no-store");
  }
  delete engines.principal;
  assert.equal((await get("/")).status, 200);
});

test("le lien d'ouverture porte la session connue, sinon le moteur, et sa clé reste dans le fragment", async t => {
  const { server, engines, origin } = await serve(t);
  const link = new URL(server.mintLink("m2"));
  assert.equal(link.origin, origin);
  assert.equal(link.pathname + link.search, base);
  assert.match(link.hash, /^#cle=[a-f0-9]{64}$/);
  assert.ok(!link.href.includes(engines.m2!.token));
  delete engines.m2!.sessionId;
  assert.match(server.mintLink("m2"), /\/\?moteur=m2#cle=[a-f0-9]{64}$/);
});

test("le premier message est réservé au moteur et au journal lancés, même après réutilisation du nom du moteur", async t => {
  const origin = "http://127.0.0.1:5000", hash = "#cle=" + "a".repeat(64);
  const location = new URL(origin + base + "/cells/3?agent=a%2Fb");
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key), setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key) };
  for (const [name, value] of Object.entries({ location, sessionStorage: storage })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { if (original) Object.defineProperty(globalThis, name, original); else Reflect.deleteProperty(globalThis, name); });
  }
  let link = origin + base + hash;
  t.mock.method(globalThis, "fetch", async (path: string) => {
    assert.equal(path, "/api/start");
    return Response.json({ engine: "m2", link });
  });
  const calls: [string, boolean][] = [];
  const launcher = createLauncher("secret", (url, replace, _engine, _signal, remember) => { remember(); calls.push([url, replace]); });
  await launcher.open("/projet", { message: "Bonjour" });
  assert.equal(takePending("principal", second), undefined);
  assert.equal(takePending("m2", first), undefined);
  assert.equal(takePending("m2", second), "Bonjour");
  assert.equal(takePending("m2", second), undefined);
  await launcher.open("/projet", { resume: second, restoreView: true });
  assert.deepEqual(calls, [[link, false], [location.href + hash, true]]);
  await launcher.open("/projet", { message: "/btw question privée" });
  assert.equal(saved.size, 0, "un aparté ne transite pas par sessionStorage");
  assert.equal(takePending("m2", first), undefined);
  assert.equal(takePending("m2", second), "/btw question privée");
  assert.equal(takePending("m2", second), undefined);
  const attachments = [{ name: "notes.txt", type: "text/plain", size: 1, data: "YQ==", digest: "test" }];
  await launcher.open("/projet", { message: "Lis", attachments });
  await launcher.open("/projet", { resume: second, restoreView: true });
  assert.equal(saved.size, 0);
  assert.deepEqual(takePending("m2", second), { text: "Lis", attachments });
  t.mock.method(storage, "setItem", () => { throw new Error("Storage disabled"); });
  await launcher.open("/projet", { message: "Sans stockage" });
  assert.equal(takePending("m2", second), "Sans stockage");
  assert.equal(takePending("m2", second), undefined);
  link = origin + "/?moteur=m2" + hash;
  await assert.rejects(launcher.open("/projet", { message: "Premier", onOpened(id) { if (!id) throw new Error("Missing session"); } }), /Missing session/);
  assert.equal(takePending("m2", second), undefined);
  await launcher.open("/projet");
  assert.deepEqual(calls.at(-1), [link, false]);
  link = "http://ailleurs.test" + base + hash;
  await assert.rejects(launcher.open("/projet"), /Invalid launcher response/);
});

/** Stockage de session en mémoire, comme sessionStorage. */
function memoryStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void } {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

test("le changement de moteur dans le document reste disponible sans marqueur de rechargement", () => {
  assert.equal(otherSessionStep(true, true, () => assert.fail("aucun rechargement")), "open");
});

test("une session sans moteur vivant se relit dans son journal, sans consommer l'essai de rechargement", () => {
  const storage = memoryStorage();
  let marked = 0;
  assert.equal(otherSessionStep(false, true, () => { marked++; return markReload(storage, base); }), "read");
  assert.equal(marked, 0);
  assert.equal(storage.getItem("octave:changement-session"), null);
});

test("sans lanceur, la page recharge l'adresse une fois, puis la dit inconnue", () => {
  const storage = memoryStorage();
  assert.equal(otherSessionStep(false, false, () => markReload(storage, base)), "assign");
  assert.equal(otherSessionStep(false, false, () => markReload(storage, base)), "unknown");
});

test("sans stockage de session, la page ne recharge jamais vers une autre session", () => {
  assert.equal(markReload(undefined, base), false);
  const refusing = { getItem(): string | null { throw new Error("refusé"); }, setItem(): void { throw new Error("refusé"); } };
  assert.equal(markReload(refusing, base), false);
  assert.equal(otherSessionStep(true, true, () => markReload(refusing, base)), "open");
  assert.equal(otherSessionStep(true, false, () => markReload(undefined, base)), "unknown");
});

test("l'ancienne adresse de l'agent principal revient au fil sans le dupliquer", () => {
  assert.equal(formatRoute(parseRoute(`${base}/agents/main`, "")), base);
});

test("la connexion déléguée conserve le curseur et restitue chaque message, groupé ou non", () => {
  const batches: string[][] = [];
  const self = {} as { onmessage(event: { data: string }): void };
  let socket: FakeSocket;
  class FakeSocket {
    url: URL;
    constructor(url: string) { this.url = new URL(url); socket = this; }
    onmessage!: (event: { data: string }) => void;
    onclose!: () => void;
  }
  runInNewContext(ENGINE_WORKER, { self, WebSocket: FakeSocket, URL, setTimeout, clearTimeout,
    postMessage(value: string[] | string) { if (Array.isArray(value)) batches.push([...value]); } });
  self.onmessage({ data: "ws://127.0.0.1:5002/?token=test&since=7" });
  assert.equal(socket!.url.searchParams.get("since"), "7");
  assert.equal(socket!.url.searchParams.get("token"), "test");
  assert.equal(socket!.url.searchParams.get("replay"), "jsonl");
  const events = Array.from({ length: 65 }, (_, i) => JSON.stringify({ type: "event", event: { seq: i + 8, text: "été\nsuite" } }));
  socket!.onmessage({ data: events[0]! });
  socket!.onmessage({ data: events.slice(1).join("\n") });
  const live = JSON.stringify({ type: "live", seq: 72 });
  socket!.onmessage({ data: live });
  socket!.onclose();
  assert.deepEqual(batches, [events.slice(0, 64), [events[64], live]]);
});

test("la connexion déléguée ne peut joindre que le moteur de la session demandée", async t => {
  const { get, engines } = await serve(t);
  const worker = await get(`/engine-worker.js?session=${second}`);
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get("content-security-policy")!, /connect-src ws:\/\/127\.0\.0\.1:5002;/);
  assert.equal(worker.headers.get("cache-control"), "no-store");
  assert.ok(!(await worker.text()).includes(engines.m2!.token));
  assert.equal((await get("/engine-worker.js")).status, 404);
  assert.equal((await get(`/engine-worker.js?session=${previous}`)).status, 404);
  delete engines.m2;
  assert.equal((await get(`/engine-worker.js?session=${second}`)).status, 404);
});

test("rejoindre une session vivante exige le lanceur, sans relancer de moteur ni lire le dossier", async t => {
  const { directory } = directoryFixture();
  let starts = 0;
  const server = await startGuiServer({ root: ".", ...directory, supervisor: {
    async start() { starts++; return "m2"; }, async journal() {}, async home() {},
  } });
  t.after(() => server.close());
  const origin = server.origins[0]!;
  const post = (path: string, fields: object) => fetch(origin + path, { method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(fields) });
  const key = new URL(server.mintLink("principal")).hash.slice(5);
  const { launcher } = await (await post("/api/session", { key })).json() as { launcher: string };
  assert.equal((await post("/api/start", { live: second })).status, 403);
  assert.equal((await post("/api/start", { launcher, live: previous })).status, 404);
  const result = await post("/api/start", { launcher, live: second });
  assert.equal(result.status, 200);
  const link = (await result.json() as { link: string }).link;
  assert.equal(new URL(link).pathname, base);
  assert.equal(starts, 0);
});

test("la dernière navigation annule la requête précédente sans afficher son erreur ni envoyer son message", async t => {
  const { beginOpening, cancelOpening } = await import("../gui/src/app/history.ts");
  t.after(cancelOpening);
  const requests: AbortSignal[] = [];
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    const { signal } = init;
    assert.ok(signal);
    requests.push(signal);
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const launcher = createLauncher("secret", () => assert.fail("navigation abandonnée"), beginOpening);
  const first = launcher.open("/projet", { message: "Un essai" });
  const second = launcher.open({ live: previous });
  cancelOpening();
  await Promise.all([first, second]);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(signal => signal.aborted));
});
