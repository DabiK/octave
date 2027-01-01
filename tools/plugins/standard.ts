// Moteur et noyau réels, modèle déterministe : aucun texte utilisateur n’est exécuté.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { EngineAccess } from "../../gui/server/static.ts";
import { EngineHub } from "../../src/engine/hub.ts";
import { startEngineServer } from "../../src/engine/server.ts";
import { createModelAccess } from "../../src/models.ts";
import { AgentSession } from "../../src/session.ts";
import { SessionLog } from "../../src/session-log.ts";

const code = `ids = plugins.list()
print(ids)
if 'notes' in ids:
    print(discover('search notes', limit=1))
    print((await plugins.notes.search_notes(query='Paris')).notes)
if 'gmail' in ids:
    print((await plugins.gmail.search(query='is:unread')).ids)
if 'jira' in ids:
    print(discover('retrouver mes tickets Jira ouverts', limit=1))
    print((await plugins.jira.my_open_issues()).text)
    print((await plugins.jira.get_issue(key='TEAM-42')).text)`;

export function standard(settings: string) {
  const root = join(settings, "sessions"), model = "openai/gpt-4.1-mini";
  const log = new SessionLog({ root, model, cwd: settings, mode: "chat", environment: {} });
  const sessionId = log.identity.sessionId, hub = new EngineHub(undefined, log);
  let session: AgentSession | undefined, server: Awaited<ReturnType<typeof startEngineServer>> | undefined;
  let access: EngineAccess | undefined, seq = 0;
  const stream: StreamFn = (m, context) => {
    const reply = createAssistantMessageEventStream(), last = context.messages.at(-1);
    const answer = last?.role === "toolResult";
    const content = answer ? JSON.stringify(last.content) : "";
    const text = [content.includes("Book the train") && "Paris · Book the train on Friday. Visit the new library.",
      content.includes("Improve offline mode") && content.includes("Keep drafts when offline") && "TEAM-42 · Improve offline mode — Keep drafts when offline.",
      content.includes("demo-unread-1") && "Unread IDs: demo-unread-1, demo-unread-2."].filter(Boolean).join("\n");
    const message: AssistantMessage = { role: "assistant", api: m.api, model: m.id, provider: m.provider,
      content: answer ? [{ type: "text", text: `Offline demo · ${text || "No matches. Allow Notes or Gmail for this session in Plugins."}` }]
        : [{ type: "toolCall", id: "py" + ++seq, name: "python_repl", arguments: { code } }],
      stopReason: answer ? "stop" : "toolUse", timestamp: Date.now(),
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    reply.push({ type: "done", message, reason: answer ? "stop" : "toolUse" }); reply.end(); return reply;
  };
  return { root, sessionId, get access() { return access; },
    async start(allowedOrigins: readonly string[]) {
      session = await AgentSession.start({ ...createModelAccess({ OPENAI_API_KEY: "offline" }), stream }, model, undefined, {
        cwd: settings, discovery: true, subagents: "disabled", resourceDiscovery: "none", pluginProfile: settings,
        onTrace(event) { log.onTrace(event); hub.onTrace(event); },
        onAgent(agent, id) { log.onAgent(agent, id); hub.onAgent(agent, id); },
        resumeSave: { directory: log.directory, sessionId },
      });
      hub.bindSession(session);
      server = await startEngineServer(hub, log, { allowedOrigins });
      const { url, token } = JSON.parse(readFileSync(server.path, "utf8")) as EngineAccess;
      access = { url, token, sessionId, id: "principal" };
    },
    async close() {
      await session?.close(); await hub.waitForTurn(); log.finish("finished"); await server?.close("End of demo");
    },
  };
}
