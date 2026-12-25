import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { sizeOf } from "../gui/src/lib/format.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { EnginePythons } from "../src/engine/pythons.ts";
import { depositEvent } from "../src/event-inbox.ts";
import { createModelAccess } from "../src/models.ts";
import { PythonRuntime } from "../src/python-runtime.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 60000 };
const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(check: () => boolean): Promise<void> { for (let tries = 0; !check(); tries++) { if (tries > 2000) throw new Error("Attente dépassée."); await tick(); } }

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  raw = "";
  send(json: string): void { this.raw += json; this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
  ack(id: string) { return this.frames.find((frame): frame is Extract<EngineMessage, { type: "ack" }> => frame.type === "ack" && frame.id === id); }
}

async function python(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-variables-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-4.1-mini", environment: {} });
  const traces: unknown[] = [];
  const session = await AgentSession.start({ ...access, stream: () => { throw new Error("aucun appel modèle autorisé"); } }, "openai/gpt-4.1-mini", undefined,
    { resourceDiscovery: "none", onAgent: log.onAgent, onTrace(event) { traces.push(event); log.onTrace(event); } });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const setup = await session.runtime.execute(`fichiers = ["src/a.py", "src/b.py", "src/c.py", "src/d.py"]\nsecret_de_test = "valeur-tres-privee-${"x".repeat(1200)}"\nnotes = {"cmd": "pytest", "appelants": ["v.py", "e.py"]}`);
  assert.equal(setup.status, "ok");
  return { log, session, traces };
}

