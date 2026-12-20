import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { AgentSession } from "../src/session.ts";
import { thinkingPolicy } from "../src/models.ts";
import type { ModelAccess } from "../src/models.ts";

const [workspace, authRoot, interval] = process.argv.slice(2);
if (!workspace || !authRoot || !["0", "5"].includes(interval ?? "")) throw new Error("Usage: node tools/team-cooperation-octave.ts <fixture> <checkout avec OAuth> <0|5>");
const fromAuthRoot = (path: string) => pathToFileURL(resolve(authRoot, path)).href;
const { createModelAuth } = await import(fromAuthRoot("src/model-auth.ts"));
const { createModelAccess } = await import(fromAuthRoot("src/models.ts"));
const auth = await createModelAuth();
const configured = await auth.credentials.list();
if (!configured.some((entry: { providerId: string; type: string }) => entry.providerId === "openai" && entry.type === "oauth")) {
  throw new Error("OAuth OpenAI déjà configuré requis pour le benchmark.");
}
const live = createModelAccess({}, auth);
await live.initialize(AbortSignal.timeout(10_000));
const selector = "openai/gpt-6.2-sol";
const model = live.resolve(selector);
const policy = thinkingPolicy(model);
if (policy.effectiveThinkingLevel !== "max") throw new Error("Effort effectif différent du protocole.");
const trace: Record<string, unknown>[] = [];
const usage: Record<string, Record<string, number>> = {};
const models = new Set<string>();
let calls = 0;
const refused = (): never => { throw new Error("Modèle de décision hors du protocole du benchmark."); };
const access: ModelAccess = {
  resolve: live.resolve,
  list: live.list,
  resolveClassifier: refused,
  listClassifiers: async () => [],
  classify: async () => refused(),
  stream(model, context, options) {
    if (model.id !== "gpt-6.2-sol" || options?.reasoning !== "max") throw new Error("Modèle ou effort différent du protocole.");
    if (++calls > 44) throw new Error("Plafond global du benchmark atteint.");
    return live.stream(model, context, { ...options, maxRetries: 0 });
  },
};
const signal = AbortSignal.timeout(240_000);
const prompt = readFileSync(resolve(workspace, "prompt.txt"), "utf8");
const started = performance.now();
let session: AgentSession | undefined;
let status = "completed";
try {
  session = await AgentSession.start(access, selector, signal, {
    cwd: workspace,
    resourceDiscovery: "none", discovery: false,
    maxDepth: 1,
    maxModelCalls: 20,
    teamReminderEvery: Number(interval),
    onTrace(event) {
      const { type, agentId, name } = event;
      const actor = String(agentId ?? "main");
      const elapsedMs = Math.round(performance.now() - started);
      if (type === "child_admitted") trace.push({ type, actor, elapsedMs, name });
      if (type === "agent_settled") trace.push({ type, actor, elapsedMs, status: event.status });
      if (type === "team_notice") trace.push({ type, actor, elapsedMs, kind: event.kind, pending: event.pending, oldestAt: event.oldestAt });
      if (type === "runtime_event") {
        const runtime = event.event as { event?: string; data?: { type?: string } } | undefined;
        if (runtime?.event === "host_request" && runtime.data?.type?.startsWith("team.")) {
          trace.push({ type: runtime.data.type, actor, elapsedMs });
        }
      }
      if (type === "message") {
        const message = event.message as { role?: string; model?: string; responseModel?: string; usage?: Record<string, number> } | undefined;
        if (message?.role !== "assistant" || !message.usage) return;
        if (message.model) models.add(message.responseModel ?? message.model);
        const counter = usage[actor] ??= { messages: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
        counter.messages = (counter.messages ?? 0) + 1;
        for (const key of ["input", "cacheRead", "cacheWrite", "output"]) counter[key] = (counter[key] ?? 0) + (message.usage[key] ?? 0);
      }
    },
  });
  await session.runTurn(prompt, signal);
} catch (error) {
  status = signal.aborted ? "timeout" : "failed";
  // Provider exceptions can contain request data; retain only the type and benchmark-level status.
  trace.push({ type: "error", name: error instanceof Error ? error.name : "unknown" });
} finally {
  await session?.close().catch(() => { status = "cleanup_failed"; });
}
const result = { status, selector, models: [...models], effort: policy.effectiveThinkingLevel, reminderEvery: Number(interval),
  durationMs: Math.round(performance.now() - started), calls, usage, trace };
writeFileSync(resolve(workspace, "octave-metrics.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ status, calls, durationMs: result.durationMs, agentsWithUsage: Object.keys(usage).length }));
if (status !== "completed") process.exitCode = 1;
