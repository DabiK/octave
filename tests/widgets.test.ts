// POC des widgets d'agent : canal Python, journal, moteur, réducteur de la page et cadre isolé. Aucun réseau, aucun modèle.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { startGuiServer } from "../gui/server/static.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { WidgetBoard } from "../src/widgets.ts";
import type { WidgetFrame } from "../src/widgets.ts";

const timeout = { timeout: 60000 };
const catalog = createModelAccess({ OPENAI_API_KEY: "test" });
const selector = "openai/gpt-6.3-astra";
let seq = 0;
function reply(model: Parameters<StreamFn>[0], code?: string) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: code ? [{ type: "toolCall", id: "w" + ++seq, name: "python_repl", arguments: { code } }] : [{ type: "text", text: "fini" }],
    stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
  stream.end();
  return stream;
}
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "octave-widgets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  send(json: string): void { this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
}

// Les marqueurs sont assemblés en Python : ils n'apparaissent pas dans le code des cellules, que le journal garde en extrait.
test("Un widget s'affiche, se met à jour et rend ses événements au principal sans que le journal en garde le contenu", timeout, async t => {
  const dir = mkdtempSync(join(tmpdir(), "octave-widgets-journal-"));
  const log = new SessionLog({ root: join(dir, "journal"), mode: "chat", model: selector, environment: {} });
  const scripts = [`html = "<p>" + "MARQUE" + "-HTML</p>"
w = await ui.show(html, title="Essai", data={"v": "DONNEE" + "-UNE"})
assert w.id.startswith("w1-")
assert await w.update({"v": "DONNEE" + "-DEUX"}) == 2
e = await w.next_event(timeout=5)
assert e["name"] == "choix" and e["value"]["k"] == "VALEUR" + "-EVENEMENT", e
assert await w.next_event(timeout=0.05) is None
liste = await ui.list()
assert liste[0]["title"] == "Essai" and liste[0]["pending"] == 0, liste`];
  const session = await AgentSession.start({ ...catalog, stream: (model) => reply(model, scripts.shift()) }, selector, undefined,
    { cwd: dir, resourceDiscovery: "none", maxModelCalls: 2, onAgent: log.onAgent, onTrace: log.onTrace });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(dir, { recursive: true, force: true }); } });
  const frames: WidgetFrame[] = [];
  session.widgets.connect(frame => {
    frames.push(frame);
    if (frame.op === "open") setTimeout(() => session.widgets.deliver(frame.widget.id, "choix", { k: "VALEUR-EVENEMENT" }), 20);
  });
  await session.runTurn("montrer");
  const cells = session.runtime.captureHistory().outputs.map(([, cell]) => cell);
  assert.equal(cells.at(-1)?.status, "ok", cells.at(-1)?.error?.traceback.join(""));
  const open = frames[0];
  assert.equal(open?.op, "open");
  assert.ok(open?.op === "open" && open.widget.html === "<p>MARQUE-HTML</p>" && /^cell-\d+$/.test(open.widget.cellId ?? ""), JSON.stringify(open));
  assert.deepEqual(frames[1], { op: "data", id: open.op === "open" ? open.widget.id : "", data: { v: "DONNEE-DEUX" }, version: 2 });
  const journal = readFileSync(log.path, "utf8");
  const shown = journal.split("\n").filter(Boolean).map(line => JSON.parse(line)).find(event => event.type === "widget_shown");
  assert.equal(shown?.data.widgetId, open.op === "open" ? open.widget.id : "");
  assert.equal(shown?.data.htmlChars, "<p>MARQUE-HTML</p>".length);
  assert.equal(shown?.data.title.text, "Essai");
  for (const secret of ["MARQUE-HTML", "DONNEE-UNE", "DONNEE-DEUX", "VALEUR-EVENEMENT"]) assert.ok(!journal.includes(secret), `${secret} absent du journal`);
});

test("Un événement de widget non lu s'annonce au prochain appel du modèle", timeout, async t => {
  const contexts: string[] = [];
  const scripts = [`w = await ui.show("<button>ok</button>", title="Choix")`, `assert [e["name"] for e in w.events()] == ["clic"]`];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => { contexts.push(JSON.stringify(context.messages)); return reply(model, scripts.shift()); } },
    selector, undefined, { cwd: folder(t), resourceDiscovery: "none", maxModelCalls: 3 });
  t.after(() => session.close());
  session.widgets.connect(frame => { if (frame.op === "open") session.widgets.deliver(frame.widget.id, "clic", null); });
  await session.runTurn("choisir");
  assert.equal(contexts.length, 3);
  assert.ok(!contexts[0]!.includes("Événement de widget en attente"));
  assert.ok(contexts[1]!.includes("Événement de widget en attente"), "avis au deuxième appel");
  assert.ok(!contexts[2]!.includes("Événement de widget en attente · "), "avis donné une seule fois");
  assert.equal(session.runtime.captureHistory().outputs.at(-1)?.[1].status, "ok");
});

test("Sans interface web, ui.show refuse clairement et la consigne reste absente par défaut", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none" });
  t.after(() => session.close());
  const cell = await session.runtime.execute(`try:
    await ui.show("<p>x</p>")
    raise AssertionError("accepté")
except Exception as error:
    assert "Aucune interface web" in str(error), error`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  assert.ok(!session.agent.state.systemPrompt.includes("ui.show"));
  const help = await session.runtime.execute(`import inspect\nassert "octave.subscribe" in inspect.getdoc(ui.show)\nprint(ui)`);
  assert.match(help.stdout, /await ui\.show/);
});

