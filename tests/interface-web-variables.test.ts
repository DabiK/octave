import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { sizeOf } from "../gui/src/format.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { EnginePythons } from "../src/engine/pythons.ts";
import { createModelAccess } from "../src/models.ts";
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
  assert.match(row("fichiers")!.preview, /^<4 éléments> \["src\/a.py"/);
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
  assert.deepEqual(asker.ack("g"), { type: "ack", id: "g", ok: false, reason: "Aucun Python connu pour cet agent." });

  assert.equal(other.frames.length, replayed, "l'autre client ne reçoit rien");
  assert.equal(traces.length, seen, "aucune trace de cellule pour une inspection");
  assert.equal(readFileSync(log.path, "utf8"), before, "le journal n'a pas bougé");
  assert.ok(!readFileSync(log.path, "utf8").includes("valeur-tres-privee"));

  hub.handle(asker, JSON.stringify({ type: "send", id: "s", text: "travaille" }));
  await tick();
  hub.handle(asker, JSON.stringify({ type: "variables", id: "h", agentId: "main" }));
  assert.deepEqual(asker.ack("h"), { type: "ack", id: "h", ok: false, reason: "Inspection disponible au repos, après la réponse." });
  release();
  await hub.waitForTurn();
  const after = await session.runtime.execute("fichiers.append('src/e.py')");
  assert.equal(after.status, "ok", "le Python reste utilisable après les inspections");

  const bare = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  const old = new Peer();
  bare.attach(old);
  bare.handle(old, JSON.stringify({ type: "variables", id: "x", agentId: "main" }));
  assert.deepEqual(old.ack("x"), { type: "ack", id: "x", ok: false, reason: "Inspection des variables indisponible sur ce moteur." });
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

test("un worker fermé garde l'aperçu de ses variables", timeout, async t => {
  const { session } = await python(t);
  const pythons = new EnginePythons(() => new Date("2026-12-15T10:00:00Z"));
  pythons.attach("child:1", session.agent, session.runtime);
  await pythons.capture("child:1", session.agent, session.runtime, AbortSignal.timeout(5000));
  const saved = await pythons.list("child:1", AbortSignal.timeout(5000));
  assert.deepEqual([saved.closed, saved.at], [true, "2026-12-15T10:00:00.000Z"]);
  assert.ok(["fichiers", "secret_de_test", "notes"].every(name => saved.variables.some(row => row.name === name)));
  await assert.rejects(pythons.detail("child:1", { name: "notes", path: [], offset: 0 }, AbortSignal.timeout(5000)), /Python fermé : seul l’aperçu enregistré/);
  // Un nouvel agent du même nom (reprise) repart d'un Python vivant.
  pythons.attach("child:1", session.agent, session.runtime);
  assert.equal((await pythons.list("child:1", AbortSignal.timeout(5000))).closed, false);
});

test("la page range les variables lues par agent", () => {
  const state = initialState();
  const frame = (value: unknown) => parseFrame(JSON.stringify(value))!;
  reduce(state, frame({ type: "variables", request: "c1", agentId: "main", snapshot: { variables: [{ name: "fichiers", type: "list", preview: "<14 éléments> […]" }], omitted: 2, closed: false, at: "2026-12-15T10:00:00Z" } }));
  assert.deepEqual(state.variables.main, { variables: [{ name: "fichiers", type: "list", preview: "<14 éléments> […]" }], omitted: 2, closed: false, at: "2026-12-15T10:00:00Z" });
  assert.equal(sizeOf("list", "<14 éléments> […]"), "14 éléments");
  assert.equal(sizeOf("dict", "<5 éléments> {…}"), "5 clés");
  assert.equal(sizeOf("set", "<1 éléments ; contenu non inspecté>"), "1 élément");
  assert.equal(sizeOf("str", '"<3 éléments>"'), "", "aucune taille inventée");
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