test("le moteur rend les variables d'un agent au seul client qui les demande", timeout, async t => {
  const { log, session, traces } = await python(t);
  let release = () => {};
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fin"); }) }, log);
  const pythons = new EnginePythons();
  pythons.attach("main", session.agent, session.runtime);
  hub.bindPythons(pythons);
  const asker = new Peer(), other = new Peer();
  hub.attach(asker);
  hub.attach(other);
  const seen = traces.length, before = readFileSync(log.path, "utf8"), replayed = other.frames.length;
  assert.equal(other.frames.at(-1)?.type, "live");

  hub.handle(asker, JSON.stringify({ type: "variables", id: "v", agentId: "main" }));
  await until(() => asker.ack("v") !== undefined);
  assert.deepEqual(asker.ack("v"), { type: "ack", id: "v", ok: true });
  const list = asker.frames.find((frame): frame is Extract<EngineMessage, { type: "variables" }> => frame.type === "variables")!;
  assert.equal(list.request, "v");
  const row = (name: string) => list.snapshot.variables.find(variable => variable.name === name);
  assert.deepEqual(["fichiers", "secret_de_test", "notes"].map(name => row(name)?.type), ["list", "str", "dict"]);
  assert.match(row("fichiers")!.preview, /^<4 items> \["src\/a.py"/);
  assert.equal(list.snapshot.closed, false);

  hub.handle(asker, JSON.stringify({ type: "variable", id: "d", agentId: "main", name: "secret_de_test", path: [], offset: 0 }));
  await until(() => asker.ack("d") !== undefined);
  const value = asker.frames.find((frame): frame is Extract<EngineMessage, { type: "variable" }> => frame.type === "variable")!.value;
  assert.deepEqual([value.type, value.total, value.next, value.text?.length], ["str", 1219, 1000, 1000]);
  hub.handle(asker, JSON.stringify({ type: "variable", id: "e", agentId: "main", name: "notes", path: [1], offset: 0 }));
  await until(() => asker.ack("e") !== undefined);
  const nested = asker.frames.filter((frame): frame is Extract<EngineMessage, { type: "variable" }> => frame.type === "variable").at(-1)!.value;
  assert.deepEqual(nested.children.map(child => child.preview), ['"v.py"', '"e.py"']);
  hub.handle(asker, JSON.stringify({ type: "variable", id: "f", agentId: "main", name: "absente", path: [], offset: 0 }));
  await until(() => asker.ack("f") !== undefined);
  assert.equal(asker.ack("f")?.ok, false);
  hub.handle(asker, JSON.stringify({ type: "variables", id: "g", agentId: "inconnu" }));
  await until(() => asker.ack("g") !== undefined);
  assert.deepEqual(asker.ack("g"), { type: "ack", id: "g", ok: false, reason: "No known Python kernel for this agent." });

  assert.equal(other.frames.length, replayed, "l'autre client ne reçoit rien");
  assert.equal(traces.length, seen, "aucune trace de cellule pour une inspection");
  assert.equal(readFileSync(log.path, "utf8"), before, "le journal n'a pas bougé");
  assert.ok(!readFileSync(log.path, "utf8").includes("valeur-tres-privee"));

  hub.handle(asker, JSON.stringify({ type: "send", id: "s", text: "travaille" }));
  await tick();
  hub.handle(asker, JSON.stringify({ type: "variables", id: "h", agentId: "main" }));
  assert.deepEqual(asker.ack("h"), { type: "ack", id: "h", ok: false, reason: "Wait for the response to finish before inspecting variables." });
  release();
  await hub.waitForTurn();
  const after = await session.runtime.execute("fichiers.append('src/e.py')");
  assert.equal(after.status, "ok", "le Python reste utilisable après les inspections");

  const bare = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  const old = new Peer();
  bare.attach(old);
  bare.handle(old, JSON.stringify({ type: "variables", id: "x", agentId: "main" }));
  assert.deepEqual(old.ack("x"), { type: "ack", id: "x", ok: false, reason: "Variable inspection is unavailable on this engine." });
});

test("lire les variables ne tue pas un Python retenu par une tâche de fond et ne laisse rien derrière", timeout, async t => {
  const { log, session, traces } = await python(t);
  const runtime = session.runtime, root = mkdtempSync(join(tmpdir(), "octave-variables-occupe-")), free = join(root, "libre"), held = join(root, "pris");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // La tâche retient la boucle de Python par un appel synchrone, sans cellule active, jusqu'à ce que le test la libère. Ses tours à vide laissent finir la cellule qui la lance.
  await runtime.execute(`import asyncio, os, time\nasync def retenir():\n    for _ in range(50): await asyncio.sleep(0)\n    open(${JSON.stringify(held)}, "w").close()\n    while not os.path.exists(${JSON.stringify(free)}): time.sleep(0.02)\n    globals()["fond"] = "fini"\ntache = asyncio.create_task(retenir())`);
  await until(() => existsSync(held));
  assert.deepEqual([runtime.activeCellId, runtime.hasBackground], [undefined, false], "rien ne signale l'occupation");
  const pythons = new EnginePythons(), hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log), peer = new Peer();
  pythons.attach("main", session.agent, runtime);
  hub.bindPythons(pythons);
  hub.attach(peer);
  const seen = traces.length;
  hub.handle(peer, JSON.stringify({ type: "variables", id: "v", agentId: "main" }));
  await until(() => peer.ack("v") !== undefined);
  assert.deepEqual(peer.ack("v"), { type: "ack", id: "v", ok: false, reason: "Python is busy with background work. Try again later." });
  assert.equal(runtime.usable, true, "le Python travaille encore");
  writeFileSync(free, "");
  await until(() => !runtime.hasBackground);
  assert.equal(traces.length, seen, "la lecture abandonnée ne montre aucune cellule");
  assert.equal((await runtime.execute("await tache\nfond")).result, "'fini'", "la tâche de fond a fini normalement");
  hub.handle(peer, JSON.stringify({ type: "variables", id: "w", agentId: "main" }));
  await until(() => peer.ack("w") !== undefined);
  assert.equal(peer.ack("w")?.ok, true, "la lecture suivante aboutit");
});

