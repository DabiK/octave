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
  const done = async () => { while (peer.btw.at(-1)?.busy) await pause(10); };
  await session.runtime.execute("main_only = 1");
  await session.runTurn("historique-parent");
  // Une projection compactée masque la première réponse, encore présente dans le fil public.
  const projection = t.mock.method(session.compaction!, "resumeMessages", (messages: AgentMessage[]) => messages.filter(message => message.role !== "assistant"));
  command({ type: "btw_open", text: "question-privée" });
  projection.mock.restore();
  await done();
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
    while (!session.runtime.activeCellId || !calls.length) await pause(10);
    hub.handle(peer, JSON.stringify({ type: "btw_open", id: "1", text: "side-question" }));
    while (peer.btw.at(-1)?.busy) await pause(10);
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
