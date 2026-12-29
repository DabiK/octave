import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";

const selector = "opencode-go/deepseek-v4.1-flash";
let sequence = 0;
function reply(model: Parameters<StreamFn>[0], text: string, code = false) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: code ? [{ type: "toolCall", id: "b" + ++sequence, name: "python_repl", arguments: { code: text } }] : [{ type: "text", text }],
    stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
  stream.end();
  return stream;
}

class Peer {
  frames: EngineMessage[] = [];
  send(json: string) { this.frames.push(JSON.parse(json)); }
  close() {}
  buffered() { return 0; }
  get btw() { return this.frames.filter(frame => frame.type === "btw"); }
}

test("BTW hérite du fil, conserve son Python, observe le principal et transmet au prochain appel sans réveil ni journal privé", { timeout: 20000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {}, secrets: ["secret-btw-000001"] });
  const main: string[] = [], side: string[] = [];
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    const input = JSON.stringify(context.messages);
    if (!input.includes("ephemeral")) { main.push(input); return reply(model, "principal-" + main.length); }
    side.push(input);
    if (side.length === 1) return reply(model, `assert 'main_only' not in globals()
x = 42
s = await parent.status()
assert s.session_id == "${log.identity.sessionId}"
print("premier-ok", s.activity)`, true);
    if (side.length === 3) return reply(model, `assert x == 42
rows = await parent.messages(after=0)
assert any(m.text == 'principal-1' for m in rows)
assert any(m.text == 'principal-2' for m in rows)
assert not await parent.messages(after=rows[-1].seq)
await parent.send("conseil-transmis")
print("second-ok")`, true);
    return reply(model, "réponse-privée secret-btw-000001");
  } }, selector, undefined, { onTrace: log.onTrace, onAgent: log.onAgent, compaction: { directory: root, objective: "test" } });
  const hub = new EngineHub(session, log), peer = new Peer();
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  const command = (args: object) => {
    hub.handle(peer, JSON.stringify({ id: "q", ...args }));
    const ack = peer.frames.at(-1);
    assert.ok(ack?.type === "ack" && ack.ok, JSON.stringify(ack));
  };
  const done = async () => { while (peer.btw.at(-1)?.busy) await pause(10, undefined, { signal: t.signal }); };
  await session.runtime.execute("main_only = 1");
  await session.runTurn("historique-parent");
  // Une projection compactée masque la première réponse, encore présente dans le fil public.
  const projection = t.mock.method(session.compaction!, "resumeMessages", (messages: AgentMessage[]) => messages.filter(message => message.role !== "assistant"));
  const activity = () => JSON.parse(readFileSync(join(log.directory, "presence.json"), "utf8")).activity;
  command({ type: "btw_open", text: "question-privée" });
  projection.mock.restore();
  assert.equal(activity(), "running", "le service ne doit pas arrêter une réponse en cours pour une mise à jour");
  await done();
  assert.equal(activity(), "idle");
  assert.match(side[0]!, /historique-parent/);
  assert.doesNotMatch(side[0]!, /principal-1/);
  assert.match(side[1]!, /premier-ok idle/);
  assert.match(JSON.stringify(peer.btw), /réponse-privée/);
  assert.doesNotMatch(JSON.stringify(peer.btw), /secret-btw-000001/);
  const chat = peer.btw.at(-1)!.chat;
  await session.runTurn("suite du principal");
  command({ type: "btw_send", chat, text: "transmets le conseil" });
  await done();
  assert.match(JSON.stringify(JSON.parse(side[3]!).at(-1)), /second-ok/);
  assert.equal(main.length, 2);
  const reconnect = new Peer();
  hub.attach(reconnect);
  assert.match(JSON.stringify(reconnect.btw), /question-privée/);
  command({ type: "btw_close", chat });
  assert.equal(peer.btw.at(-1)?.chat, null);
  const fresh = new Peer();
  hub.attach(fresh);
  assert.equal(fresh.btw.length, 0);
  await session.runTurn("continue");
  await session.runTurn("encore");
  const reloaded = new Peer();
  hub.attach(reloaded);
  const receipt = reloaded.frames.findIndex(frame => frame.type === "btw_delivery");
  assert.ok(receipt >= 0 && receipt < reloaded.frames.findIndex(frame => frame.type === "event" && JSON.stringify(frame).includes("continue")));
  assert.match(main[2]!, /conseil-transmis/);
  assert.doesNotMatch(main[3]!, /conseil-transmis/);
  assert.doesNotMatch(main.join("") + readFileSync(log.path, "utf8"), /question-privée|réponse-privée|premier-ok|second-ok/);
});

