import type { Adapter, Parsed, Tokens } from "./types.ts";
import { emptyMetrics } from "./types.ts";

type Row = Record<string, any>;
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const sum = (values: (number | null)[]): number | null => values.length && values.every(value => value !== null)
  ? values.reduce<number>((total, value) => total + value!, 0) : null;

function tokens(usage: Row, adapter: Adapter): Tokens {
  const input = number(usage.input_tokens ?? usage.input);
  const output = number(usage.output_tokens ?? usage.output);
  const cacheRead = number(usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? usage.cacheRead ?? usage.cache?.read);
  const cacheWrite = number(usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens ?? usage.cacheWrite ?? usage.cache?.write);
  const reasoning = number(usage.reasoning_output_tokens ?? usage.reasoning ?? usage.reasoning_tokens);
  const inclusive = adapter === "codex";
  return { input, output, cacheRead, cacheWrite, reasoning,
    inputIncludingCache: inclusive ? input : sum([input, cacheRead, cacheWrite]),
    outputIncludingReasoning: adapter === "opencode" ? sum([output, reasoning]) : output,
    inputSemantics: inclusive ? "includes-cache" : "excludes-cache",
    reasoningSemantics: adapter === "opencode" ? "separate-from-output" : "subset-of-output" };
}

/** Terminal records only: deltas and repeated cumulative snapshots are not added. */
export function parseEvents(adapter: Adapter, stdout: string): Parsed {
  const result: Parsed = { metrics: emptyMetrics(), answer: "", completed: false, error: null, invalidLines: 0 };
  const m = result.metrics;
  const usageRows = new Map<string, Tokens>();
  const costs = new Map<string, number | null>();
  const tools = new Set<string>();
  const calls = new Set<string>();
  const agents = new Set<string>();
  const texts = new Map<string, { messageId?: string; text: string }>();
  const openCodeMessages = new Set<string>();
  const stepStarts = new Set<string>();
  const stepFinishes = new Set<string>();
  let finalStepStopped = false;
  let finalUsage: Row | undefined;
  let seen = false;
  for (const [index, line] of stdout.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let e: Row;
    try { e = JSON.parse(line); if (!e || typeof e !== "object") throw new Error(); }
    catch { result.invalidLines++; continue; }
    seen = true;
    if (adapter === "codex") {
      if (e.type === "thread.started" && e.thread_id) { agents.add(e.thread_id); m.sessionIds.push(e.thread_id); }
      if (e.type === "turn.completed") {
        // A turn may contain multiple model requests; do not label turns as calls.
        // Codex usage is cumulative for the chat; replace the previous snapshot.
        if (e.usage) usageRows.set("chat-total", tokens(e.usage, adapter));
        result.completed = true;
      }
      if (e.type === "turn.failed" || e.type === "error") result.error = String(e.error?.message ?? e.message ?? "Codex error");
      if (e.type === "item.completed" && e.item) {
        const item = e.item;
        if (item.type === "agent_message") result.answer = item.text ?? "";
        if (["command_execution", "mcp_tool_call", "web_search", "file_change", "collab_tool_call"].includes(item.type)) tools.add(item.id ?? `item:${index}`);
      }
    } else if (adapter === "opencode") {
      const p = e.part ?? {};
      // Message order comes from first observation, not late cumulative text snapshots.
      if (["step_start", "step_finish", "text"].includes(e.type) && typeof p.messageID === "string") openCodeMessages.add(p.messageID);
      if (e.sessionID) { agents.add(e.sessionID); m.sessionIds.push(e.sessionID); }
      if (e.type === "step_start") stepStarts.add(p.messageID ?? p.id ?? `start:${index}`);
      if (e.type === "step_finish") {
        const id = p.id ?? `step:${index}`;
        calls.add(id);
        stepFinishes.add(p.messageID ?? p.id ?? `finish:${index}`);
        if (p.tokens) usageRows.set(id, tokens(p.tokens, adapter));
        costs.set(id, number(p.cost));
        if (p.reason === "stop") { result.completed = true; finalStepStopped = true; }
        if (["length", "error", "content-filter"].includes(p.reason)) result.error = `OpenCode step finish: ${p.reason}`;
      }
      if (e.type === "tool_use" && ["completed", "error"].includes(p.state?.status)) tools.add(p.callID ?? p.id ?? `tool:${index}`);
      if (e.type === "text" && typeof p.text === "string") {
        texts.set(p.id ?? `text:${index}`, { messageId: typeof p.messageID === "string" ? p.messageID : [...openCodeMessages].at(-1), text: p.text });
        // v2.1.2 can exit 0 immediately after final text, before emitting final step_finish.
        // Process exit and lack of an error must still be checked by the runner.
        if (p.time?.end) result.completed = true;
      }
      if (e.type === "error") result.error = String(e.error?.data?.message ?? e.error?.message ?? e.error?.name ?? "OpenCode error");
      if (p.modelID) m.effectiveModels.push(`${p.providerID ?? "unknown"}/${p.modelID}`);
    } else if (adapter === "claude") {
      if (e.session_id) m.sessionIds.push(e.session_id);
      if (e.type === "assistant" && e.message && !e.parent_tool_use_id) {
        const msg = e.message;
        if (msg.id) calls.add(msg.id);
        if (msg.model) m.effectiveModels.push(msg.model);
        for (const block of msg.content ?? []) if (block.type === "tool_use") tools.add(block.id ?? `tool:${index}`);
      }
      if (e.type === "result") {
        finalUsage = e.usage;
        result.answer = typeof e.result === "string" ? e.result : "";
        result.completed = e.subtype === "success" && e.is_error !== true;
        if (!result.completed) result.error = (e.errors ?? [e.subtype ?? "Claude error"]).join("; ");
        m.cost = { usd: number(e.total_cost_usd), kind: "cli-reported", billed: false };
        for (const model of Object.keys(e.modelUsage ?? {})) m.effectiveModels.push(model);
      }
      if (e.type === "system" && e.subtype === "init" && e.model) m.effectiveModels.push(e.model);
    } else {
      if (e.type === "agent") { agents.add(e.agentId); if (e.sessionId) m.sessionIds.push(e.sessionId); }
      if (e.type === "call_start") calls.add(e.id);
      if (e.type === "call") {
        calls.add(e.id);
        if (e.usage) usageRows.set(e.id, tokens(e.usage, adapter));
        costs.set(e.id, number(e.usage?.cost?.total));
        if (e.model) m.effectiveModels.push(e.model);
      }
      if (e.type === "tool") tools.add(`${e.agentId}:${e.id}`);
      if (e.type === "result") { result.answer = e.answer ?? ""; result.completed = true; }
      if (e.type === "error") result.error = String(e.message ?? "Local error");
    }
  }
  if (adapter === "claude" && finalUsage) usageRows.set("result", tokens(finalUsage, adapter));
  if (usageRows.size) {
    const rows = [...usageRows.values()];
    for (const key of ["input", "output", "cacheRead", "cacheWrite", "reasoning", "inputIncludingCache", "outputIncludingReasoning"] as const) m.tokens[key] = sum(rows.map(row => row[key]));
    m.tokens.inputSemantics = rows[0]!.inputSemantics;
    m.tokens.reasoningSemantics = rows[0]!.reasoningSemantics;
  }
  if (adapter === "opencode") {
    const finalMessage = [...openCodeMessages].at(-1);
    result.answer = [...texts.values()].filter(part => part.messageId === finalMessage).map(part => part.text).join("\n");
  }
  if (usageRows.size) m.usageComplete = adapter === "local" ? calls.size === usageRows.size
    && [...usageRows.values()].every(row => row.inputIncludingCache !== null && row.outputIncludingReasoning !== null)
    : adapter !== "opencode" || (finalStepStopped && [...stepStarts].every(id => stepFinishes.has(id)));
  if (adapter === "local" && calls.size && !usageRows.size) m.usageComplete = false;
  if ((adapter === "opencode" || adapter === "local") && m.usageComplete === false) {
    m.partialTokens = m.tokens;
    m.tokens = emptyMetrics().tokens;
  }
  m.effectiveModels = [...new Set(m.effectiveModels)];
  m.sessionIds = [...new Set(m.sessionIds)];
  m.coverage = adapter === "local" ? "all-session-agents" : adapter === "codex" ? "main-session; child usage unknown"
    : adapter === "claude" ? "main loop result.usage; child usage excluded" : m.usageComplete === false ? "partial emitted steps; final usage missing; child usage unverified" : "emitted session steps; child usage unverified";
  m.usageSource = adapter === "local" ? "Pi message_end.usage" : adapter === "codex" ? "turn.completed.usage"
    : adapter === "claude" ? "result.usage (not assistant snapshots or modelUsage duplicates)" : "step_finish.part.tokens (deduplicated part.id)";
  if (seen) m.toolCalls = tools.size;
  if (seen && adapter !== "codex") m.modelCalls = (adapter === "opencode" ? Math.max(stepStarts.size, calls.size) : calls.size) || null;
  if (agents.size) m.agents = agents.size;
  if ((adapter === "local" || adapter === "opencode") && costs.size) m.cost = {
    usd: m.usageComplete === false ? null : sum([...costs.values()]), kind: adapter === "local" ? "catalog-estimate" : "cli-reported", billed: false,
  };
  return result;
}

