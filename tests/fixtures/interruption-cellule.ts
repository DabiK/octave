import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AgentSession } from "../../src/session.ts";
import { SessionLog } from "../../src/session-log.ts";
import { createModelAccess } from "../../src/models.ts";

// Processus jetable. La cellule interrompt exclusivement ce moteur après avoir fermé le fichier.
const root = process.argv[2]!, model = "openai/gpt-4.1-mini";
const log = new SessionLog({ root, model, mode: "chat", environment: {}, subagents: "disabled" });
const access = createModelAccess({ OPENAI_API_KEY: "test-seulement" });
const session = await AgentSession.start({ ...access, stream(m) {
  const stream = createAssistantMessageEventStream();
  const code = `import os, signal\nwith open(${JSON.stringify(join(root, "effet.txt"))}, "a") as f: f.write("X")\nos.kill(${process.pid}, signal.SIGKILL)`;
  const message: AssistantMessage = { role: "assistant", api: m.api, provider: m.provider, model: m.id,
    content: [{ type: "toolCall", id: "action-unique", name: "python_repl", arguments: { code } }],
    stopReason: "toolUse", timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", reason: "toolUse", message });
  stream.end();
  return stream;
} }, model, undefined, { resourceDiscovery: "none", subagents: "disabled", onAgent: log.onAgent,
  onTrace: log.onTrace, resumeSave: { directory: log.directory, sessionId: log.identity.sessionId } });
const prompt = "Écrire une fois";
const admitted = session.admit(process.argv[3]!, prompt)!;
await session.runTurn(prompt, undefined, admitted.row);
throw new Error("Le moteur aurait dû s’arrêter pendant la cellule.");