test("Le moteur renvoie les widgets ouverts à chaque page et remet leurs événements au principal", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-widgets-hub-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {}, secrets: ["jeton-tres-secret-0123"] });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const widgets = new WidgetBoard();
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; }, widgets }, log);
  const first = new Peer();
  hub.attach(first);
  const { id } = widgets.handle({ type: "ui.show", html: "<p>jeton-tres-secret-0123</p>", title: "Suivi", data: { n: 1 }, cell: "cell-2" }, new AbortController().signal) as { id: string };
  const opened = first.frames.at(-1) as Extract<EngineMessage, { type: "widget" }>;
  assert.equal(opened.type, "widget");
  assert.ok(opened.op === "open" && opened.widget.html === "<p>[REDACTED]</p>", "trame masquée");
  const late = new Peer();
  hub.attach(late);
  const types = late.frames.map(frame => frame.type);
  assert.ok(types.indexOf("widget") > types.indexOf("live"), "renvoyé après live");
  hub.handle(late, JSON.stringify({ type: "widget_event", id: "e1", widget: id, name: "choix", value: { a: 1 } }));
  assert.deepEqual(late.frames.at(-1), { type: "ack", id: "e1", ok: true });
  hub.handle(late, JSON.stringify({ type: "widget_event", id: "e2", widget: "w9-xxxx", name: "choix" }));
  assert.equal((late.frames.at(-1) as { ok?: boolean }).ok, false);
  const read = widgets.handle({ type: "ui.read", id }, new AbortController().signal) as { events: { name: string; value: unknown }[]; dropped: number };
  assert.deepEqual(read.events.map(event => [event.name, event.value]), [["choix", { a: 1 }]]);
  assert.deepEqual(parseCommand(JSON.stringify({ type: "widget_event", id: "x", widget: "w1", name: "n" })), { type: "widget_event", id: "x", widget: "w1", name: "n", value: null });
  assert.ok(!readFileSync(log.path, "utf8").includes("choix"), "les événements n'entrent pas au journal");
});

test("La page place le widget sous sa cellule, quel que soit l'ordre du journal et de la trame, et le marque perdu à la reconnexion", () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  const event = (n: number, type: string, data: Record<string, unknown>) => ({ type: "event", event: { schemaVersion: 1, sessionId: "s", seq: n, at: at(n), turnId: "s:1", type, agentId: "main", data } });
  const widget = (id: string, cellId: string) => ({ type: "widget", op: "open", widget: { id, agentId: "main", cellId, title: "Suivi", html: "<p>x</p>", data: { n: 1 }, pinned: false, version: 1, createdAt: at(0) } });
  const frames: unknown[] = [
    { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s", model: "m", activity: "turn" },
    event(1, "user_message", { excerpt: { text: "go", truncated: false } }),
    event(2, "tool_started", { toolName: "python_repl", toolCallId: "t1" }),
    event(3, "cell_started", { cellId: "cell-1", toolCallId: "t1" }),
    event(4, "tool_started", { toolName: "python_repl", toolCallId: "t2" }),
    event(5, "cell_started", { cellId: "cell-2", toolCallId: "t2" }),
    event(6, "widget_shown", { widgetId: "w1-ab", cellId: "cell-1", title: { text: "Suivi", truncated: false }, htmlChars: 8 }),
    { type: "live", seq: 6 },
    widget("w1-ab", "cell-1"),
    widget("w2-ab", "cell-2"),
    { type: "widget", op: "data", id: "w1-ab", data: { n: 3 }, version: 3 },
    { type: "widget", op: "data", id: "w1-ab", data: { n: 2 }, version: 2 },
  ];
  const state = initialState();
  for (const raw of frames) { const frame = parseFrame(JSON.stringify(raw)); assert.ok(frame, JSON.stringify(raw)); reduce(state, frame as Frame); }
  const order = state.thread.map(item => item.kind === "cell" ? state.cells[item.cell]?.cellId : item.kind === "widget" ? item.id : item.kind);
  assert.deepEqual(order, ["user", "cell-1", "w1-ab", "cell-2", "w2-ab"]);
  assert.deepEqual([state.widgets["w1-ab"]?.phase, state.widgets["w1-ab"]?.data], ["open", { n: 3 }], "une donnée plus ancienne est ignorée");
  reduce(state, parseFrame(JSON.stringify({ type: "widget", op: "close", id: "w2-ab" }))!);
  reduce(state, parseFrame(JSON.stringify(frames[0]))!);
  assert.deepEqual([state.widgets["w1-ab"]?.phase, state.widgets["w2-ab"]?.phase], ["lost", "closed"]);
  assert.equal(parseFrame(JSON.stringify({ type: "widget", op: "open", widget: { id: "w" } })), undefined, "trame mal formée ignorée");
});

test("Le cadre des widgets a sa propre politique : scripts en ligne, aucune connexion, intégrable par la seule page", async t => {
  const dist = folder(t);
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html>");
  const server = await startGuiServer({ root: dist, engine: () => ({ url: "ws://127.0.0.1:4999/", token: "a".repeat(64) }) });
  t.after(() => server.close());
  const get = (path: string) => new Promise<{ status: number; csp: string; body: string }>((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.port, path, headers: { Host: `127.0.0.1:${server.port}` } }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, csp: String(response.headers["content-security-policy"]), body }));
    }).on("error", reject).end();
  });
  const frame = await get("/widget-frame.html"), page = await get("/");
  assert.equal(frame.status, 200);
  assert.match(frame.csp, /script-src 'unsafe-inline'/);
  assert.match(frame.csp, /connect-src 'none'/);
  assert.match(frame.csp, new RegExp(`frame-ancestors ${server.origins.join(" ")}`));
  assert.ok(!frame.body.includes("a".repeat(64)), "aucun jeton dans le cadre");
  assert.match(page.csp, /frame-src 'self'/);
  assert.doesNotMatch(page.csp, /unsafe-inline/);
});