test("une lecture de variables attend la sauvegarde de reprise et retient le tour suivant", timeout, async t => {
  const { log, session } = await python(t);
  let saved = () => {};
  const saving = new Promise<void>(resolve => { saved = resolve; });
  const order: string[] = [];
  const pythons = new EnginePythons(undefined, () => saving.then(() => { order.push("sauvegarde finie"); }));
  pythons.attach("main", session.agent, session.runtime);
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { order.push("tour"); return "fin"; } }, log);
  hub.bindPythons(pythons);
  const peer = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "variables", id: "a", agentId: "main" }));
  hub.handle(peer, JSON.stringify({ type: "variable", id: "b", agentId: "main", name: "notes", path: [], offset: 0 }));
  hub.handle(peer, JSON.stringify({ type: "send", id: "s", text: "suite" }));
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(session.runtime.activeCellId, undefined, "aucune cellule avant la fin de la sauvegarde");
  assert.deepEqual(order, [], "ni lecture ni tour");
  saved();
  await until(() => peer.ack("b") !== undefined && (order as string[]).includes("tour"));
  await hub.waitForTurn();
  assert.deepEqual([peer.ack("a")?.ok, peer.ack("b")?.ok], [true, true], "les deux lectures aboutissent");
  assert.equal(order.at(-1), "tour", "le tour démarre après les lectures");
  assert.ok(peer.frames.findIndex(frame => frame.type === "ack" && frame.id === "b") < peer.frames.findIndex(frame => frame.type === "result"));
});

test("un arrêt demandé pendant qu'une lecture de variables retient le tour l'empêche de partir", timeout, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-variables-arret-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-4.1-mini", environment: {} });
  const traces: { type: string; delayMs?: number }[] = [];
  let calls = 0;
  const stream: StreamFn = model => {
    calls++;
    const events = createAssistantMessageEventStream();
    events.push({ type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "réponse" }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
    events.end();
    return events;
  };
  const session = await AgentSession.start({ ...access, stream }, "openai/gpt-4.1-mini", undefined, { resourceDiscovery: "none", discovery: false, widgets: true,
    resumeSave: { directory: log.directory, sessionId: log.identity.sessionId }, onAgent: log.onAgent, onTrace(event) { traces.push(event as { type: string }); log.onTrace(event); } });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  let release = () => {}, held = Promise.resolve();
  const pythons = new EnginePythons(undefined, () => held);
  pythons.attach("main", session.agent, session.runtime);
  const hub = new EngineHub(session, log, { eventPollMs: 5, wakeSettleMs: 0, wakeIntervalMs: 0 });
  t.after(() => hub.close("Fin de l’essai."));
  hub.bindPythons(pythons);
  const peer = new Peer();
  hub.attach(peer);
  const results = () => peer.frames.filter((frame): frame is Extract<EngineMessage, { type: "result" }> => frame.type === "result");
  const inTurn = () => { const late = new Peer(); hub.attach(late); hub.detach(late); return late.frames[0]?.type === "hello" && late.frames[0].activity === "turn"; };
  /** Le tour ouvert par `open` attend la lecture ; la personne l'arrête avant qu'elle ne finisse. */
  const stopped = async (id: string, open: () => void) => {
    held = new Promise<void>(resolve => { release = resolve; });
    hub.handle(peer, JSON.stringify({ type: "variables", id: `lecture-${id}`, agentId: "main" }));
    open();
    await until(inTurn);
    hub.handle(peer, JSON.stringify({ type: "interrupt", id: `arret-${id}` }));
    assert.deepEqual(peer.ack(`arret-${id}`), { type: "ack", id: `arret-${id}`, ok: true });
    await tick();
    release();
    await hub.waitForTurn();
    const result = results().at(-1)!;
    assert.deepEqual([calls, result.ok, !result.ok && result.reason], [0, false, "Turn interrupted."], id);
    assert.equal(peer.ack(`lecture-${id}`)?.ok, true, "la lecture en cours aboutit");
  };

  // L'événement d'abord : un arrêt suspend ensuite les réveils.
  await stopped("événement", () => { depositEvent(log.directory, { schemaVersion: 1, id: "e1", source: "test", at: "2026-12-23T09:00:00.000Z", text: "Relire", ifActive: "hold", ifIdle: "wake" }); });
  assert.deepEqual(traces.filter(row => row.type.startsWith("event_")).map(row => [row.type, row.delayMs]), [["event_deferred", 60_000]]);
  assert.equal(session.events?.overview().eventCount, 1, "l'événement attend un autre essai");

  const { id } = session.widgets!.handle({ type: "ui.show", html: "<p>x</p>", title: "Analyse", wake: ["analyser"] }, new AbortController().signal) as { id: string };
  await stopped("widget", () => hub.handle(peer, JSON.stringify({ type: "widget_event", id: "clic", widget: id, name: "analyser", value: 1, gesture: true })));
  assert.match(session.widgets!.notice() ?? "", new RegExp(`Widget event pending · ${id} \\(1\\)`), "le clic s'annoncera au tour suivant");

  const typed = randomUUID();
  await stopped("message", () => hub.handle(peer, JSON.stringify({ type: "send", id: typed, text: "travaille" })));
  // Sans ce résultat, un renvoi répondrait « issue inconnue » et une reprise ferait vérifier des effets qui n'existent pas.
  const { row } = session.admit(typed, "travaille", true)!;
  assert.deepEqual([row.result, row.unanswered], [{ ok: false, reason: "Turn interrupted." }, true]);
  assert.equal(results().length, 3);
  assert.ok(!peer.frames.some(frame => frame.type === "event" && frame.event.type === "turn_started"), "aucun tour n'a commencé");
  hub.handle(peer, JSON.stringify({ type: "send", id: "m2", text: "reprends" }));
  await hub.waitForTurn();
  assert.deepEqual([calls, results().at(-1)?.ok], [1, true], "l'arrêt ne vaut que pour le tour qu'il visait");
});