test("BTW s'ouvre pendant une cellule du principal et transmet avant la décision suivante", { timeout: 20000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const calls: string[] = [], side: string[] = [];
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    const input = JSON.stringify(context.messages);
    if (input.includes("side-question")) {
      side.push(input);
      return side.length === 1 ? reply(model, `print((await parent.status()).activity)
await parent.send("note-en-direct")`, true) : reply(model, "aparté fini");
    }
    calls.push(input);
    return calls.length === 1 ? reply(model, `import asyncio, pathlib
while not pathlib.Path("release").exists():
    await asyncio.sleep(0.03)`, true) : reply(model, "principal fini");
  } }, selector, undefined, { cwd: root });
  const hub = new EngineHub(session, log), peer = new Peer();
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  const turn = session.runTurn("travail en cours");
  try {
    while (!session.runtime.activeCellId || !calls.length) await pause(10, undefined, { signal: t.signal });
    hub.handle(peer, JSON.stringify({ type: "btw_open", id: "1", text: "side-question" }));
    while (peer.btw.at(-1)?.busy) await pause(10, undefined, { signal: t.signal });
    assert.match(side[0]!, /travail en cours/);
    assert.match(side[0]!, /You are an ephemeral side chat/);
    assert.match(side[0]!, /The parent continues separately/);
    assert.match(side[1]!, /turn/);
    assert.ok(peer.btw.some(frame => frame.item?.role === "queued"));
    assert.equal(calls.length, 1);
  } finally {
    writeFileSync(join(root, "release"), "");
    assert.equal(await turn, "principal fini");
  }
  assert.match(calls[1]!, /note-en-direct/);
  assert.doesNotMatch(calls[1]!, /side-question/);
});

test("fermer la session ferme le Python d'un aparté encore ouvert", { timeout: 20000 }, async t => {
  let pid = 0;
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    const seen = /pid=(\d+)/.exec(JSON.stringify(context.messages.at(-1)));
    if (!seen) return reply(model, "import os\nprint(f'pid={os.getpid()}')", true);
    pid = Number(seen[1]);
    return reply(model, "prêt");
  } }, selector);
  const fork = session.openBtw("parent", "chat", text => text);
  t.after(async () => { await session.close(); await fork.close(); });
  assert.equal(await fork.ask("quel processus ?"), "prêt");
  assert.notEqual(pid, session.runtime.process.pid);
  process.kill(pid, 0); // vivant avant la fermeture
  await session.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("BTW refuse les envois concurrents et les identifiants périmés, puis ignore les réponses après fermeture", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  let finish!: (text: string) => void, closed = 0;
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { throw Error(); },
    openBtw() { return { ask: () => new Promise(resolve => { finish = resolve; }), async close() { closed++; } }; },
  }, log);
  t.after(() => { hub.close("done"); rmSync(root, { recursive: true, force: true }); });
  const peer = new Peer();
  hub.attach(peer);
  const command = (args: object, expected: boolean) => {
    hub.handle(peer, JSON.stringify({ id: "q", ...args }));
    const ack = peer.frames.at(-1);
    assert.ok(ack?.type === "ack" && ack.ok === expected);
  };
  command({ type: "btw_open", text: "hello" }, true);
  const chat = peer.btw.at(-1)!.chat;
  command({ type: "btw_send", chat, text: "duplicate" }, false);
  command({ type: "btw_close", chat }, true);
  assert.equal(closed, 1);
  command({ type: "btw_open" }, true);
  command({ type: "btw_send", chat, text: "stale" }, false);
  command({ type: "btw_close", chat }, false);
  finish("late");
  await pause(0);
  assert.doesNotMatch(JSON.stringify(peer.btw), /duplicate|stale|late/);
  assert.notEqual(peer.btw.at(-1)!.chat, chat);
});

