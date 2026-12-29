// POC des widgets d'agent : canal Python, journal, moteur, réducteur de la page et cadre isolé. Aucun réseau, aucun modèle.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import vm from "node:vm";
import { WebSocket as WsClient } from "ws";
import { startGuiServer } from "../gui/server/static.ts";
import { WIDGET_FRAME_HTML } from "../gui/server/widget-frame.ts";
import { FLOW_RUNTIME, flowDirection, flowLayout, flowStepRequest } from "../gui/server/widget-flow.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, pinWidget, reduce } from "../gui/src/store/reducer.ts";
import { draftRefusal, emitRefusal, placeProposal, withinRate } from "../gui/src/store/widget-guard.ts";
import { clampWidgetScale, createWidgetScale, minWidgetScale, readWidgetScale, widgetLayoutWidth, widgetScaleKey, widgetScaleRange } from "../gui/src/preferences/widget-scale.ts";
import { wakeLine, widgetLabels } from "../gui/src/store/widget-labels.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { parseServeArgs, parseSubagentsArgs, widgetsEnabled } from "../src/cli-options.ts";
import { engineArgs, parseGuiArgs } from "../gui/server/launch.ts";
import { SessionLog } from "../src/session-log.ts";
import { MAX_WIDGET_EVENTS, WidgetBoard } from "../src/widgets.ts";
import { inspectPythonNames } from "../src/python-state.ts";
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
  close(_code?: number, _reason?: string): void {}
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
    { cwd: dir, resourceDiscovery: "none", maxModelCalls: 2, widgets: true, onAgent: log.onAgent, onTrace: log.onTrace });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(dir, { recursive: true, force: true }); } });
  const frames: WidgetFrame[] = [];
  session.widgets!.connect(frame => {
    frames.push(frame);
    if (frame.op === "open") setTimeout(() => session.widgets!.deliver(frame.widget.id, "choix", { k: "VALEUR-EVENEMENT" }), 20);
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
    selector, undefined, { cwd: folder(t), resourceDiscovery: "none", maxModelCalls: 3, widgets: true });
  t.after(() => session.close());
  session.widgets!.connect(frame => { if (frame.op === "open") session.widgets!.deliver(frame.widget.id, "clic", null); });
  await session.runTurn("choisir");
  assert.equal(contexts.length, 3);
  assert.ok(!contexts[0]!.includes("Widget event pending"));
  assert.ok(contexts[1]!.includes("Widget event pending"), "avis au deuxième appel");
  assert.ok(!contexts[2]!.includes("Widget event pending · "), "avis donné une seule fois");
  assert.equal(session.runtime.captureHistory().outputs.at(-1)?.[1].status, "ok");
});

test("Un clic annoncé à un appel en échec s'annonce de nouveau à l'appel suivant", timeout, async t => {
  const contexts: string[] = [];
  const scripts = [`w = await ui.show("<button>ok</button>", title="Choix")`, undefined, undefined, `assert [e["name"] for e in w.events()] == ["clic", "clic"]`, undefined];
  const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    contexts.push(JSON.stringify(context.messages));
    const script = scripts.shift();
    if (contexts.length !== 3) return reply(model, script);
    void options?.onResponse?.({ status: 401, headers: {} }, model);
    throw new Error("Unauthorized");
  } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  let id = "";
  session.widgets!.connect(frame => { if (frame.op === "open") id = frame.widget.id; });
  await session.runTurn("montrer");
  session.widgets!.deliver(id, "clic", null);
  await assert.rejects(session.runTurn("échoue"));
  // Un second clic entre-temps : un seul avis, avec le compte du moment.
  session.widgets!.deliver(id, "clic", null);
  await session.runTurn("réessaie");
  assert.deepEqual(contexts.map(context => context.match(/Widget event pending · [\w-]+ \(\d\)/g)), [null, null, [`Widget event pending · ${id} (1)`], [`Widget event pending · ${id} (2)`], null]);
  assert.equal(session.runtime.captureHistory().outputs.at(-1)?.[1].status, "ok");
});

test("Un clic sans gestionnaire reçu entre deux tours s'annonce au premier appel du tour suivant", timeout, async t => {
  const contexts: string[] = [];
  const scripts = [`w = await ui.show("<button>ok</button>", title="Choix")`, undefined, `assert [e["name"] for e in w.events()] == ["clic"]`, undefined];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => { contexts.push(JSON.stringify(context.messages)); return reply(model, scripts.shift()); } },
    selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  let id = "";
  session.widgets!.connect(frame => { if (frame.op === "open") id = frame.widget.id; });
  await session.runTurn("montrer");
  assert.ok(id && !contexts.some(context => context.includes("Widget event pending")));
  session.widgets!.deliver(id, "clic", null);
  await session.runTurn("et alors ?");
  assert.equal(contexts.length, 4);
  assert.ok(contexts[2]!.includes("Widget event pending · " + id), "avis au premier appel du tour suivant");
  assert.ok(!contexts[3]!.includes("Widget event pending · "), "avis donné une seule fois");
  assert.equal(session.runtime.captureHistory().outputs.at(-1)?.[1].status, "ok");
});

// Le clic arrive après la fin du tour, quand plus aucune cellule n'écoute : le gestionnaire Python répond seul.
test("Un gestionnaire w.on répond seul à un clic reçu après le tour, sans appel au modèle ni avis au tour suivant", timeout, async t => {
  const contexts: string[] = [];
  const scripts = [`w = await ui.show("<button>ok</button>", title="Blague")
@w.on("analyser")
async def analyser(e):
    await w.update({"verdict": e["value"]["texte"].upper()})`, undefined, `assert [e["name"] for e in w.events()] == ["autre"]`, undefined];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => { contexts.push(JSON.stringify(context.messages)); return reply(model, scripts.shift()); } },
    selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const frames: WidgetFrame[] = [];
  let id = "";
  session.widgets!.connect(frame => { frames.push(frame); if (frame.op === "open") id = frame.widget.id; });

  await session.runTurn("montrer");
  assert.ok(contexts[0]!.includes("@w.on('name')"), "la consigne présente le gestionnaire");
  assert.equal(contexts.length, 2);
  session.widgets!.deliver(id, "analyser", { texte: "coucou" });
  session.widgets!.deliver(id, "analyser", { texte: "jonathan" });
  const deadline = Date.now() + 5000;
  while (frames.filter(frame => frame.op === "data").length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(frames.filter(frame => frame.op === "data").map(frame => frame.op === "data" && frame.data), [{ verdict: "COUCOU" }, { verdict: "JONATHAN" }], "réponses dans l'ordre des clics");
  assert.equal(contexts.length, 2, "aucun appel au modèle pour répondre au clic");
  const listed = await session.runtime.execute(`print(await ui.list())`, undefined, { internal: true });
  assert.match(listed.stdout, /'pending': 0/);
  assert.match(listed.stdout, /'handlers': \['analyser'\]/);
  session.widgets!.deliver(id, "autre", null);
  await session.runTurn("et alors ?");
  assert.equal(contexts.length, 4);
  assert.ok(contexts[2]!.includes("Widget event pending · " + id + " (1)"), "seul l'événement sans gestionnaire s'annonce");
  assert.equal(session.runtime.captureHistory().outputs.at(-1)?.[1].status, "ok");
});

test("Un gestionnaire en échec s'annonce au tour suivant, garde sa trace dans w.errors() et continue d'écouter", timeout, async t => {
  const contexts: string[] = [];
  const scripts = [`w = await ui.show("<button>ok</button>", title="Fragile")
def analyser(e):
    if e["value"] == 1:
        raise ValueError("trace " + "privee")
    import asyncio
    asyncio.ensure_future(w.update({"vu": e["value"]}))
w.on("analyser", analyser)`, undefined, `erreurs = w.errors()
assert len(erreurs) == 1 and erreurs[0]["name"] == "analyser", erreurs
assert "ValueError" in erreurs[0]["error"] and "trace privee" in erreurs[0]["error"], erreurs`, undefined];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => { contexts.push(JSON.stringify(context.messages)); return reply(model, scripts.shift()); } },
    selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const frames: WidgetFrame[] = [];
  let id = "";
  session.widgets!.connect(frame => { frames.push(frame); if (frame.op === "open") id = frame.widget.id; });
  await session.runTurn("montrer");
  session.widgets!.deliver(id, "analyser", 1);
  session.widgets!.deliver(id, "analyser", 2);
  const deadline = Date.now() + 5000;
  while (!frames.some(frame => frame.op === "data") && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(frames.find(frame => frame.op === "data")?.op === "data" && (frames.find(frame => frame.op === "data") as { data: unknown }).data, { vu: 2 }, "l'écoute survit à l'échec");
  await session.runTurn("et alors ?");
  assert.ok(contexts[2]!.includes("Widget handler failed · " + id + " · analyser: ValueError"), contexts[2]);
  assert.ok(!contexts[2]!.includes("trace privee"), "l'avis ne porte que des noms");
  assert.ok(!contexts[2]!.includes("Widget event pending"), "un événement pris par le gestionnaire ne s'annonce pas");
  assert.ok(!contexts[3]!.includes("Widget handler failed"), "avis donné une seule fois");
  assert.equal(session.runtime.captureHistory().outputs.at(-1)?.[1].status, "ok", session.runtime.captureHistory().outputs.at(-1)?.[1].error?.traceback.join(""));
});