test("un worker fermé garde l'aperçu de ses variables", timeout, async t => {
  const { session } = await python(t);
  const pythons = new EnginePythons(() => new Date("2026-12-15T10:00:00Z"));
  pythons.attach("child:1", session.agent, session.runtime);
  await pythons.capture("child:1", session.agent, session.runtime, AbortSignal.timeout(5000));
  const saved = await pythons.list("child:1", AbortSignal.timeout(5000));
  assert.deepEqual([saved.closed, saved.at], [true, "2026-12-15T10:00:00.000Z"]);
  assert.ok(["fichiers", "secret_de_test", "notes"].every(name => saved.variables.some(row => row.name === name)));
  await assert.rejects(pythons.detail("child:1", { name: "notes", path: [], offset: 0 }, AbortSignal.timeout(5000)), /Python kernel closed\. Only the preview saved at shutdown/);
  // Un nouvel agent du même nom (reprise) repart d'un Python vivant.
  pythons.attach("child:1", session.agent, session.runtime);
  assert.equal((await pythons.list("child:1", AbortSignal.timeout(5000))).closed, false);
});

test("un worker arrêté ou en échec est libéré à la fin de son Python, sans toucher à l'aperçu d'un worker fermé normalement", timeout, async t => {
  const { session } = await python(t);
  const started = await Promise.all([PythonRuntime.start(), PythonRuntime.start()]);
  t.after(() => Promise.all(started.map(runtime => runtime.close())));
  const [stopped, finished] = started as [PythonRuntime, PythonRuntime];
  const pythons = new EnginePythons();
  pythons.attach("child:1", session.agent, stopped);
  pythons.attach("child:2", session.agent, finished);
  assert.equal((await finished.execute("trouvaille = 42")).status, "ok");
  // Seul un worker qui aboutit passe par `capture` avant la fermeture de son Python.
  await pythons.capture("child:2", session.agent, finished, AbortSignal.timeout(5000));
  await Promise.all(started.map(runtime => runtime.close()));
  assert.deepEqual([...pythons["live"].keys()], [], "ni l'agent ni son fil ne restent en mémoire");
  await assert.rejects(pythons.list("child:1", AbortSignal.timeout(5000)), /No known Python kernel for this agent\./);
  const saved = await pythons.list("child:2", AbortSignal.timeout(5000));
  assert.deepEqual([saved.closed, saved.variables.find(row => row.name === "trouvaille")?.preview], [true, "42"]);
  // Un nom repris par un autre Python avant la fin de l'ancien garde le nouveau.
  const old = await PythonRuntime.start();
  t.after(() => old.close());
  pythons.attach("child:1", session.agent, old);
  pythons.attach("child:1", session.agent, session.runtime);
  await old.close();
  assert.equal((await pythons.list("child:1", AbortSignal.timeout(5000))).closed, false);
});

