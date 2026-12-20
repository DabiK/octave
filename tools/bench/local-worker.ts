import { AgentRunError } from "../../src/agent-run.ts";
import { createModelAccess, thinkingPolicy } from "../../src/models.ts";
import { AgentSession } from "../../src/session.ts";
import { LocalTrace, TracePersistenceError, TRACE_FAILURE_MESSAGE } from "./local-trace.ts";

const emit = (event: object) => process.stdout.write(JSON.stringify(event) + "\n");
const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());
const subscriptions: (() => void)[] = [];
let session: AgentSession | undefined;
let trace: LocalTrace | undefined;
try {
  if (process.argv[3]) {
    if (!process.argv[4]) throw new Error("Missing trace request ID");
    trace = new LocalTrace(process.argv[3], process.argv[4], {
      ...process.env, ...JSON.parse(process.env.HARNESS_TRACE_REDACTION ?? "{}"),
    });
  }
  let prompt = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) prompt += chunk;
  const access = createModelAccess(process.env);
  session = await AgentSession.start({ ...access, stream: (model, context, options) => access.stream(model, context, {
    ...options, maxTokens: Math.min(options?.maxTokens ?? 4096, 4096),
  }) }, process.argv[2]!, controller.signal, {
    // Frozen experimental profile; ordinary CLI sessions have no call cap.
    maxModelCalls: 32,
    cwd: process.cwd(), resourceDiscovery: "none", discovery: false,
    onTrace: trace?.observe,
    onAgent(agent, agentId) {
      emit({ type: "agent", agentId, sessionId: agent.sessionId, model: `${agent.state.model.provider}/${agent.state.model.id}`,
        ...thinkingPolicy(agent.state.model) });
      let sequence = 0;
      subscriptions.push(agent.subscribe(event => {
        if (event.type === "message_end" && event.message.role === "assistant") emit({
          type: "call", id: `${agentId}:${++sequence}`, agentId,
          model: `${event.message.provider}/${event.message.model}`, usage: event.message.usage, stopReason: event.message.stopReason,
          ...thinkingPolicy(agent.state.model),
        });
        if (event.type === "tool_execution_start") emit({ type: "tool", agentId, id: event.toolCallId, tool: event.toolName });
      }));
    },
  });
  const answer = await session.run(prompt, controller.signal);
  trace?.finish();
  emit({ type: "result", answer });
} catch (error) {
  emit({ type: "error", message: error instanceof TracePersistenceError ? TRACE_FAILURE_MESSAGE
    : error instanceof AgentRunError ? error.message : "Local worker failed" });
  process.exitCode = 1;
} finally {
  for (const unsubscribe of subscriptions) unsubscribe();
  try { await session?.close(); }
  finally {
    try { trace?.finish(); }
    catch { emit({ type: "error", message: TRACE_FAILURE_MESSAGE }); process.exitCode = 1; }
  }
}