test("L'écoute d'un gestionnaire ne meurt pas avec la cellule qui l'a lancée, même interrompue après coup", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const frames: WidgetFrame[] = [];
  let id = "";
  session.widgets!.connect(frame => { frames.push(frame); if (frame.op === "open") id = frame.widget.id; });
  const owner = new AbortController();
  const cell = await session.runtime.execute(`w = await ui.show("<button>ok</button>", title="Durable")
@w.on("*")
async def tout(e):
    await w.update({"vu": e["name"]})`, owner.signal);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  owner.abort();
  const seen = async (name: string) => {
    const deadline = Date.now() + 5000;
    while (!frames.some(frame => frame.op === "data" && (frame.data as { vu?: string }).vu === name) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    return frames.some(frame => frame.op === "data" && (frame.data as { vu?: string }).vu === name);
  };
  const busy = new AbortController();
  const running = session.runtime.execute(`import asyncio\nawait asyncio.sleep(30)`, busy.signal);
  // Ce clic est traité pendant la cellule sans rapport : l'écoute repose son attente sous elle.
  session.widgets!.deliver(id, "pendant", null);
  assert.ok(await seen("pendant"), "un clic traité pendant une autre cellule");
  busy.abort();
  assert.equal((await running).status, "error");
  session.widgets!.deliver(id, "apres", null);
  assert.ok(await seen("apres"), "le clic trouve encore son gestionnaire après l'interruption de cette cellule");
});

test("Un gestionnaire synchrone pris dans l'interruption d'une autre cellule s'annonce en échec et continue d'écouter", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const frames: WidgetFrame[] = [];
  let id = "";
  session.widgets!.connect(frame => { frames.push(frame); if (frame.op === "open") id = frame.widget.id; });
  const cell = await session.runtime.execute(`import asyncio, time
w = await ui.show("<button>ok</button>", title="Lent")
@w.on("*")
async def lent(e):
    if e["value"] == 1:
        await w.update({"debut": 1})
        await asyncio.sleep(0.05)
        time.sleep(5)
    await w.update({"vu": e["value"]})`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  const busy = new AbortController();
  const running = session.runtime.execute(`import asyncio\nawait asyncio.sleep(30)`, busy.signal);
  const data = () => frames.filter(frame => frame.op === "data").map(frame => frame.op === "data" && frame.data);
  const until = async (done: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!done() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  };
  session.widgets!.deliver(id, "clic", 1);
  // Le gestionnaire annonce son départ, puis entre dans son code synchrone : l'interruption tombe dedans.
  await until(() => data().length > 0);
  await new Promise(resolve => setTimeout(resolve, 200));
  busy.abort();
  assert.equal((await running).status, "error");
  session.widgets!.deliver(id, "clic", 2);
  await until(() => data().length > 1);
  assert.deepEqual(data(), [{ debut: 1 }, { vu: 2 }], "le clic interrompu n'aboutit pas, le suivant si");
  assert.match(session.widgets!.notice() ?? "", new RegExp(`Widget handler failed · ${id} · clic: KeyboardInterrupt`));
});

test("Un gestionnaire à usage unique publie un lot hors tour, se retire lui-même et rend les clics suivants à l'agent", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const frames: WidgetFrame[] = [];
  let id = "";
  session.widgets!.connect(frame => { frames.push(frame); if (frame.op === "open") id = frame.widget.id; });
  const cell = await session.runtime.execute(`import asyncio
await shared.lots.create("jobs", {"T1": {"n": 0}})
w = await ui.show("<button>ok</button>", title="Unique")
@w.on("valider")
async def valider(e):
    async with shared.lots("jobs", "T1") as lots:
        lots.reserve("T1")
    w.off("valider")
    await asyncio.sleep(0.01)
    await w.update({"ok": True})`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  session.widgets!.deliver(id, "valider", null);
  const deadline = Date.now() + 5000;
  while (!frames.some(frame => frame.op === "data") && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(frames.filter(frame => frame.op === "data").map(frame => frame.op === "data" && frame.data), [{ ok: true }], "le gestionnaire finit son travail après s'être retiré");
  session.widgets!.deliver(id, "valider", null);
  assert.match(session.widgets!.notice() ?? "", new RegExp(`${id} \\(1\\)`), "le clic suivant attend l'agent");
  const check = await session.runtime.execute(`import asyncio
await asyncio.sleep(0.05)
assert w._listener is None, w._listener
etat = [lot["state"] for lot in await shared.lots.list("jobs")]
assert etat == ["reserved"], etat
assert w.errors() == [], w.errors()`);
  assert.equal(check.status, "ok", check.error?.traceback.join(""));
});

test("Un gestionnaire installé n'empêche pas l'inventaire des noms Python, et la fermeture du widget l'arrête", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  session.widgets!.connect(() => {});
  const cell = await session.runtime.execute(`w = await ui.show("<button>ok</button>", title="Inventaire")
w.on("clic", lambda e: None)`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  const names = await inspectPythonNames(session.runtime);
  assert.ok(names.names.includes("w"), JSON.stringify(names));
  const closed = await session.runtime.execute(`import asyncio
await w.close()
await asyncio.sleep(0.05)
assert w._listener is None, w._listener`);
  assert.equal(closed.status, "ok", closed.error?.traceback.join(""));
});

test("Le tableau des widgets route vers le gestionnaire les seuls noms qu'il prend, rend sa file à l'agent à l'arrêt et le libère à la fermeture", async () => {
  const board = new WidgetBoard();
  board.connect(() => {});
  const signal = new AbortController().signal;
  const { id } = board.handle({ type: "ui.show", html: "<p>x</p>" }, signal) as { id: string };
  assert.throws(() => board.handle({ type: "ui.next", id }, signal), /No handler/);
  assert.equal(board.handle({ type: "ui.listen", id, names: ["analyser"] }, signal), true);
  board.deliver(id, "analyser", 1);
  board.deliver(id, "autre", 2);
  assert.equal(board.notice(), `[Widget event pending · ${id} (1) · use w.events() or await w.next_event() on the handle. w.on(name, f) handles events independently, even after your turn]`);
  const first = await board.handle({ type: "ui.next", id }, signal) as { name: string; value: unknown };
  assert.deepEqual([first.name, first.value], ["analyser", 1]);
  const waiting = board.handle({ type: "ui.next", id }, signal) as Promise<{ name: string; value: unknown }>;
  board.deliver(id, "analyser", 3);
  assert.deepEqual([(await waiting).name, (await waiting).value], ["analyser", 3], "un gestionnaire qui attend reçoit l'événement aussitôt");
  assert.equal(board.notice(), undefined, "rien de neuf pour l'agent");
  board.deliver(id, "analyser", 4);
  assert.equal(board.handle({ type: "ui.listen", id, names: [] }, signal), true);
  assert.match(board.notice() ?? "", new RegExp(`${id} \\(2\\)`), "la file du gestionnaire arrêté revient à l'agent, après « autre » encore non lu");
  const read = board.handle({ type: "ui.read", id }, signal) as { events: { name: string; value: unknown }[] };
  assert.deepEqual(read.events.map(event => [event.name, event.value]), [["autre", 2], ["analyser", 4]]);
  board.handle({ type: "ui.listen", id, names: ["*"] }, signal);
  const pending = board.handle({ type: "ui.next", id }, signal) as Promise<unknown>;
  board.handle({ type: "ui.fault", id, name: "analyser", error: "ValueError" }, signal);
  board.handle({ type: "ui.fault", id, name: "analyser", error: "ValueError" }, signal);
  assert.equal(board.notice(), `[Widget handler failed · ${id} · analyser: ValueError (×2) · w.errors() provides the traceback]`);
  board.handle({ type: "ui.close", id }, signal);
  await assert.rejects(pending, /closed/, "la fermeture libère le gestionnaire");
});

test("Attendre un widget ne prend pas son événement : il reste en file et annoncé tant que personne ne le lit", timeout, async () => {
  const board = new WidgetBoard();
  board.connect(() => {});
  const signal = new AbortController().signal;
  const { id } = board.handle({ type: "ui.show", html: "<p>x</p>" }, signal) as { id: string };
  const take = () => (board.handle({ type: "ui.take", id }, signal) as { value: unknown } | null)?.value;
  const waiting = [1, 2].map(() => board.handle({ type: "ui.wait", id }, signal));
  board.deliver(id, "clic", 1);
  assert.match(board.notice() ?? "", new RegExp(`${id} \\(1\\)`), "une attente n'éteint pas l'avis");
  await Promise.all(waiting);
  board.deliver(id, "clic", 2);
  assert.equal(take(), 1);
  assert.match(board.notice() ?? "", new RegExp(`${id} \\(1\\)`), "en lire un laisse l'annonce de l'autre");
  board.deliver(id, "clic", 3);
  await board.handle({ type: "ui.wait", id }, signal);
  assert.deepEqual([take(), take(), take()], [2, 3, undefined]);
  assert.equal(board.notice(), undefined, "tout est lu");
  const abandon = new AbortController();
  const abandoned = board.handle({ type: "ui.wait", id }, abandon.signal) as Promise<unknown>;
  abandon.abort();
  await assert.rejects(abandoned, /interrupted or widget closed/);
  // Un événement en file chez le gestionnaire revient à l'agent quand il s'arrête : la cellule qui attend l'apprend.
  board.handle({ type: "ui.listen", id, names: ["*"] }, signal);
  board.deliver(id, "clic", 4);
  const returned = board.handle({ type: "ui.wait", id }, signal) as Promise<unknown>;
  board.handle({ type: "ui.listen", id, names: [] }, signal);
  assert.equal(await Promise.race([returned, new Promise(resolve => setImmediate(resolve, "oubliée"))]), true);
  assert.equal(take(), 4);
  const closed = board.handle({ type: "ui.wait", id }, signal) as Promise<unknown>;
  board.handle({ type: "ui.close", id }, signal);
  await assert.rejects(closed, /interrupted or widget closed/);
});

test("wait_any laisse aux autres widgets leur événement et leur avis", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const ids: string[] = [];
  session.widgets!.connect(frame => { if (frame.op === "open") ids.push(frame.widget.id); });
  const run = async (code: string) => { const cell = await session.runtime.execute(code); assert.equal(cell.status, "ok", cell.error?.traceback.join("")); };
  await run(`import asyncio
a, b = await ui.show("<p>a</p>"), await ui.show("<p>b</p>")`);
  session.widgets!.deliver(ids[0]!, "clic", "A");
  session.widgets!.deliver(ids[1]!, "clic", "B");
  await run(`e = await wait_any(a, b)
assert e.source is a and e.result["value"] == "A", e`);
  assert.match(session.widgets!.notice() ?? "", new RegExp(`Widget event pending · ${ids[1]} \\(1\\) ·`));
  await run(`fini = asyncio.get_running_loop().create_future()
fini.set_result("prêt")
for _ in range(3): assert (await wait_any(fini, b)).source is fini
assert [e["value"] for e in b.events()] == ["B"]`);
});