test("la page range les variables lues par agent", () => {
  const state = initialState();
  const frame = (value: unknown) => parseFrame(JSON.stringify(value))!;
  reduce(state, frame({ type: "variables", request: "c1", agentId: "main", snapshot: { variables: [{ name: "fichiers", type: "list", preview: "<14 items> […]" }], omitted: 2, closed: false, at: "2026-12-15T10:00:00Z" } }));
  assert.deepEqual(state.variables.main, { variables: [{ name: "fichiers", type: "list", preview: "<14 items> […]" }], omitted: 2, closed: false, at: "2026-12-15T10:00:00Z" });
  assert.equal(sizeOf("list", "<14 items> […]"), "14 items");
  assert.equal(sizeOf("dict", "<5 items> {…}"), "5 keys");
  assert.equal(sizeOf("set", "<1 items, contents not inspected>"), "1 item");
  assert.equal(sizeOf("str", '"<3 items>"'), "", "aucune taille inventée");
  reduce(state, frame({ type: "variable", request: "c2", agentId: "main", value: { name: "fichiers", path: [], offset: 0, type: "list", preview: "…", total: 14, omitted: 0, next: 25, children: [{ index: 0, label: "[0]", type: "str", preview: '"a"', expandable: true }] } }));
  assert.equal(state.variable?.value.children[0]?.label, "[0]");
  reduce(state, frame({ type: "variables", request: "c3", agentId: "child:1", snapshot: { variables: [], omitted: 0, closed: true, at: "" } }));
  assert.ok(state.variable, "une liste d'un autre agent ne touche pas au détail ouvert");
  reduce(state, frame({ type: "variables", request: "c4", agentId: "main", snapshot: { variables: [], omitted: 0, closed: false, at: "" } }));
  assert.equal(state.variable, undefined, "une relecture du même agent referme le détail périmé");
  assert.equal(parseFrame(JSON.stringify({ type: "variables", request: "c5", agentId: "main", snapshot: { variables: "non" } })), undefined);
  assert.equal(parseFrame(JSON.stringify({ type: "variable", request: "c6", agentId: "main", value: { name: "x", path: [-1], type: "int", preview: "1" } })), undefined);
  assert.equal(state.dropped, 0);
});

type LiveFrame = Extract<EngineMessage, { type: "variables" }> & { live?: boolean };
const liveFrames = (peer: Peer) => peer.frames.filter((frame): frame is LiveFrame => frame.type === "variables" && (frame as LiveFrame).live === true);
const preview = (frame: LiveFrame | undefined, name: string) => frame?.snapshot.variables.find(row => row.name === name)?.preview;
const MAIN_CELLS = ['compteur = 1\nsecret_direct = "valeur-" + "tres-privee"\njeton = "sk-" + "essai-" + "masque-123456"', "compteur += 1\nnouveau = [1, 2]\ncompteur", 'print("souligne", _)'];