test("BTW garde une note en échec fournisseur, accuse sa remise une seule fois et ne double pas un envoi Python répété", { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-retry-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const main: string[] = [];
  let calls = 0;
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    const input = JSON.stringify(context.messages);
    if (input.includes("question-latérale")) {
      if (calls++ === 0) return reply(model, 'r = await parent.send("reprise-unique")\nassert r == await parent.send("reprise-unique")', true);
      return reply(model, "ok");
    }
    main.push(input);
    if (main.length === 1) throw new Error("offline");
    return reply(model, "ok");
  } }, selector, undefined, { cwd: root, maxModelCalls: 3, modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 0, maxAgentDelayMs: 0 } });
  const hub = new EngineHub(session, log), peer = new Peer();
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "btw_open", id: "1", text: "question-latérale" }));
  while (peer.btw.at(-1)?.busy) await pause(10, undefined, { signal: t.signal });
  await assert.rejects(session.runTurn("premier"));
  const receipts = () => peer.frames.filter(frame => frame.type === "btw_delivery" && frame.status === "delivered");
  assert.equal(receipts().length, 0);
  await session.runTurn("réessai");
  await session.runTurn("encore");
  assert.match(main[1]!, /reprise-unique/);
  assert.equal(main[0]!.split("reprise-unique").length, 2);
  assert.doesNotMatch(main[2]!, /reprise-unique/);
  assert.equal(receipts().length, 1);
  assert.equal(peer.btw.filter(frame => frame.item?.role === "queued").length, 1);
});

test("BTW transmet directement pendant la réponse finale, avec reçu et sans appeler le modèle de l’aparté", { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-live-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {}, secrets: ["secret-test-btw-12345"] });
  const calls: string[] = [];
  const peer = new Peer();
  let hub: EngineHub;
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    calls.push(JSON.stringify(context.messages));
    if (calls.length === 1) {
      hub.handle(peer, JSON.stringify({ type: "btw_open", id: "1" }));
      const chat = peer.btw.at(-1)?.chat;
      for (const id of ["2", "3"]) hub.handle(peer, JSON.stringify({ type: "btw_forward", id, chat,
        noteId: "40f52d7f-aeeb-4b11-a9eb-c3be46477650", text: "à transmettre secret-test-btw-12345" }));
      hub.handle(peer, JSON.stringify({ type: "btw_close", id: "4", chat }));
      return reply(model, "trop tôt");
    }
    return reply(model, "reçu");
  } }, selector, undefined, { cwd: root });
  hub = new EngineHub(session, log);
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  assert.equal(await session.runTurn("initial"), "reçu");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.split("à transmettre").length, 2);
  assert.doesNotMatch(calls[1]! + JSON.stringify(peer.frames), /secret-test-btw-12345/);
  assert.deepEqual(peer.frames.filter(frame => frame.type === "btw_delivery").map(frame => frame.status), ["queued", "delivered"]);
  assert.doesNotMatch(readFileSync(log.path, "utf8"), /à transmettre/);
});

test("BTW borne la file et signale un dépassement définitif sans bloquer les transmissions suivantes", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-limit-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const calls: string[] = [];
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    calls.push(JSON.stringify(context.messages));
    if (calls.length > 1) return reply(model, "ok");
    session.btwInbox.send("chat", "arrivée tardive");
    const events = createAssistantMessageEventStream();
    const error: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
      stopReason: "error", timestamp: Date.now(), errorMessage: "400 This model's maximum context length is 12000 tokens. However, your messages resulted in 15000 tokens",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    events.push({ type: "error", reason: "error", error });
    events.end();
    return events;
  } }, selector, undefined, { cwd: root });
  const hub = new EngineHub(session, log), peer = new Peer();
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  const noteId = session.btwInbox.send("chat", "trop-long-" + "a".repeat(18000));
  assert.throws(() => session.btwInbox.send("chat", "b".repeat(18000)), /queue/i);
  await assert.rejects(session.runTurn("premier"));
  assert.ok(peer.frames.some(frame => frame.type === "btw_delivery" && frame.noteId === noteId && frame.status === "overflow"));
  await session.runTurn("suite");
  assert.doesNotMatch(calls[1]!, /trop-long-/);
  assert.match(calls[1]!, /arrivée tardive/);
});