test("Un délai nul rend l'événement de widget déjà reçu", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  session.widgets!.connect(frame => { if (frame.op === "open") for (const n of [1, 2]) session.widgets!.deliver(frame.widget.id, "clic", n); });
  const cell = await session.runtime.execute(`import asyncio
a, b = await ui.show("<p>a</p>"), await ui.show("<p>b</p>")
fini = asyncio.get_running_loop().create_future()
fini.set_result("prêt")
lus = [await a.next_event(timeout=0) for _ in range(3)]
assert [e and e["value"] for e in lus] == [1, 2, None], lus
courses = [await wait_any(a, b, fini, timeout=0) for _ in range(3)]
assert [(e.source, e.result if e.source is fini else e.result["value"]) for e in courses] == [(b, 1), (b, 2), (fini, "prêt")], courses
assert await wait_any(a, b, timeout=0) is None`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
});

// La page répond à w.pin par un clic, et l'appel synchrone bloque la boucle Python : l'hôte a remis l'événement, mais la
// cellule ne l'a pas encore vu quand le délai expire ou que l'annulation tombe.
test("Un événement qui croise l'expiration ou l'annulation d'une attente est rendu ou reste à lire", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  let clicks = 0;
  session.widgets!.connect(frame => { if (frame.op === "pin") session.widgets!.deliver(frame.id, "clic", ++clicks); });
  const cell = await session.runtime.execute(`import asyncio, time
from rlm import host_request_sync
w = await ui.show("<p>x</p>")
clics = 0
async def croiser(attente, rompre):
    global clics
    tache = asyncio.create_task(attente)
    for _ in range(5): await asyncio.sleep(0)
    host_request_sync("ui.pin", {"id": w.id, "on": True})
    clics += 1
    await rompre(tache)
    rendu, = await asyncio.gather(tache, return_exceptions=True)
    rendu = getattr(rendu, "result", rendu)
    lus = ([rendu] if isinstance(rendu, dict) else []) + w.events()
    assert [e["value"] for e in lus] == [clics], (attente, rendu, lus, clics)
async def expirer(tache):
    time.sleep(0.1)
for attente in (w.next_event(timeout=0.05), wait_any(w, timeout=0.05), asyncio.wait_for(w.next_event(), 0.05), asyncio.wait_for(wait_any(w), 0.05)):
    await croiser(attente, expirer)
for tours in range(12):
    async def annuler(tache):
        for _ in range(tours): await asyncio.sleep(0)
        tache.cancel()
    for attente in (w.next_event, w.wait, lambda: wait_any(w)):
        await croiser(attente(), annuler)`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  assert.equal(clicks, 40);
});

test("Plusieurs attentes sur un widget se partagent ses événements sans dépasser leur délai", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  let clicks = 0;
  session.widgets!.connect(frame => { if (frame.op === "pin") session.widgets!.deliver(frame.id, "clic", ++clicks); });
  const cell = await session.runtime.execute(`import asyncio
w = await ui.show("<p>x</p>")
attentes = [asyncio.create_task(a) for a in (wait_any(w), w.next_event(), wait_any(w), w.next_event())]
for n in range(1, 5):
    await w.pin()
    finies, _ = await asyncio.wait(attentes, return_when=asyncio.FIRST_COMPLETED)
    tache, = finies
    rendu = tache.result()
    assert getattr(rendu, "result", rendu)["value"] == n, rendu
    attentes.remove(tache)
perdant = asyncio.create_task(wait_any(w, timeout=0.3))
gagnant = asyncio.create_task(w.next_event())
for _ in range(5): await asyncio.sleep(0)
await w.pin()
rendus = [getattr(r, "result", r) for r in await asyncio.gather(perdant, asyncio.wait_for(gagnant, 5), return_exceptions=True)]
assert [r["value"] for r in rendus if isinstance(r, dict)] == [5], rendus
ferme = [asyncio.create_task(a) for a in (w.next_event(), wait_any(w), w.next_event(timeout=30))]
for _ in range(5): await asyncio.sleep(0)
await w.close()
for erreur in await asyncio.gather(*ferme, return_exceptions=True):
    assert isinstance(erreur, RuntimeError) and "closed" in str(erreur), erreur`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
});

test("L'avis d'échec d'un gestionnaire tient sur une ligne bornée, la file pleine s'annonce et une écoute abandonnée rend sa file", async () => {
  const board = new WidgetBoard();
  board.connect(() => {});
  const signal = new AbortController().signal;
  const { id } = board.handle({ type: "ui.show", html: "<p>x</p>" }, signal) as { id: string };
  board.handle({ type: "ui.listen", id, names: ["*"] }, signal);
  board.handle({ type: "ui.fault", id, name: "a\n] [b", error: "ValueError\nfaux" }, signal);
  for (let n = 0; n < 10; n++) board.handle({ type: "ui.fault", id, name: `n${n}`, error: "KeyError" }, signal);
  const notice = board.notice() ?? "";
  assert.ok(!notice.includes("\n"), notice);
  assert.match(notice, /· a b: Exception, n0: KeyError, .* n6: KeyError, 3 more ·/);
  for (let n = 0; n <= MAX_WIDGET_EVENTS; n++) board.deliver(id, "clic", n);
  assert.equal(board.notice(), `[Widget handler overflow · ${id} · 1 events lost, queue full (${MAX_WIDGET_EVENTS})]`);
  for (let n = 0; n < MAX_WIDGET_EVENTS; n++) await board.handle({ type: "ui.next", id }, signal);
  const abandon = new AbortController();
  const waiting = board.handle({ type: "ui.next", id }, abandon.signal) as Promise<unknown>;
  abandon.abort();
  await assert.rejects(waiting);
  board.deliver(id, "clic", "orphelin");
  assert.match(board.notice() ?? "", new RegExp(`Widget event pending · ${id} \\(1\\)`), "plus de file sans lecteur");
  assert.deepEqual((board.handle({ type: "ui.list" }, signal) as { handlers: string[] }[])[0]!.handlers, []);
});

test("Sans interface web, ui.show refuse clairement", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const cell = await session.runtime.execute(`try:
    await ui.show("<p>x</p>")
    raise AssertionError("accepté")
except Exception as error:
    assert "No web interface" in str(error), error`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  const help = await session.runtime.execute(`import inspect\nassert "octave.subscribe" in inspect.getdoc(ui.show)\nassert "immediately after a click" in inspect.getdoc(ui.show) and "16 subscriptions" in inspect.getdoc(ui.show)\nassert "ui.close(id)" in repr(ui)\nprint(ui)`);
  assert.match(help.stdout, /unavailable without the web interface/);
});

test("Sans le drapeau des widgets, ui n'existe pas et le moteur de la GUI ne laisse passer aucun widget", timeout, async t => {
  const dir = mkdtempSync(join(tmpdir(), "octave-widgets-off-"));
  const log = new SessionLog({ root: join(dir, "journal"), mode: "chat", model: selector, environment: {} });
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined,
    { cwd: dir, resourceDiscovery: "none", onAgent: log.onAgent, onTrace: log.onTrace });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(dir, { recursive: true, force: true }); } });
  const hub = new EngineHub(session, log);
  const peer = new Peer();
  hub.attach(peer);
  assert.equal(session.widgets, undefined);
  assert.ok(!session.agent.state.systemPrompt.includes("ui.show"), "consigne absente");
  const cell = await session.runtime.execute(`assert "ui" not in globals()
from harness_ui import ui as importee
try:
    await importee.show("<p>x</p>", title="T")
    raise AssertionError("accepté")
except Exception as error:
    assert "Widgets are disabled" in str(error), error`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  hub.handle(peer, JSON.stringify({ type: "widget_event", id: "e1", widget: "w1-0000", name: "clic", value: null }));
  assert.deepEqual(peer.frames.filter(frame => frame.type === "widget"), [], "aucune trame de widget");
  assert.ok(peer.frames.some(frame => frame.type === "ack" && frame.id === "e1" && frame.ok === false), "événement refusé");
  assert.ok(!readFileSync(log.path, "utf8").includes("widget_shown"), "rien au journal");
});