/** Un vrai tour : le faux modèle demande des cellules, l'outil python_repl les exécute dans un vrai kernel. */
async function liveTurn(t: TestContext, options: { watch?: string[]; unwatch?: boolean; breakInspection?: boolean; worker?: boolean; cells?: string[]; delayInspection?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "octave-variables-direct-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-4.1-mini", environment: {}, secrets: ["sk-essai-masque-123456"] });
  const traces: { type: string; agentId?: string }[] = [];
  const pythons = new EnginePythons(() => new Date("2026-12-16T09:30:00Z"));
  const scripts = { main: options.worker ? ["avant = 1\nr = await task.run('MISSION-WORKER', name='lecture')"] : [...(options.cells ?? MAIN_CELLS)], worker: ["trouvaille = 40 + 2", "trouvaille += 1"] };
  let mainId: string | undefined;
  const calls = new Map<string, number>(), results = new Map<string, string[]>();
  const stream: StreamFn = (model, context, streamOptions) => {
    const id = streamOptions?.sessionId ?? "", script = id === mainId ? scripts.main : scripts.worker, call = calls.get(id) ?? 0;
    calls.set(id, call + 1);
    results.set(id === mainId ? "main" : "worker", context.messages.flatMap(message => message.role === "toolResult"
      ? [message.content.map(block => block.type === "text" ? block.text : "").join("")] : []));
    const code = script[call], stopReason = code === undefined ? "stop" as const : "toolUse" as const;
    const content: AssistantMessage["content"] = code === undefined ? [{ type: "text", text: "fini" }] : [{ type: "toolCall", id: `outil-${call}`, name: "python_repl", arguments: { code } }];
    const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const events = createAssistantMessageEventStream();
    queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
    return events;
  };
  let inspections = 0;
  const spy = (runtime: AgentSession["runtime"]) => {
    const execute = runtime.execute.bind(runtime);
    runtime.execute = async (code, signal, cell) => {
      if (code.startsWith("# Local TUI inspection")) { inspections++; if (options.breakInspection) throw new Error("inspection cassée"); if (options.delayInspection) await new Promise(resolve => setTimeout(resolve, options.delayInspection)); }
      return execute(code, signal, cell);
    };
  };
  const session = await AgentSession.start({ ...access, stream }, "openai/gpt-4.1-mini", undefined, { resourceDiscovery: "none", ...(options.worker ? {} : { subagents: "disabled" as const }),
    onTrace(event) { traces.push(event as { type: string }); log.onTrace(event); },
    onAgent(agent, agentId, runtime) { if (agentId === "main") mainId = agent.sessionId; log.onAgent(agent, agentId); spy(runtime); pythons.attach(agentId, agent, runtime); } });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const hub = new EngineHub(session, log);
  hub.bindPythons(pythons);
  const watcher = new Peer(), other = new Peer();
  hub.attach(watcher);
  hub.attach(other);
  for (const agentId of options.watch ?? []) hub.handle(watcher, JSON.stringify({ type: "watch_variables", id: `w-${agentId}`, agentId, on: true }));
  if (options.unwatch) for (const agentId of options.watch ?? []) hub.handle(watcher, JSON.stringify({ type: "watch_variables", id: `u-${agentId}`, agentId, on: false }));
  hub.handle(watcher, JSON.stringify({ type: "send", id: "s", text: "travaille" }));
  await hub.waitForTurn();
  const result = watcher.frames.find((frame): frame is Extract<EngineMessage, { type: "result" }> => frame.type === "result");
  return { hub, session, log, watcher, other, result, scripts, cellCount: () => traces.filter(event => event.type === "cell_end" || event.type === "cell_finished").length, inspections: () => inspections, results, cells: traces.filter(event => event.type.startsWith("cell_")).map(event => `${event.agentId}:${event.type}`),
    journal: () => readFileSync(log.path, "utf8") };
}

test("un abonné reçoit les variables à la fin de chaque cellule pendant le tour", timeout, async t => {
  assert.deepEqual(parseCommand(JSON.stringify({ type: "watch_variables", id: "w", agentId: "main", on: true })), { type: "watch_variables", id: "w", agentId: "main", on: true });
  assert.equal(parseCommand(JSON.stringify({ type: "watch_variables", id: "w", agentId: "main" })).type, "ack", "sans `on`, la commande est refusée");
  const { watcher, other, result, inspections, journal } = await liveTurn(t, { watch: ["main"] });
  assert.deepEqual(watcher.ack("w-main"), { type: "ack", id: "w-main", ok: true });
  assert.equal(result?.ok, true);
  const frames = liveFrames(watcher);
  assert.equal(frames.length, MAIN_CELLS.length, "un instantané par cellule terminée");
  assert.equal(inspections(), MAIN_CELLS.length);
  assert.ok(frames.every(frame => frame.request === "w-main" && frame.agentId === "main" && frame.snapshot.closed === false && frame.snapshot.at === "2026-12-16T09:30:00.000Z"));
  assert.deepEqual([preview(frames[0], "compteur"), preview(frames[0], "nouveau")], ["1", undefined]);
  assert.deepEqual([preview(frames[1], "compteur"), preview(frames[1], "nouveau")], ["2", "<2 items> [1, 2]"]);
  assert.equal(preview(frames[0], "secret_direct"), '"valeur-tres-privee"', "la valeur part dans la trame éphémère");
  assert.equal(preview(frames[0], "jeton"), '"[REDACTED]"', "la trame passe par le masque du journal");
  // Chaque instantané précède la cellule suivante : il sort avant l'événement de journal qui l'ouvre.
  const order = watcher.frames.flatMap(frame => frame.type === "variables" ? ["instantané"] : frame.type === "event" && frame.event.type === "tool_started" ? ["cellule"] : []);
  assert.deepEqual(order, ["cellule", "instantané", "cellule", "instantané", "cellule", "instantané"]);
  assert.ok(!other.frames.some(frame => frame.type === "variables"), "un client non abonné ne reçoit rien");
  assert.ok(!journal().includes("valeur-tres-privee") && !journal().includes("<2 items>"), "aucune valeur dans le journal");
  assert.ok(!journal().includes("Local TUI inspection") && !journal().includes("watch_variables"), "ni la cellule interne ni l'abonnement n'entrent au journal");
});

