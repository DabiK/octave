import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { EngineInfo } from "../src/engine/discovery.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { startEngineServer } from "../src/engine/server.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

test("une cellule de 10 000 print garde ouvert un WebSocket qui lit le direct", { timeout: 15000 }, async t => {
  const selector = "openai/gpt-4.1-mini";
  const root = mkdtempSync(join(tmpdir(), "harness-attache-socket-"));
  const log = new SessionLog({ root, model: selector, mode: "chat", environment: {} });
  const hub = new EngineHub(undefined, log);
  let server: Awaited<ReturnType<typeof startEngineServer>> | undefined, session: AgentSession | undefined, socket: WebSocket | undefined;
  t.after(async () => {
    socket?.close();
    try { await session?.close(); await hub.waitForTurn(); }
    finally {
      try { log.finish("finished"); await server?.close("Fin de l’essai."); }
      finally { hub.close("Fin de l’essai."); rmSync(root, { recursive: true, force: true }); }
    }
  });
  let calls = 0;
  session = await AgentSession.start({ ...createModelAccess({ OPENAI_API_KEY: "test-only" }), stream(model) {
    const events = createAssistantMessageEventStream(), first = ++calls === 1;
    const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
      content: first ? [{ type: "toolCall", id: "print", name: "python_repl", arguments: { code: "for i in range(10_000): print(i)" } }]
        : [{ type: "text", text: "Cellule terminée" }],
      stopReason: first ? "toolUse" : "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    events.push({ type: "done", reason: first ? "toolUse" : "stop", message });
    events.end();
    return events;
  } }, selector, undefined, { resourceDiscovery: "none",
    onAgent(agent, id) { log.onAgent(agent, id); hub.onAgent(agent, id); },
    onTrace(event) { log.onTrace(event); hub.onTrace(event); } });
  hub.bindSession(session);
  server = await startEngineServer(hub, log);
  const info: EngineInfo = JSON.parse(readFileSync(server.path, "utf8"));
  const url = new URL(info.url);
  url.searchParams.set("token", info.token);
  const client = socket = new WebSocket(url);
  const closed = once(client, "close", { signal: t.signal }).then(([event]) => { throw new Error(`WebSocket fermé avant le résultat (${event.code}).`); });
  let updates = 0, activities = 0, receivedChars = 0;
  const result = await Promise.race([closed, new Promise<EngineMessage>(resolve => {
    client.addEventListener("message", event => {
      const frame: EngineMessage = JSON.parse(String(event.data));
      if (frame.type === "live") client.send(JSON.stringify({ type: "send", id: "essai", text: "Exécuter la cellule de test" }));
      if (frame.type === "trace" && frame.event.type === "runtime_event") updates++;
      if (frame.type === "event" && frame.event.type === "python_activity" && frame.event.data.channel === "stdout") {
        activities++;
        receivedChars += Number(frame.event.data.receivedChars);
      }
      if (frame.type === "result") resolve(frame);
    });
  })]);
  assert.equal(result.type === "result" && result.ok && result.text, "Cellule terminée");
  assert.ok(activities > 0 && activities < 200);
  assert.equal(receivedChars, 48_890);
  assert.ok(updates > 0 && updates < 200);
  assert.equal(client.readyState, WebSocket.OPEN);
});