test("Seul un moteur qui les demande a les widgets : le lanceur de la GUI passe --widgets on, OCTAVE_WIDGETS tranche s'il est posé", () => {
  const launched = engineArgs("/projet/.env.local", "/projet/src/cli.ts", ["http://127.0.0.1:1"], []);
  assert.deepEqual(launched.slice(1, 6), ["/projet/src/cli.ts", "--serve", "--stop-with-stdin", "--widgets", "on"]);
  const gui = parseServeArgs(launched.slice(3)), bare = parseServeArgs([]);
  assert.equal(widgetsEnabled(gui, {}), true, "moteur de la GUI");
  assert.equal(widgetsEnabled(gui, { OCTAVE_WIDGETS: " off " }), false, "coupés par la variable");
  assert.equal(widgetsEnabled(bare, {}), false, "npm run serve, que la TUI rejoint, n'a pas de page");
  assert.equal(widgetsEnabled(bare, { OCTAVE_WIDGETS: "on" }), true, "imposés par la variable");
  assert.equal(widgetsEnabled(parseServeArgs(["--widgets", "off"]), {}), false);
  assert.equal(widgetsEnabled(undefined, { OCTAVE_WIDGETS: "on" }), false, "hors moteur, jamais");
  assert.throws(() => widgetsEnabled(gui, { OCTAVE_WIDGETS: "0" }), /OCTAVE_WIDGETS expects on or off/);
  assert.throws(() => parseServeArgs(["--widgets", "oui"]), /Usage/);
  assert.throws(() => parseServeArgs(["--widgets", "on", "--widgets", "off"]), /Usage/);
  assert.throws(() => parseGuiArgs(["--widgets", "off"]), /Usage/, "réservé au lanceur");
  // Les options du moteur qui suivent --widgets on restent lues : reprise et choix de modèle depuis la page.
  const id = "00000000-0000-4000-8000-000000000000";
  const resumed = parseSubagentsArgs(engineArgs("/e", "/cli.ts", ["http://127.0.0.1:1"], ["--resume", id, "--model", "a/b", "--effort", "high"]).slice(2));
  assert.deepEqual([resumed.args, resumed.resume, resumed.model, resumed.effort], [["--serve", "--stop-with-stdin", "--widgets", "on", "--allow-origin", "http://127.0.0.1:1"], { id }, "a/b", "high"]);
  assert.equal(widgetsEnabled(parseServeArgs(resumed.args.slice(1)), {}), true);
});

test("Un vrai moteur n'a les widgets qu'avec --widgets on ; OCTAVE_WIDGETS=off les coupe et une autre valeur l'arrête", { timeout: 120000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-widgets-moteur-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const environment = (extra: NodeJS.ProcessEnv) => ({ PATH: process.env.PATH, HOME: process.env.HOME, HARNESS_AUTH_DIR: join(root, "auth"),
    OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", PI_MODEL: "", ...extra });
  // Répond au clic d'un widget inconnu : le refus dit si le moteur a des widgets.
  const engine = async (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "--serve", ...args],
      { cwd: mkdtempSync(join(root, "projet-")), stdio: ["ignore", "pipe", "pipe"], env: environment(extra) });
    let out = "", err = "";
    child.stderr.on("data", chunk => { err += chunk; });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Moteur muet.")), 60000);
        child.stdout.on("data", chunk => { out += chunk; if (/Connection file: .+\n/.test(out)) { clearTimeout(timer); resolve(); } });
        child.on("exit", code => { clearTimeout(timer); reject(new Error(`Moteur arrêté (${code}) : ${err.trim()}`)); });
      });
      const info = JSON.parse(readFileSync(/Connection file: (.+)\n/.exec(out)![1]!, "utf8")) as { url: string; token: string };
      const socket = new WsClient(`${info.url}?token=${info.token}`);
      socket.on("error", () => {});
      try {
        return await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Aucun accusé.")), 30000);
          socket.on("open", () => socket.send(JSON.stringify({ type: "widget_event", id: "e1", widget: "w1-0000", name: "clic", value: null })));
          socket.on("message", data => {
            const frame = JSON.parse(String(data)) as EngineMessage;
            if (frame.type === "ack" && frame.id === "e1") { clearTimeout(timer); resolve(frame.ok ? "accepté" : frame.reason); }
          });
        });
      } finally { socket.terminate(); }
    } finally {
      if (child.exitCode === null) { child.kill("SIGTERM"); await new Promise(resolve => child.once("exit", resolve)); }
    }
  };
  // Un moteur à la fois : trois Pythons en même temps chargent la machine pendant les tests de délai.
  const bare = await engine([]), gui = await engine(["--widgets", "on", "--compaction", "off"]), off = await engine(["--widgets", "on"], { OCTAVE_WIDGETS: "off" });
  assert.equal(bare, "Widgets are unavailable on this engine.", "--serve seul, comme npm run serve");
  assert.equal(gui, "Unknown or closed widget.", "le moteur a ses widgets");
  assert.equal(off, "Widgets are unavailable on this engine.", "OCTAVE_WIDGETS=off l'emporte");
  await assert.rejects(engine(["--widgets", "on"], { OCTAVE_WIDGETS: "0" }), /Moteur arrêté \(1\) : \[error\] OCTAVE_WIDGETS expects on or off\./);
});

test("Une variable ui de l'agent entre dans les copies de branche et de reprise ; seule la façade des widgets en est écartée", timeout, async t => {
  for (const widgets of [false, true]) {
    const dir = folder(t);
    const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: dir, resourceDiscovery: "none", widgets });
    try {
      const cell = await session.runtime.execute(`import json, os, shutil, harness_fork
def saved(target):
    with open(os.path.join(target, "manifest.json")) as manifest:
        return json.load(manifest)["savedNames"]
def check(expected):
    branch = harness_fork.snapshot()
    try:
        assert ("ui" in saved(branch["directory"])) is expected, saved(branch["directory"])
        assert "ui" not in branch["skipped"], branch
    finally:
        shutil.rmtree(branch["directory"], ignore_errors=True)
    resume = os.path.join(${JSON.stringify(dir)}, "reprise-" + str(expected))
    os.makedirs(resume)
    harness_fork.snapshot_for_resume(resume, False, False)
    assert ("ui" in saved(resume)) is expected, saved(resume)
if ${widgets ? "True" : "False"}:
    check(False)
ui = "VALEUR-UI"
check(True)`);
      assert.equal(cell.status, "ok", `widgets: ${widgets}\n` + cell.error?.traceback.join(""));
    } finally { await session.close(); }
  }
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

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await pause(10);
  assert.ok(condition(), "condition jamais remplie");
}

/** Session factice du hub : son tour passe par le vrai journal, comme celui de Pi, et peut attendre une porte. */
function wakeSession(log: SessionLog, widgets: WidgetBoard) {
  let emit: (event: unknown) => void = () => {};
  log.onAgent({ subscribe(next: (event: unknown) => void) { emit = next; return () => {}; } } as never, "main");
  const prompts: string[] = [], starts: number[] = [];
  let gate: Promise<void> | undefined;
  const session = { closed: false, interrupted: 0, widgets, interrupt() { session.interrupted++; }, async runTurn(prompt: string) {
    prompts.push(prompt);
    starts.push(Date.now());
    emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: prompt }] } });
    try {
      await gate;
      emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "vu" }], stopReason: "stop" } });
      return "vu";
    } finally { log.onTrace({ type: "turn_settled", agentId: "main", durationMs: 1, resultStatus: null, reusable: true } as never); }
  } };
  return { session, prompts, starts, hold() { let open = () => {}; gate = new Promise(resolve => { open = resolve; }); return () => { gate = undefined; open(); }; } };
}
const journalOf = (log: SessionLog) => readFileSync(log.path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { type: string; turnId: string | null; data: Record<string, unknown> });
const wakeEvent = (id: string, widget: string, name: string, value: unknown, gesture = true) => JSON.stringify({ type: "widget_event", id, widget, name, value, ...(gesture ? { gesture } : {}) });