test("sans abonné, aucune cellule d'inspection ne s'ajoute au tour", timeout, async t => {
  const none = await liveTurn(t);
  assert.equal(none.result?.ok, true);
  assert.equal(none.inspections(), 0);
  assert.equal(liveFrames(none.watcher).length, 0);
  const gone = await liveTurn(t, { watch: ["main"], unwatch: true });
  assert.deepEqual(gone.watcher.ack("u-main"), { type: "ack", id: "u-main", ok: true });
  assert.equal(gone.inspections(), 0, "un abonnement retiré ne coûte plus rien");
  // Un client parti emporte son abonnement.
  gone.hub.handle(gone.watcher, JSON.stringify({ type: "watch_variables", id: "w2", agentId: "main", on: true }));
  gone.hub.detach(gone.watcher);
  const before = gone.cellCount();
  // Le rang suivant du script a servi à la réponse finale du premier tour.
  gone.scripts.main[gone.scripts.main.length + 1] = "apres_depart = 1";
  await gone.session.runTurn("encore");
  assert.ok(gone.cellCount() > before, "le second tour exécute bien une cellule");
  assert.equal(gone.inspections(), 0, "un client détaché ne coûte plus rien");
  const bare = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, none.log);
  const old = new Peer();
  bare.attach(old);
  bare.handle(old, JSON.stringify({ type: "watch_variables", id: "x", agentId: "main", on: true }));
  assert.deepEqual(old.ack("x"), { type: "ack", id: "x", ok: false, reason: "Variable inspection is unavailable on this engine." });
});

test("un instantané en direct ne change ni la numérotation ni les sorties des cellules", timeout, async t => {
  const plain = await liveTurn(t), watched = await liveTurn(t, { watch: ["main"] });
  assert.equal(watched.inspections(), MAIN_CELLS.length);
  const seen = watched.results.get("main")!;
  assert.equal(seen.length, MAIN_CELLS.length);
  assert.deepEqual(seen, plain.results.get("main"), "l'agent lit les mêmes résultats d'outil, au caractère près");
  const numbers = seen.map(text => Number(/^cell=cell-(\d+) status=ok/.exec(text)?.[1]));
  assert.deepEqual(numbers, [numbers[0], numbers[0]! + 1, numbers[0]! + 2], "numérotation continue");
  assert.match(seen[1]!, /\[result\]\n2\n/);
  assert.match(seen[2]!, /\[stdout\]\nsouligne 2\n/, "`_` garde le résultat de la cellule de l'agent");
  assert.deepEqual(watched.cells, plain.cells, "mêmes traces de cellule");
  const after = await watched.session.runtime.execute("sorted(k for k in globals() if 'harness_tui' in k)");
  assert.equal(after.result, "[]", "l'inspection ne laisse aucun nom dans le Python");
});

test("un instantané en direct qui échoue laisse le tour continuer", timeout, async t => {
  const plain = await liveTurn(t), broken = await liveTurn(t, { watch: ["main"], breakInspection: true });
  assert.equal(broken.inspections(), MAIN_CELLS.length, "une tentative par cellule, sans reprise");
  assert.deepEqual([broken.result?.ok, broken.result?.ok && broken.result.text], [true, "fini"]);
  assert.equal(liveFrames(broken.watcher).length, 0, "aucune trame : la page garde l'instantané précédent");
  assert.deepEqual(broken.results.get("main"), plain.results.get("main"));
  assert.ok(!broken.journal().includes("inspection cassée"));
});