/** Use one persisted session aggregate, never add it to already counted stream steps. */
export function applyOpenCodeExport(parsed: Parsed, text: string, sessionId: string): boolean {
  let exported: Row;
  try { exported = JSON.parse(text); } catch { return false; }
  const info = exported?.info;
  const idle = info?.time?.idle;
  if (info?.id !== sessionId || !["succeeded", "failed", "interrupted"].includes(info?.outcome)
    || !(typeof idle === "number" && Number.isFinite(idle) && idle > 0) || !Array.isArray(exported.messages)) return false;
  if (info.outcome !== "succeeded") {
    parsed.completed = false;
    parsed.error = `Persisted OpenCode outcome: ${info.outcome}`;
    return false;
  }
  const total = tokens(info.tokens ?? {}, "opencode");
  if ([total.input, total.output, total.cacheRead, total.cacheWrite, total.reasoning].some(value => value === null)) return false;
  const assistants = exported.messages.filter((message: Row) => message.type === "assistant");
  if (!assistants.length || assistants.some((message: Row) => !message.time?.completed || message.error)) return false;
  parsed.metrics.tokens = total;
  parsed.metrics.usageComplete = true;
  parsed.metrics.usageSource = "session export info.tokens (replaces stream steps; persisted outcome+idle verified)";
  parsed.metrics.coverage = "exported main-session aggregate; child usage excluded/unverified";
  parsed.metrics.modelCalls = new Set(assistants.map((message: Row) => message.id)).size;
  for (const message of assistants) if (message.model?.providerID && message.model?.id)
    parsed.metrics.effectiveModels.push(`${message.model.providerID}/${message.model.id}`);
  parsed.metrics.effectiveModels = [...new Set(parsed.metrics.effectiveModels)];
  parsed.metrics.cost = { usd: number(info.cost), kind: "cli-reported", billed: false };
  parsed.completed = true;
  return true;
}