test("Le tableau des widgets ne demande le réveil que pour un nom choisi, après un geste, quand ni gestionnaire ni cellule ne prend l'événement", async () => {
  const board = new WidgetBoard();
  let wakes = 0;
  board.connect(() => {}, () => wakes++);
  const signal = new AbortController().signal;
  const { id, wake } = board.handle({ type: "ui.show", html: "<p>x</p>", wake: ["analyser"] }, signal) as { id: string; wake: string[] };
  assert.deepEqual(wake, ["analyser"]);
  board.deliver(id, "analyser", "minuterie");
  board.deliver(id, "autre", 1, true);
  assert.deepEqual([wakes, board.wakePending], [0, false], "sans geste ou hors des noms choisis, pas de réveil");
  board.handle({ type: "ui.listen", id, names: ["analyser"] }, signal);
  board.deliver(id, "analyser", 2, true);
  board.handle({ type: "ui.listen", id, names: [] }, signal);
  assert.deepEqual([wakes, board.wakePending], [0, false], "pris par un gestionnaire, puis rendu à son arrêt, l'événement ne réveille pas");
  board.handle({ type: "ui.read", id }, signal);
  const waiting = board.handle({ type: "ui.wait", id }, signal);
  board.deliver(id, "analyser", 3, true);
  await waiting;
  assert.equal((board.handle({ type: "ui.take", id }, signal) as { value: unknown }).value, 3);
  assert.deepEqual([wakes, board.wakePending], [0, false], "une cellule qui attend le prend");
  for (const value of ["VALEUR-SECRETE", 5, 6]) board.deliver(id, "analyser", value, true);
  assert.ok(wakes >= 1 && board.wakePending);
  const taken = board.takeWake();
  assert.deepEqual(taken?.widgets, [{ id, events: 3 }]);
  assert.equal(taken?.text, `[Widget wake-up · ${id} (3) · the user interacted with a widget outside your turn. This is a widget event, not a user message · use w.events() or await w.next_event() on the handle]`);
  assert.equal(board.takeWake(), undefined, "une rafale, un seul réveil");
  assert.equal(board.notice(), undefined, "le réveil porte déjà l'annonce de ses événements");
  assert.equal((board.handle({ type: "ui.read", id }, signal) as { events: unknown[] }).events.length, 3, "les événements restent à lire");
  board.deliver(id, "analyser", 7, true);
  board.handle({ type: "ui.read", id }, signal);
  assert.equal(board.wakePending, false, "les lire éteint le réveil");
  board.deliver(id, "analyser", 8, true);
  assert.ok(board.notice());
  assert.equal(board.wakePending, false, "l'avis au modèle aussi");
  board.deliver(id, "analyser", 9, true);
  board.cancelWake();
  assert.equal(board.wakePending, false);
  assert.match(board.notice() ?? "", new RegExp(`Widget event pending · ${id} \\(2\\)`), "le réveil annulé laisse ses événements à l'agent");
  board.handle({ type: "ui.read", id }, signal);
  board.handle({ type: "ui.wake", id, names: ["analyser", "relancer"] }, signal);
  board.deliver(id, "analyser", 9.5, true);
  board.handle({ type: "ui.wake", id, names: ["relancer"] }, signal);
  assert.equal(board.wakePending, false, "un nom retiré n'éveille plus, même pour un clic déjà reçu");
  board.deliver(id, "relancer", 9.6, true);
  board.handle({ type: "ui.wake", id, names: ["relancer", "autre"] }, signal);
  assert.equal(board.wakePending, true, "un nom gardé garde son réveil");
  board.handle({ type: "ui.read", id }, signal);
  assert.equal(board.handle({ type: "ui.wake", id, names: [] }, signal), true);
  board.deliver(id, "analyser", 10, true);
  assert.equal(board.wakePending, false, "sans nom choisi, plus de réveil");
  board.handle({ type: "ui.wake", id, names: ["*"] }, signal);
  board.deliver(id, "nimporte", 11, true);
  assert.equal(board.wakePending, true, "'*' : tout événement sans preneur");
  assert.deepEqual((board.handle({ type: "ui.list" }, signal) as { wake: string[] }[])[0]!.wake, ["*"]);
  board.handle({ type: "ui.close", id }, signal);
  assert.equal(board.wakePending, false, "un widget fermé ne réveille plus");
  const other = board.handle({ type: "ui.show", html: "<p>y</p>" }, signal) as { id: string; wake: string[] };
  assert.deepEqual(other.wake, []);
  assert.throws(() => board.handle({ type: "ui.wake", id: other.id, names: "analyser" }, signal), /64 event names/);
  assert.throws(() => board.handle({ type: "ui.show", html: "<p>z</p>", wake: [""] }, signal), /64 event names/);
});

test("Un clic qui réveille l'agent ouvre un seul tour au repos, venu du widget au journal, sans le nom ni la valeur de l'événement", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-widgets-reveil-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const widgets = new WidgetBoard();
  const { session, prompts } = wakeSession(log, widgets);
  const hub = new EngineHub(session, log, { wakeSettleMs: 0, wakeIntervalMs: 0 });
  const peer = new Peer();
  hub.attach(peer);
  const { id } = widgets.handle({ type: "ui.show", html: "<p>x</p>", title: "Analyse", wake: ["analyser"] }, new AbortController().signal) as { id: string };
  hub.handle(peer, wakeEvent("e1", id, "analyser", "VALEUR-MINUTERIE", false));
  hub.handle(peer, wakeEvent("e2", id, "autre", null));
  await pause(30);
  assert.equal(prompts.length, 0, "une minuterie ou un nom non choisi ne lance aucun tour");
  for (const n of [3, 4, 5]) hub.handle(peer, wakeEvent(`e${n}`, id, "analyser", "VALEUR-SECRETE"));
  assert.deepEqual(peer.frames.slice(-3).map(frame => frame.type === "ack" && frame.ok), [true, true, true]);
  await until(() => prompts.length === 1);
  await hub.waitForTurn();
  await pause(30);
  assert.equal(prompts.length, 1, "une rafale, un seul tour");
  assert.match(prompts[0]!, new RegExp(`^\\[Widget wake-up · ${id} \\(5\\) · `));
  assert.ok(peer.frames.some(frame => frame.type === "result" && frame.ok && frame.text === "vu"), "le tour réveillé rend son résultat aux pages");
  hub.handle(peer, JSON.stringify({ type: "send", id: "m1", text: "Et maintenant ?" }));
  await hub.waitForTurn();
  const journal = journalOf(log), turns = journal.filter(event => event.type === "turn_started");
  assert.deepEqual(turns.map(event => event.data.origin ?? null), ["widget", null], "seul le tour réveillé a une origine");
  const woken = journal.find(event => event.type === "widget_wake");
  assert.deepEqual(woken?.data, { widgets: [{ widgetId: id, events: 5 }] });
  assert.equal(woken?.turnId, turns[0]!.turnId);
  assert.deepEqual(journal.filter(event => event.type === "user_message").map(event => [(event.data.excerpt as { text: string }).text, event.turnId]),
    [["Et maintenant ?", turns[1]!.turnId]], "le réveil n'est jamais un message de la personne");
  const text = readFileSync(log.path, "utf8");
  for (const leak of ["analyser", "VALEUR", "Widget wake-up"]) assert.ok(!text.includes(leak), `${leak} absent du journal`);
});

test("Un clic de réveil pendant un tour est repris à sa fin, après un débit minimal ; une interruption l'éteint ; fermé ou sans accès, il reste en file", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-widgets-reveil-tour-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const widgets = new WidgetBoard();
  const fake = wakeSession(log, widgets);
  const hub = new EngineHub(fake.session, log, { wakeSettleMs: 0, wakeIntervalMs: 300 });
  const peer = new Peer();
  hub.attach(peer);
  const signal = new AbortController().signal;
  const { id } = widgets.handle({ type: "ui.show", html: "<p>x</p>", title: "Analyse", wake: ["analyser"] }, signal) as { id: string };
  let open = fake.hold();
  hub.handle(peer, JSON.stringify({ type: "send", id: "m1", text: "long" }));
  await until(() => fake.prompts.length === 1);
  hub.handle(peer, wakeEvent("e1", id, "analyser", 1));
  await pause(30);
  assert.equal(fake.prompts.length, 1, "pas de second tour pendant le premier");
  open();
  await until(() => fake.prompts.length === 2);
  assert.match(fake.prompts[1]!, /^\[Widget wake-up · /, "le clic est repris à la fin du tour");
  await hub.waitForTurn();
  hub.handle(peer, wakeEvent("e2", id, "analyser", 2));
  await until(() => fake.prompts.length === 3);
  assert.ok(fake.starts[2]! - fake.starts[1]! >= 290, `deux réveils séparés d'au moins le débit minimal (${fake.starts[2]! - fake.starts[1]!} ms)`);
  await hub.waitForTurn();

  open = fake.hold();
  hub.handle(peer, JSON.stringify({ type: "send", id: "m2", text: "encore" }));
  await until(() => fake.prompts.length === 4);
  hub.handle(peer, wakeEvent("e3", id, "analyser", 3));
  hub.handle(peer, JSON.stringify({ type: "interrupt", id: "i1" }));
  await until(() => fake.session.interrupted === 1);
  open();
  await hub.waitForTurn();
  await pause(400);
  assert.equal(fake.prompts.length, 4, "une interruption éteint le réveil en attente");
  // Le faux agent ne lit jamais ses événements : les deux clics des réveils précédents attendent encore avec celui-ci.
  assert.match(widgets.notice() ?? "", new RegExp(`Widget event pending · ${id} \\(3\\)`), "son événement reste pour le tour suivant");
  widgets.handle({ type: "ui.read", id }, signal);

  const blocked = new EngineHub(fake.session, log, { wakeSettleMs: 0, wakeIntervalMs: 0, unavailableReason: "Aucun accès au modèle." });
  blocked.attach(peer);
  hub.close("Remplacé.");
  blocked.handle(peer, wakeEvent("e4", id, "analyser", 4));
  await pause(30);
  fake.session.closed = true;
  blocked.bindSession(fake.session);
  blocked.handle(peer, wakeEvent("e5", id, "analyser", 5));
  await pause(30);
  assert.equal(fake.prompts.length, 4, "sans accès ou session fermée, aucun tour");
  assert.deepEqual((widgets.handle({ type: "ui.read", id }, signal) as { events: { value: unknown }[] }).events.map(event => event.value), [4, 5], "les clics restent en file");
  blocked.close("Fin du test.");
});