test("un instantané en direct attend le Python sans interrompre une tâche de fond de l'agent", timeout, async t => {
  // La tâche de fond retient le seul fil du Python après la fin de la cellule, avant que la lecture n'y arrive :
  // la lecture attend, elle ne coupe rien. Une interruption sur délai lèverait KeyboardInterrupt dans la tâche.
  const cells = ['import asyncio, time\nasync def lent():\n    await asyncio.sleep(0.05)\n    time.sleep(1.2)\n    globals()["fond"] = "fini"\ntache = asyncio.create_task(lent())', "print(tache.done(), tache.cancelled() or tache.exception())"];
  const { watcher, result, results, session } = await liveTurn(t, { watch: ["main"], cells, delayInspection: 200 });
  assert.equal(result?.ok, true);
  const frames = liveFrames(watcher);
  assert.equal(frames.length, 2);
  assert.equal(preview(frames[0], "fond"), '"fini"', "l'instantané part quand le Python se libère");
  assert.match(results.get("main")![1]!, /\[stdout\]\nTrue None\n/, "la tâche de fond a fini normalement");
  assert.equal((await session.runtime.execute("1 + 1")).result, "2", "le Python reste utilisable");
});

test("le Python d'un worker est suivi en direct comme celui du principal", timeout, async t => {
  const { watcher, result, results, journal } = await liveTurn(t, { watch: ["child:1"], worker: true });
  assert.equal(result?.ok, true);
  assert.equal(results.get("worker")?.length, 2, "le worker a bien exécuté ses deux cellules");
  const frames = liveFrames(watcher);
  assert.deepEqual(frames.map(frame => [frame.agentId, frame.request, preview(frame, "trouvaille")]), [["child:1", "w-child:1", "42"], ["child:1", "w-child:1", "43"]]);
  assert.ok(!frames.some(frame => preview(frame, "avant") !== undefined), "le principal, non suivi, n'est pas lu");
  assert.ok(!journal().includes('"42"'));
});

test("la page repère les variables nouvelles ou modifiées depuis l'instantané précédent", () => {
  const state = initialState();
  const frame = (value: unknown) => parseFrame(JSON.stringify(value))!;
  const rows = (...values: [string, string, string][]) => values.map(([name, type, preview]) => ({ name, type, preview }));
  const push = (variables: unknown, extra: object = { live: true }) => reduce(state, frame({ type: "variables", request: "w", agentId: "main", ...extra,
    snapshot: { variables, omitted: 0, closed: false, at: "2026-12-16T09:30:00Z" } }));
  push(rows(["a", "int", "1"], ["b", "str", '"x"']));
  assert.deepEqual(state.liveVariables.main, { changed: [] }, "sans instantané précédent, rien n'est repéré");
  reduce(state, frame({ type: "variable", request: "d", agentId: "main", value: { name: "a", path: [], offset: 0, type: "int", preview: "1", total: 0, omitted: 0, next: null, children: [] } }));
  push(rows(["a", "int", "2"], ["b", "str", '"x"'], ["c", "list", "<0 items> []"]));
  assert.deepEqual(state.liveVariables.main, { changed: ["a", "c"] }, "valeur modifiée et nom nouveau");
  assert.equal(state.variables.main?.variables.length, 3);
  assert.ok(state.variable, "un instantané en direct ne referme pas le détail ouvert");
  push(rows(["a", "float", "2"], ["b", "str", '"x"'], ["c", "list", "<0 items> []"]));
  assert.deepEqual(state.liveVariables.main, { changed: ["a"] }, "un changement de type compte");
  push(rows(["a", "float", "2"]), { live: true, agentId: "child:1" });
  assert.deepEqual([state.liveVariables["child:1"], state.liveVariables.main], [{ changed: [] }, { changed: ["a"] }], "chaque agent a ses repères");
  reduce(state, frame({ type: "result", turnId: "s:1", ok: true, text: "fini" }));
  assert.deepEqual(state.liveVariables, {}, "les repères d'un tour ne passent pas au suivant");
  push(rows(["a", "float", "9"]));
  assert.deepEqual(state.liveVariables.main, { changed: ["a"] });
  // La relecture au repos remplace l'instantané et efface les repères.
  push(rows(["a", "float", "3"]), {});
  assert.equal(state.liveVariables.main, undefined);
  assert.equal(state.variable, undefined);
  assert.equal(state.dropped, 0);
});