test("BTW réveille le principal pour une réponse explicite et conserve la demande après Python sans contaminer le tour suivant", { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-ask-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const calls: string[] = [];
  let side = 0;
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    const input = JSON.stringify(context.messages);
    if (input.includes("question-privée")) {
      if (side++ === 0) return reply(model, 'r = await parent.send("Réponds uniquement CODE-42", reply=True)\nassert r.queued', true);
      return reply(model, "transmis");
    }
    calls.push(input);
    if (calls.length === 1) return reply(model, "x = 1", true);
    return reply(model, input.includes("CODE-42") ? "PONG" : "autre");
  } }, selector, undefined, { cwd: root, onTrace: log.onTrace, onAgent: log.onAgent });
  const hub = new EngineHub(session, log), peer = new Peer();
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "btw_open", id: "1", text: "question-privée" }));
  while (peer.btw.at(-1)?.busy) await pause(10, undefined, { signal: t.signal });
  await hub.waitForTurn();
  assert.equal(calls.length, 2);
  for (const input of calls) {
    assert.equal(input.split("CODE-42").length, 2);
    assert.doesNotMatch(input, /question-privée/);
  }
  assert.deepEqual(peer.frames.filter(f => f.type === "result").map(f => f.ok && f.text), ["PONG"]);
  assert.deepEqual(peer.frames.filter(f => f.type === "btw_delivery").map(f => f.status), ["queued", "delivered"]);
  const journal = readFileSync(log.path, "utf8");
  assert.match(journal, /"origin":"btw"/);
  assert.doesNotMatch(journal, /user_message|CODE-42|question-privée/);
  assert.equal(await session.runTurn("suite"), "autre");
});

test("BTW garde la note du tour « ? » après l’appel d’outil, même si elle était déjà livrée", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-question-"));
  const calls: string[] = [];
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    calls.push(JSON.stringify(context.messages));
    if (calls.length === 1) return reply(model, "x = 1", true);
    return reply(model, "ok");
  } }, selector, undefined, { cwd: root });
  t.after(async () => { await session.close(); rmSync(root, { recursive: true, force: true }); });
  session.btwInbox.send("chat", "Réponds uniquement PONG");
  await session.runTurn("?");
  await session.runTurn("autre sujet");
  assert.deepEqual(calls.map(input => input.includes("PONG")), [true, true, false]);
});

test("BTW reprend une demande arrivée pendant la sauvegarde sans réveiller deux fois le principal", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-btw-save-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {}, cwd: root });
  const calls: string[] = [];
  let sent = false;
  const session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: "test" }), stream(model, context) {
    calls.push(JSON.stringify(context.messages));
    return reply(model, "ok");
  } }, selector, undefined, { cwd: root, onAgent: log.onAgent, resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
    onTrace(event) {
      log.onTrace(event);
      if (!sent && event.type === "resume_saved") {
        sent = true;
        session.btwInbox.send("chat", "arrivée après décision", { reply: true });
      }
    } });
  const hub = new EngineHub(session, log), peer = new Peer();
  t.after(async () => { hub.close("done"); await session.close(); rmSync(root, { recursive: true, force: true }); });
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "send", id: "1", text: "départ" }));
  await hub.waitForTurn();
  await hub.waitForTurn();
  assert.equal(calls.length, 2);
  assert.match(calls[1]!, /arrivée après décision/);
  assert.equal(peer.frames.filter(f => f.type === "result").length, 2);
});