test("La page montre un tour lancé par un widget comme une note, jamais comme un message de la personne", () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  const event = (n: number, turnId: string, type: string, data: Record<string, unknown>) => ({ type: "event", event: { schemaVersion: 1, sessionId: "s", seq: n, at: at(n), turnId, type, agentId: "main", data } });
  const state = initialState();
  const frames: unknown[] = [
    { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s", model: "m", activity: "idle" },
    event(1, "s:1", "widget_shown", { widgetId: "w1-ab", cellId: null, title: { text: "Analyse", truncated: false }, htmlChars: 8 }),
    event(2, "s:2", "turn_started", { origin: "widget" }),
    event(3, "s:2", "widget_wake", { widgets: [{ widgetId: "w1-ab", events: 3 }] }),
  ];
  for (const raw of frames) reduce(state, parseFrame(JSON.stringify(raw))!);
  assert.deepEqual(state.thread.map(item => item.kind), ["widget", "wake"]);
  assert.deepEqual(state.thread[1], { kind: "wake", key: state.thread[1]!.key, turnId: "s:2", widgets: [{ id: "w1-ab", events: 3 }] });
  assert.equal(state.title, "", "un réveil ne titre pas la session");
  reduce(state, parseFrame(JSON.stringify(event(4, "s:2", "user_message", { excerpt: { text: "plutôt ceci", truncated: false } })))!);
  const steer = state.thread.at(-1);
  assert.ok(steer?.kind === "user" && steer.steer, "un message de la personne pendant le tour réveillé est une réorientation");
  assert.equal(wakeLine([{ title: "Analyse", events: 3 }]), "Turn started by widget “Analyse” (3 events), without a message from you");
  assert.equal(wakeLine([{ title: "A", events: 1 }, { title: "B", events: 2 }]), "Turn started by widgets “A” (1 event) and “B” (2 events), without a message from you");
  assert.deepEqual(parseCommand(wakeEvent("x", "w1", "n", null)), { type: "widget_event", id: "x", widget: "w1", name: "n", value: null, gesture: true });
});

