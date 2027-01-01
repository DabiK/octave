// Une session ordinaire avec son vrai noyau Python. Le modèle est remplacé : il exécute la cellule donnée, puis se tait.
import assert from "node:assert/strict";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { interactiveCompaction } from "../../src/cli-options.ts";
import { createModelAccess } from "../../src/models.ts";
import { AgentSession } from "../../src/session.ts";
import type { SessionExtension } from "../../src/session-extension.ts";
import type { SessionLog } from "../../src/session-log.ts";

export const model = "openai/gpt-4.1-mini";

/** `long` : des réponses assez longues pour qu'une compaction demandée ait de quoi résumer. `extension` : la session d'un bot. */
export async function kernel(settings: string, log: SessionLog, long = false, extension?: SessionExtension) {
  let next: string[] = [], seq = 0;
  /** Ce que le modèle reçoit à chaque appel : la consigne, puis les messages. */
  const sent: { role: string; text: string }[][] = [];
  const stream: StreamFn = (m, context, options) => {
    const summary = !!options?.sessionId?.endsWith(":compaction");
    if (!summary) sent.push((context as unknown as { messages: { role: string; content: string | { type: string; text?: string }[] }[] }).messages
      .map(({ role, content }) => ({ role, text: typeof content === "string" ? content : content.map(part => part.text ?? "").join("") })));
    const reply = createAssistantMessageEventStream(), code = summary ? "" : next.shift() ?? "";
    const message: AssistantMessage = { role: "assistant", api: m.api, model: m.id, provider: m.provider,
      content: code ? [{ type: "toolCall", id: "py" + ++seq, name: "python_repl", arguments: { code } }] : [{ type: "text", text: long && !summary ? "Done " + "x".repeat(40_000) : "Done" }],
      stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
      usage: { input: long && !summary ? 20_000 : 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    reply.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
    reply.end();
    return reply;
  };
  // Simuler le lancement local dans ce processus de test isolé, pas un moteur invité du REPL.
  const network = process.env.HARNESS_NETWORK_MODE;
  let session: AgentSession;
  try {
    delete process.env.HARNESS_NETWORK_MODE;
    session = await AgentSession.start({ ...createModelAccess({ OPENAI_API_KEY: "offline" }), stream }, model, undefined, {
      ...(long ? { compaction: interactiveCompaction(true, log.directory, "on", {})! } : {}), discovery: true, subagents: "disabled", resourceDiscovery: "none", ...(extension ? { extension } : { pluginProfile: settings }),
      resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
    });
  } finally {
    if (network !== undefined) process.env.HARNESS_NETWORK_MODE = network;
  }
  /** Un tour de la personne dont chaque cellule contient ses propres vérifications. */
  async function turn(code: string | string[], source?: "btw") {
    const cells = [code].flat();
    next = [...cells];
    const before = session.runtime.captureHistory().sequence;
    await session.runTurn("Search", undefined, undefined, source);
    await session.waitForResumeSave();
    const calls = session.runtime.captureHistory().outputs.filter(([id]) => Number(id.slice(5)) > before);
    assert.equal(calls.length, cells.length);
    for (const [, result] of calls) assert.equal(result.status, "ok", `Plugin assertions failed on turn ${seq}: ${result.error?.ename}: ${result.error?.evalue}`);
  }
  return { session, turn, sent };
}
