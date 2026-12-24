import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { EngineHub } from "../../src/engine/hub.ts";
import { depositEvent } from "../../src/event-inbox.ts";
import { AgentSession } from "../../src/session.ts";
import { SessionLog } from "../../src/session-log.ts";
import { createModelAccess } from "../../src/models.ts";

// Processus jetable. Un événement ouvre un tour, dont la première cellule tue ce moteur après son effet.
// Avec « appel », le moteur meurt pendant le premier appel du modèle, avant toute réponse.
const root = process.argv[2]!, model = "openai/gpt-4.1-mini";
const log = new SessionLog({ root, model, mode: "chat", environment: {}, subagents: "disabled" });
const access = createModelAccess({ OPENAI_API_KEY: "test-seulement" });
const session = await AgentSession.start({ ...access, stream(m) {
  if (process.argv[3] === "appel") process.kill(process.pid, "SIGKILL");
  const stream = createAssistantMessageEventStream();
  const code = `import os, signal\nwith open(${JSON.stringify(join(root, "effet.txt"))}, "a") as f: f.write("X")\nos.kill(${process.pid}, signal.SIGKILL)`;
  const message: AssistantMessage = { role: "assistant", api: m.api, provider: m.provider, model: m.id,
    content: [{ type: "toolCall", id: "effet-unique", name: "python_repl", arguments: { code } }],
    stopReason: "toolUse", timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", reason: "toolUse", message });
  stream.end();
  return stream;
} }, model, undefined, { resourceDiscovery: "none", subagents: "disabled", onAgent: log.onAgent,
  onTrace: log.onTrace, resumeSave: { directory: log.directory, sessionId: log.identity.sessionId } });
new EngineHub(session, log, { eventPollMs: 5 });
// Remis à ce même tour dès son premier appel : il a quitté la boîte quand le moteur meurt.
depositEvent(log.directory, { schemaVersion: 1, id: "crash-2", source: "slack", at: "2026-12-23T08:00:00Z", text: "Remis avant la coupure", ifActive: "deliver", ifIdle: "hold" });
depositEvent(log.directory, { schemaVersion: 1, id: "crash-1", source: "schedule", at: "2026-12-23T09:00:00Z", text: "Écrire une fois", ifActive: "hold", ifIdle: "wake" });
setTimeout(() => { throw new Error("Le moteur aurait dû s’arrêter pendant la cellule."); }, 8000);
