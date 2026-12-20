import { createModelAccess, thinkingPolicy } from "../../src/models.ts";
import { benchmarkAccess, benchmarkAnswer } from "./model-access.ts";
import { AgentSession } from "../../src/session.ts";
import { LocalTrace, TracePersistenceError, TRACE_FAILURE_MESSAGE } from "../bench/local-trace.ts";
import { AgentRunError } from "../../src/agent-run.ts";
import { parseCodeProfile, profileSessionOptions, profilePolicy } from "./profile.ts";

import { parseSubagents } from "./mode.ts";

const emit = (event: object) => process.stdout.write(JSON.stringify(event) + "\n");
const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());
const base = createModelAccess({ OPENCODE_GO_API_KEY: "codebench-gateway-not-real" });
const profile = parseCodeProfile(process.env.CODEBENCH_PROFILE ?? "legacy");
const subagents = parseSubagents(process.env.CODEBENCH_SUBAGENTS ?? "enabled");
const access = benchmarkAccess(base, process.argv[2]!, profile);
let session: AgentSession | undefined;
let trace: LocalTrace | undefined;
let summaryCalls = 0, summaryUsages = 0, pendingSummary: string | undefined;
const subscriptions: (() => void)[] = [];
try {
  let prompt = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) prompt += chunk;
  // Same one-sentence objective for the branch and the blank worker. The worker cannot see this conversation,
  // so it also gets the task verbatim and the principal's findings: that handoff is the difference under test.
  const objective = "Implémente la tâche demandée dans ce dépôt, valide-la avec les tests concernés, puis remets le résultat avec task.finish.";
  const head = "Protocole d'essai imposé, prioritaire sur la consigne générale de délégation :\n1. Explore toi-même le dépôt : localise le code à modifier et les tests concernés, et garde tes lectures utiles dans des variables Python. Ne modifie aucun fichier à cette étape.\n";
  const tail = "Restitue ensuite la remise reçue avec task.finish, sans refaire ce travail ni ses vérifications.\n\nTâche :\n";
  const protocols: Record<string, string> = {
    fork: `${head}2. Exécute await task.checkpoint('explore').\n3. Dans une cellule suivante, exécute exactement : r = await task.wait(await task.fork(${JSON.stringify(objective)}, at='explore'))\n4. ${tail}`,
    spawn: `${head}2. Mets dans une variable contexte (texte) ce que tu as établi : fichiers, fonctions et tests concernés.\n3. Dans une cellule suivante, exécute exactement : tache = (await task.request()).split('Tâche :\\n', 1)[1] ; r = await task.run(${JSON.stringify(objective)} + '\\n\\nTâche :\\n' + tache + '\\n\\nContexte déjà établi :\\n' + contexte)\n4. ${tail}`,
  };
  const delegation = process.env.CODEBENCH_DELEGATION ?? "free";
  emit({ type: "delegation_protocol", delegation });
  prompt = (protocols[delegation] ?? "") + prompt;
  trace = new LocalTrace("/state/local-trace.jsonl", process.env.CODEBENCH_TRIAL_ID!, {});
  emit({ type: "benchmark_capabilities", subagents });
  emit({ type: "benchmark_profile", subagents, policy: profilePolicy(profile), modelMaxTokens: access.resolve(process.argv[2]!).maxTokens });
  session = await AgentSession.start(access, process.argv[2]!, controller.signal, {
    ...profileSessionOptions(profile), subagents,
    cwd: process.cwd(), resourceDiscovery: "none", discovery: false, onTrace: event => {
      trace!.observe(event);
      if (event.type === "model_input" && event.purpose === "agent") emit({ type: "call_start", id: event.callId, agentId: event.agentId });
      if (event.type === "model_input" && event.purpose === "compaction") {
        pendingSummary = `compaction:${++summaryCalls}`;
        emit({ type: "call_start", id: pendingSummary, agentId: "main", purpose: "compaction" });
      }
      if (event.type === "compaction_usage" && pendingSummary) {
        if (event.usage) summaryUsages++;
        emit({ type: "call", id: pendingSummary, agentId: "main", purpose: "compaction",
          model: process.argv[2], usage: event.usage ?? null, stopReason: event.stopReason,
          requestedOutputTokens: event.outputBudgetTokens, durationMs: event.durationMs, aborted: event.aborted });
        pendingSummary = undefined;
      }
      if (event.type === "message") {
        const message = event.message as import("@earendil-works/pi-ai").AssistantMessage;
        if (message.role === "assistant") emit({ type: "call", id: event.callId, agentId: event.agentId,
          model: `${message.provider}/${message.model}`, usage: ["aborted", "error"].includes(message.stopReason) && !message.usage.totalTokens ? null : message.usage,
          stopReason: message.stopReason });
      }
      if (event.type === "agent_settled") emit(event);
    },
    ...(process.env.CODEBENCH_COMPACTION === "on" ? { compaction: { directory: "/state/compaction", objective: prompt } } : {}),
    onAgent(agent, agentId) {
      emit({ type: "agent", agentId, sessionId: agent.sessionId, model: `${agent.state.model.provider}/${agent.state.model.id}`, ...thinkingPolicy(agent.state.model) });
      subscriptions.push(agent.subscribe(event => {
        if (event.type === "tool_execution_start") emit({ type: "tool", agentId, id: event.toolCallId, tool: event.toolName });
      }));
    },
  });
  const rawAnswer = await session.run(prompt, controller.signal);
  const answer = benchmarkAnswer(session.result, rawAnswer);
  emit({ type: "result", answer, taskResult: session.result ?? null });
} catch (error) {
  emit({ type: "error", message: error instanceof TracePersistenceError ? TRACE_FAILURE_MESSAGE
    : error instanceof AgentRunError ? error.message : "Code benchmark local worker failed" }); process.exitCode = 1;
} finally {
  for (const unsubscribe of subscriptions) unsubscribe();
  try { await session?.close(); } finally {
    try { trace?.finish(); }
    catch { emit({ type: "error", message: TRACE_FAILURE_MESSAGE }); process.exitCode = 1; }
    const records = session?.compaction?.archive.list() ?? [];
    const payload = (row: typeof records[number]): Record<string, unknown> => row.payload && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {};
    const requests = records.filter(r => r.kind === "runtime_event").map(r => payload(r).event)
      .filter((e): e is { event: string; data?: { type?: string } } => !!e && typeof e === "object" && "event" in e);
    emit({ type: "compaction_usage_summary", enabled: process.env.CODEBENCH_COMPACTION === "on",
      summaryCalls, summaryUsageMissing: summaryCalls - summaryUsages,
      prepared: records.filter(r => r.kind === "compaction_prepared").length,
      refused: records.filter(r => r.kind === "compaction_refused").length,
      readAttempts: requests.filter(e => e.event === "host_request" && e.data?.type === "compaction.read").length,
      sourceListAttempts: requests.filter(e => e.event === "host_request" && e.data?.type === "compaction.sources").length,
      providerInputContextsWithSummary: records.filter(r => r.kind === "model_input" && payload(r).purpose === "agent"
        && /\[(?:Current handoff summary|Synthèse courante de passation) /.test(JSON.stringify(payload(r).context))).length,
      finalStatus: session?.compaction?.status() ?? null,
    });
  }
}