test("L'agent choisit les noms qui le réveillent, et un clic reçu pendant sa réponse finale le relance dans le même tour", timeout, async t => {
  const contexts: string[] = [];
  let id = "";
  const scripts = [`w = await ui.show("<button>ok</button>", title="Analyse", wake=["analyser"])
assert w.wake_on("relancer") is w
assert w.wake_off("analyser") is w
assert [x["wake"] for x in await ui.list()] == [["relancer"]]
w.wake_on("analyser")
assert "wake" in ui.show.__doc__ and "wake_on" in repr(w) and "wake=" in repr(ui), repr(w)
assert [x["wake"] for x in await ui.list()] == [["analyser", "relancer"]]`];
  const session: AgentSession = await AgentSession.start({ ...catalog, stream: (model, context) => {
    contexts.push(JSON.stringify(context.messages));
    // Le clic arrive pendant la réponse finale, une fois son avis calculé : sans reprise, il attendrait le prochain message.
    if (contexts.length === 2) session.widgets!.deliver(id, "analyser", null, true);
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  session.widgets!.connect(frame => { if (frame.op === "open" && !id) id = frame.widget.id; }, () => {});
  await session.runTurn("montrer");
  assert.equal(session.runtime.captureHistory().outputs.at(0)?.[1].status, "ok", session.runtime.captureHistory().outputs.at(0)?.[1].error?.traceback.join(""));
  assert.ok(contexts[0]!.includes("wake=['name']"), "la consigne présente le réveil");
  assert.equal(contexts.length, 3, "le clic relance le modèle dans le même tour");
  assert.ok(contexts[2]!.includes(`Widget event pending · ${id} (1)`));
});

// Relecture : un clic de réveil ne corrige pas la demande, alors qu'une réponse tardive de la personne invalide la remise.
test("Un clic de réveil pendant le lot d'une remise la laisse partir, et le réveil attend la fin du tour", timeout, async t => {
  const contexts: string[] = [];
  let id = "";
  const scripts = [`w = await ui.show("<button>ok</button>", title="Analyse", wake=["analyser"])`,
    `await task.finish(dict(status='done', artifact={'answer': 'REMISE'}, checks=[], remaining=[]))`];
  const session: AgentSession = await AgentSession.start({ ...catalog, stream: (model, context) => {
    contexts.push(JSON.stringify(context.messages));
    if (contexts.length === 2) session.widgets!.deliver(id, "analyser", null, true);
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  session.widgets!.connect(frame => { if (frame.op === "open" && !id) id = frame.widget.id; });
  await session.runTurn("montrer");
  assert.equal(contexts.length, 2, "aucun appel de plus");
  assert.deepEqual(session.result?.artifact, { answer: "REMISE" }, "la remise est transmise");
  assert.equal(session.widgets!.wakePending, true, "le réveil reste pour le moteur, à la fin du tour");
});

test("Un tour réveillé a toujours son résultat, même quand ses événements sont lus avant son départ ; s'il ne démarre pas, ils s'annoncent au tour suivant", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-widgets-reveil-depart-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const widgets = new WidgetBoard();
  const fake = wakeSession(log, widgets);
  const hub = new EngineHub(fake.session, log, { wakeSettleMs: 0, wakeIntervalMs: 0 });
  let release = () => {};
  const inspection = new Promise<void>(resolve => { release = resolve; });
  hub.bindPythons({ watch() {}, idle: () => inspection } as never);
  const peer = new Peer();
  hub.attach(peer);
  const signal = new AbortController().signal;
  const { id } = widgets.handle({ type: "ui.show", html: "<p>x</p>", title: "Analyse", wake: ["analyser"] }, signal) as { id: string };
  hub.handle(peer, wakeEvent("e1", id, "analyser", 1));
  await pause(30);
  const late = new Peer();
  hub.attach(late);
  assert.equal(late.frames[0]?.type === "hello" && late.frames[0].activity, "turn", "une page qui arrive voit le tour annoncé");
  widgets.handle({ type: "ui.read", id }, signal);
  release();
  await hub.waitForTurn();
  assert.equal(fake.prompts.length, 1, "le tour annoncé a lieu");
  assert.ok(late.frames.some(frame => frame.type === "result"), "et rend son résultat");

  const failing = { ...fake.session, async runTurn() { throw new AgentRunError("Session closed."); } };
  hub.bindSession(failing);
  hub.handle(peer, wakeEvent("e2", id, "analyser", 2));
  await until(() => peer.frames.some(frame => frame.type === "result" && !frame.ok));
  assert.equal(journalOf(log).filter(event => event.type === "widget_wake").length, 1, "pas de réveil au journal pour un tour non démarré");
  assert.match(widgets.notice() ?? "", new RegExp(`Widget event pending · ${id} \\(1\\)`), "ses événements s'annoncent au tour suivant");
  assert.equal(widgets.wakePending, false, "sans relancer de réveil");
});

test("Une page qui revient reçoit ses widgets même quand son tampon dépasse le plafond du client lent", t => {
  const root = mkdtempSync(join(tmpdir(), "octave-widgets-slow-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const widgets = new WidgetBoard();
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; }, widgets }, log);
  widgets.handle({ type: "ui.show", html: "<p>" + "é".repeat(200_000) + "</p>", title: "Gros", data: null, cell: null }, new AbortController().signal);
  const closed: number[] = [];
  const slow = new class extends Peer { override buffered() { return 2 << 20; } override close(code: number) { closed.push(code); } }();
  hub.attach(slow);
  assert.deepEqual(closed, [], "pas de « Client trop lent » pendant la reprise");
  assert.ok(slow.frames.some(frame => frame.type === "widget" && frame.op === "open"), "le widget est rejoué");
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

test("L'épinglage choisi dans la page tient après une reconnexion, sauf si l'agent a changé le sien entre-temps", () => {
  const state = initialState();
  const receive = (...raw: unknown[]) => { for (const item of raw) { const frame = parseFrame(JSON.stringify(item)); assert.ok(frame, JSON.stringify(item)); reduce(state, frame as Frame); } };
  const hello = { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s", model: "m", activity: "idle" };
  const open = (id: string, pinned: boolean) => ({ type: "widget", op: "open", widget: { id, agentId: "main", cellId: null, title: id, html: "<p>x</p>", data: null, pinned, version: 1, createdAt: "2026-01-01T00:00:00.000Z" } });
  const pinned = () => Object.values(state.widgets).filter(widget => widget.pinned).map(widget => widget.id);
  receive(hello, open("w1-ab", true), open("w2-ab", false));
  assert.deepEqual(pinned(), ["w1-ab"], "la page part de l'épinglage de l'agent");
  pinWidget(state, "w1-ab", false);
  pinWidget(state, "w2-ab", true);
  receive(hello, open("w1-ab", true), open("w2-ab", false));
  assert.deepEqual(pinned(), ["w2-ab"], "la coupure garde le choix de la page");
  receive(hello, open("w1-ab", true), open("w2-ab", true), hello, open("w1-ab", true), open("w2-ab", false));
  assert.deepEqual(pinned(), [], "un épinglage changé par l'agent pendant la coupure l'emporte");
  receive({ type: "widget", op: "pin", id: "w1-ab", pinned: true }, hello, open("w1-ab", true));
  assert.deepEqual(pinned(), ["w1-ab"], "comme celui qu'il change en direct");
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
  const scripts = [...frame.body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]!);
  assert.equal(scripts.length, 1);
  assert.equal(frame.body, WIDGET_FRAME_HTML);
  new vm.Script(scripts[0]!, { filename: "widget-frame.js" });
  assert.match(scripts[0]!, /flow\(target, spec\) \{ return createFlow\(target, spec\); \}/);
  assert.match(frame.body, /font-family: "Geist Variable"; [^}]*src: url\(data:font\/woff2;base64,/, "police de l'app intégrée");
  assert.match(frame.csp, /font-src data:/);
  assert.match(frame.csp, /^sandbox allow-scripts; /, "isolé même ouvert sans l'attribut sandbox");
});

test("Le placement d'un schéma suit le flux, écarte les liens retour et reste identique une fois recopié dans le cadre", () => {
  const spec = { nodes: [{ id: "user", label: "Utilisateur" }, { id: "app", label: "Application web", sub: "SPA" }, { id: "auth", label: "Serveur" }, { id: "db", label: "Base" }, { id: "user", label: "doublon" }],
    edges: [{ from: "user", to: "app", label: "clic" }, { from: "app", to: "auth" }, { from: "auth", to: "db" }, { from: "auth", to: "app", label: "retour" }, { from: "app", to: "nulle-part" }] };
  const layout = flowLayout(spec);
  const { user, app, auth, db } = layout.nodes;
  assert.ok(user && app && auth && db);
  assert.deepEqual([user.layer, app.layer, auth.layer, db.layer], [0, 1, 2, 3], "le lien retour ne repousse pas app");
  assert.ok(user.x + user.w < app.x && app.x + app.w < auth.x && auth.x + auth.w < db.x, "de gauche à droite");
  assert.ok(app.h > user.h, "une seconde ligne agrandit le bloc");
  assert.deepEqual(layout.edges.map(edge => edge.id), ["user->app", "app->auth", "auth->db", "auth->app"]);
  const backward = layout.edges.at(-1)!;
  const dip = Math.max(...backward.d.split(/[ MC]+/).filter(Boolean).map(Number).filter((_, i) => i % 2 === 1));
  assert.ok(dip > Math.max(app.y + app.h, auth.y + auth.h), "le retour passe sous les blocs");
  for (const box of Object.values(layout.nodes)) assert.ok(box.x >= layout.box.x && box.y >= layout.box.y && box.x + box.w <= layout.box.x + layout.box.w && box.y + box.h <= layout.box.y + layout.box.h);
  const down = flowLayout({ ...spec, direction: "TB" }).nodes;
  assert.ok(down.user!.y + down.user!.h < down.app!.y && down.app!.y + down.app!.h < down.auth!.y, "de haut en bas");
  assert.deepEqual(flowLayout({ nodes: "x" }), { nodes: {}, edges: [], box: { x: -14, y: -14, w: 28, h: 28 } });
  const copied = vm.runInNewContext("(" + flowLayout.toString() + ")") as typeof flowLayout;
  assert.deepEqual(JSON.parse(JSON.stringify(copied(spec))), JSON.parse(JSON.stringify(layout)), "le cadre exécute le même placement");
});

test("Un flux en ligne trop large pour le widget passe de haut en bas, comme dans le cadre", () => {
  const long = { direction: "LR", nodes: ["Cellule Python", "PythonRuntime", "AgentSession", "Agent Pi enfant"].map((label, i) => ({ id: "n" + i, label, sub: "une seconde ligne assez longue" })),
    edges: [0, 1, 2].map(i => ({ from: "n" + i, to: "n" + (i + 1), label: "étiquette de lien longue" })) };
  assert.equal(flowDirection(long, 690), "TB", "690 px ne suffisent pas");
  assert.equal(flowDirection(long, 2400), "LR", "la préférence tient quand la place suffit");
  assert.equal(flowDirection({ ...long, direction: "TB" }, 2400), "TB");
  assert.equal(flowDirection({ nodes: [{ id: "a", label: "A" }] }, 300), "LR");
  const frame = vm.runInNewContext(FLOW_RUNTIME.slice(0, FLOW_RUNTIME.indexOf("const FLOW_COLORS")) + ";flowDirectionOf") as typeof flowDirection;
  assert.deepEqual([frame(long, 690), frame(long, 2400)], ["TB", "LR"], "le cadre fait le même choix");
});

test("Une marque d'état ou une nouvelle spec ne ramène pas la personne à l'étape de l'agent", () => {
  const runtime = FLOW_RUNTIME.slice(0, FLOW_RUNTIME.indexOf("const FLOW_COLORS"));
  const frame = vm.runInNewContext(runtime + ";flowStepRequestOf") as typeof flowStepRequest;
  for (const raw of [flowStepRequest, frame]) {
    const request = (...args: Parameters<typeof flowStepRequest>) => JSON.parse(JSON.stringify(raw(...args))) as ReturnType<typeof flowStepRequest>;
    const first = request({ step: 1 }, null, 5);
    assert.deepEqual(first, { key: "s1", goTo: 1 }, "première donnée : l'étape demandée s'applique");
    assert.deepEqual(request({ step: 1, status: { api: "done" } }, first.key, 5).goTo, null, "même étape répétée : rien ne bouge");
    assert.deepEqual(request({ step: 1, stepRev: 1 }, "r1", 5).goTo, null, "même révision : rien ne bouge");
    assert.deepEqual(request({ step: 2, stepRev: 2 }, "r1", 5), { key: "r2", goTo: 2 }, "goto de l'agent : l'étape s'applique");
    assert.deepEqual(request({ step: 2, stepRev: 3 }, "r2", 5).goTo, 2, "le même goto redemandé s'applique encore");
    assert.deepEqual(request({ step: 9, stepRev: 4 }, "r3", 5).goTo, 5, "borné au nombre d'étapes");
    assert.deepEqual(request({}, "r3", 5), { key: null, goTo: null });
  }
});

test("La page n'accepte d'un widget qu'un brouillon qui suit un geste, sans écraser la saisie, et borne ses messages", () => {
  assert.match(draftRefusal("Oui, supprime tout", false, 0, 10_000) ?? "", /Click or press a key/, "sans geste : refusé");
  assert.match(draftRefusal("Je choisis A", true, 9_000, 10_000) ?? "", /2 seconds/, "deux brouillons rapprochés : refusé");
  assert.equal(draftRefusal("Je choisis A", true, 0, 10_000), undefined);
  assert.match(draftRefusal("  ", true, 0, 10_000) ?? "", /Empty draft/);
  assert.deepEqual(placeProposal("", "Je choisis A"), { fill: "Je choisis A" });
  assert.deepEqual(placeProposal("non", "Je choisis A"), { offer: "Je choisis A" }, "une saisie en cours n'est pas touchée");
  assert.equal(emitRefusal({ a: 1 }), undefined);
  assert.match(emitRefusal("x".repeat(20_000)) ?? "", /16 KiB/);
  assert.match(emitRefusal(10n) ?? "", /not JSON/);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.match(emitRefusal(cyclic) ?? "", /not JSON/);
  let times: number[] = [];
  for (let i = 0; i < 5; i++) times = withinRate(times, 1000 + i, 5)!;
  assert.equal(withinRate(times, 1005, 5), undefined, "sixième message dans la seconde : refusé");
  assert.ok(withinRate(times, 2001, 5), "une seconde plus tard : accepté");
});

test("Un widget épinglé garde sa hauteur : c'est le panneau des épinglés qui défile", () => {
  // Le panneau est une colonne flex de hauteur bornée. Un enfant en overflow: hidden y a une hauteur minimale nulle :
  // sans flex: none, chaque widget rétrécit à la place restante, son cadre est coupé et la liste n'a rien à faire défiler.
  const css = readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8");
  const rule = (selector: string) => new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1] ?? "";
  assert.match(rule(".peek-panel"), /max-height:/);
  assert.match(rule(".peek-list"), /overflow-y:\s*auto/);
  assert.match(rule(".widget"), /overflow:\s*hidden/);
  assert.match(rule(".peek-list > .widget"), /flex:\s*none|flex-shrink:\s*0/, "un widget épinglé ne rétrécit pas");
});

test("Un widget épinglé est mis en page à la largeur de son contenu, puis réduit à l'échelle gardée dans le navigateur", () => {
  assert.equal(widgetLayoutWidth(undefined), 464, "avant la mesure : largeur d'origine du panneau");
  assert.equal(widgetLayoutWidth(48), 464, "un texte fluide garde la largeur d'origine");
  assert.equal(widgetLayoutWidth(700.2), 701, "un bloc plus large impose la sienne");
  assert.equal(widgetLayoutWidth(5000), 1200, "plafond");
  assert.equal(minWidgetScale(464), 0.43103448275862066, "au moins 200 pixels affichés");
  assert.equal(minWidgetScale(1200), 0.25, "et au moins 25 %");
  assert.equal(clampWidgetScale(2, 700), 1);
  assert.equal(clampWidgetScale(0.1, 464), 0.44, "le minimum (43,1 %) est arrondi au-dessus : jamais moins de 200 pixels");
  assert.equal(clampWidgetScale(Number.NaN, 700), 1);
  assert.deepEqual([widgetScaleKey("ArrowLeft", 0.7, 700), widgetScaleKey("ArrowRight", 0.7, 700), widgetScaleKey("Home", 0.7, 700), widgetScaleKey("End", 0.7, 700), widgetScaleKey("a", 0.7, 700)],
    [0.75, 0.65, 0.29, 1, undefined], "la flèche gauche écarte le bord et agrandit");
  assert.deepEqual(widgetScaleRange(0.7, 700), { min: 29, now: 70 });
  assert.deepEqual(widgetScaleRange(0.19, 1200), { min: 19, now: 19 }, "une fenêtre trop étroite réduit sous le minimum : la borne suit");
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  const scale = createWidgetScale(storage);
  assert.equal(scale.get(700), 1, "sans choix : à sa taille");
  scale.begin(100, 700, 700);
  scale.move(100);
  scale.end();
  assert.equal(kept.size, 0, "appuyer sans tirer ne garde rien");
  scale.begin(100, 700, 700);
  scale.move(310);
  scale.end();
  assert.equal(scale.get(700), 0.7, "le bord suit le pointeur : 210 pixels de moins sur 700");
  assert.equal(readWidgetScale(storage), 0.7, "gardé dans le navigateur");
  scale.set(0.8, 700);
  assert.equal(createWidgetScale(storage).get(700), 0.8, "relu par une autre page");
  // Faute de place, le widget s'affiche à 70 % alors que 80 % sont voulus.
  scale.set(0.75, 700, 0.7);
  assert.equal(readWidgetScale(storage), 0.8, "agrandir sans place ne change rien à l'écran : le choix ne baisse pas");
  scale.begin(100, 490, 700);
  scale.move(99);
  scale.end();
  assert.equal(readWidgetScale(storage), 0.8, "ni en tirant le bord d'un pixel vers la gauche");
  scale.begin(100, 490, 700);
  scale.move(80);
  scale.move(100);
  scale.end();
  assert.equal(readWidgetScale(storage), 0.8, "ni en le ramenant à son point de départ");
  scale.set(0.65, 700, 0.7);
  assert.equal(readWidgetScale(storage), 0.65, "réduire part de ce qu'on voit");
  scale.reset();
  assert.equal(readWidgetScale(storage), undefined);
  assert.equal(readWidgetScale({ getItem: () => "abc", setItem() {}, removeItem() {} }), undefined, "valeur illisible ignorée");
  assert.equal(readWidgetScale({ getItem() { throw new Error("refusé"); }, setItem() {}, removeItem() {} }), undefined, "stockage refusé");
});

test("Deux onglets de widgets épinglés n'ont jamais le même nom", () => {
  const labels = (...titles: string[]) => widgetLabels(titles.map(title => ({ title })));
  assert.deepEqual(labels("Suivi", "Widget", "Widget", "Widget"), ["Suivi", "Widget", "Widget (2)", "Widget (3)"]);
  assert.deepEqual(labels("Widget (2)", "Widget", "Widget"), ["Widget (2)", "Widget", "Widget (3)"], "un numéro déjà pris passe au suivant");
});

test("ui.flow contrôle la spec avant l'envoi et pilote le schéma par goto et status ; la consigne le présente", timeout, async t => {
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  assert.match(session.agent.state.systemPrompt, /display is unavailable/);
  const frames: WidgetFrame[] = [];
  session.widgets!.connect(frame => frames.push(structuredClone(frame)));
  const cell = await session.runtime.execute(`import asyncio
from harness_ui import check_flow
spec = {"title": "Connexion", "nodes": [{"id": "app", "label": "App"}, {"id": "api", "label": "API", "kind": "service", "color": "violet"}],
        "edges": [{"from": "app", "to": "api", "label": "GET"}],
        "steps": [{"title": "Début", "show": ["app"]}, {"title": "Appel", "show": ["api", "app->api"], "highlight": ["api"], "flows": [{"from": "app", "to": "api", "label": "jeton"}]}]}
bad = {**spec, "steps": [{"title": "Début", "show": ["app", "app->api"], "flows": [{"from": "app", "to": "zzz"}], "highlight": ["api"]}]}
try:
    await ui.flow(bad)
    raise AssertionError("spec acceptée")
except ValueError as error:
    message = str(error)
for expected in ["steps[0] 'Début'", "cannot display edge 'app->api'", "'zzz'", "highlight target 'api'"]:
    assert expected in message, message
assert check_flow({"nodes": []}) == ["nodes must be a nonempty list of nodes"]
assert any("show references unknown IDs" in p for p in check_flow({**spec, "steps": [{"show": [["app"]]}]})), "liste imbriquée : refus, pas TypeError"
assert any("unknown endpoint" in p for p in check_flow({**spec, "edges": [{"from": ["app"], "to": "api"}]}))
assert any("invalid ID 5" in p for p in check_flow({**spec, "edges": [{"id": 5, "from": "app", "to": "api"}]}))
assert any("unknown node" in p for p in check_flow({**spec, "steps": [{"show": "all", "flows": [{"from": {"x": 1}, "to": "api"}]}]}))
w = await ui.flow(spec, step=1)
assert type(w).__name__ == "FlowWidget" and w.title == "Connexion"
assert await w.goto(2) == 2
await w.status("api", "running")
assert await w.update({"step": 1}) == 4
await w.status("api", None)
other = await ui.show("<p>autre</p>", title="Autre")
await ui.close(other.id)
assert [item["id"] for item in await ui.list()] == [w.id]
try:
    await w.status("api", "perdu")
    raise AssertionError("état accepté")
except ValueError:
    pass
await asyncio.sleep(0.15)
print(repr(w))`);
  assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
  assert.match(cell.stdout, /await w\.goto\(n\)/);
  const open = frames.find(frame => frame.op === "open");
  assert.ok(open?.op === "open" && open.widget.html.includes("octave.flow") && open.widget.title === "Connexion");
  const first = open.op === "open" ? open.widget.data as { step?: number; stepRev?: number } : {};
  assert.deepEqual([first.step, first.stepRev], [1, 0], "la première donnée porte déjà sa révision d'étape");
  const marks = frames.filter(frame => frame.op === "data").map(frame => frame.op === "data" ? (frame.data as { stepRev?: number }).stepRev : undefined);
  assert.ok(marks.every(rev => rev !== undefined), "chaque donnée porte sa révision d'étape");
  const last = frames.filter(frame => frame.op === "data").at(-1);
  assert.ok(last?.op === "data");
  const lastData = last.data as { step?: number; stepRev?: number; status?: unknown };
  assert.deepEqual([lastData.step, lastData.stepRev, lastData.status], [1, 2, {}], "statut vidé envoyé ; la marque ne change pas la révision d'étape");
  assert.ok(frames.some(frame => frame.op === "close"), "ui.close(id) ferme sans la poignée");
  assert.equal((last.data as { nodes?: unknown[] }).nodes?.length, 2, "update fusionne au lieu d'effacer la spec");
});

test("l’aide du principal suit la connexion à la page et la prise en charge du réveil", timeout, async t => {
  const systems: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    systems.push(JSON.stringify(context.messages[0]));
    return reply(model);
  } }, selector, undefined, { cwd: folder(t), resourceDiscovery: "none", widgets: true, discovery: true, subagents: "disabled" });
  t.after(() => session.close());
  await session.runTurn("avant");
  assert.equal((await session.runtime.execute("assert discover('ui.list') and not discover('ui.show') and not discover('ui.view')")).status, "ok");
  assert.doesNotMatch(systems[0]!, /await ui.show|await ui.view|await ui.flow/);
  assert.match((await session.runtime.execute("print(ui)")).stdout, /unavailable/);
  assert.equal((await session.runtime.execute("await ui.show('<p>x</p>')")).status, "error");
  session.widgets!.connect(() => {});
  await session.runTurn("page");
  assert.equal((await session.runtime.execute("assert discover('ui.show') and discover('ui.view') and not discover('widget.wake_on')")).status, "ok");
  // L'agent suit la première primitive qu'il lit : les composants d'abord, le HTML libre pour ce qu'ils ne savent pas dessiner.
  assert.match(systems[1]!, /await ui\.view.*await ui\.flow.*await ui\.show.*@w\.on/);
  assert.doesNotMatch(systems[1]!.slice(0, systems[1]!.indexOf("await ui.view")), /ui\.show/);
  assert.match(systems[1]!, /compares figures, offers options, lists points to decide on or follows live progress[^.]*ui\.view/);
  assert.match(systems[1]!, /To handle a click in ui\.view or ui\.show/);
  assert.doesNotMatch(systems[1]!, /starts a widget-initiated turn/);
  const displayed = await session.runtime.execute("w = await ui.show('<p>x</p>')\nprint(ui)");
  assert.equal(displayed.status, "ok", displayed.error?.evalue);
  assert.match(displayed.stdout, /wake-ups between turns unavailable/);
  session.widgets!.connect(() => {}, () => {});
  await session.runTurn("réveil");
  assert.equal((await session.runtime.execute("assert discover('widget.wake_on')")).status, "ok");
  assert.match(systems[2]!, /wake=\['name'\] in ui\.view or ui\.show.*starts a widget-initiated turn/, "ui.flow n'accepte pas wake");
  assert.match((await session.runtime.execute("print(ui)")).stdout, /wake=.*starts a turn/);
});
