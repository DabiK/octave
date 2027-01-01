import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession } from "../src/session.ts";
import { inspectSession, SessionLog } from "../src/session-log.ts";
import { createModelAccess, DEFAULT_MODEL, thinkingPolicy } from "../src/models.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-go", OPENAI_API_KEY: "test-openai" });
function reply(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "stop" | "toolUse" = "stop") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}

test("le premier effort est medium quand Pi le permet, sinon le niveau compatible du modèle", () => {
  for (const [selector, effective] of [["openai/gpt-6.3-astra", "medium"], ["openai/gpt-6.2-sol", "medium"], [DEFAULT_MODEL, "high"],
    ["openai/gpt-4.1-mini", "off"], ["opencode-go/kimi-k3", "max"]] as const) {
    const policy = thinkingPolicy(catalog.resolve(selector));
    assert.equal(policy.requestedThinkingLevel, "medium");
    assert.equal(policy.effectiveThinkingLevel, effective);
    if (effective === "max") assert.deepEqual(policy.supportedThinkingLevels, ["max"]);
  }
});

test("MAX demandé utilise le catalogue Pi réel : max Go, high gpt-5.1, off sans reasoning", () => {
  for (const [selector, effective] of [[DEFAULT_MODEL, "max"], ["openai/gpt-5.1", "high"], ["openai/gpt-4.1-mini", "off"]]) {
    const policy = thinkingPolicy(catalog.resolve(selector!), "max");
    assert.equal(policy.requestedThinkingLevel, "max");
    assert.equal(policy.effectiveThinkingLevel, effective);
    assert.ok(policy.supportedThinkingLevels.includes(policy.effectiveThinkingLevel));
    assert.equal(policy.thinkingLimitation === null, effective === "max");
    if (effective !== "max") assert.match(policy.thinkingLimitation!, /max.*unavailable/);
  }
});

test("modèle/effort au repos : même contexte/Python, réglage transmis au transport et hérité par les workers", async () => {
  const calls: { model: string; effort: unknown }[] = [];
  const traces: Record<string, unknown>[] = [];
  let session: AgentSession;
  session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    calls.push({ model: model.id, effort: options?.reasoning });
    if (model.id === "gpt-5.1") assert.throws(() => session.configure({ effort: "max" }), /Wait for the current work to finish/);
    const last = context.messages.at(-1);
    if (last?.role === "user" && JSON.stringify(last.content).includes("workers")) return reply(model, [{ type: "toolCall", id: "spawn-effort", name: "python_repl", arguments: { code: "a = await task.spawn('inherited', name='inherited')\nb = await task.spawn('explicit max', name='explicit', thinking='max')\nrows = await task.wait([a,b],timeout=10)\nassert all(row.status == 'unstructured' for row in rows), rows" } }], "toolUse");
    if (last?.role === "toolResult") assert.equal(last.isError, false);
    return reply(model, [{ type: "text", text: "ok" }]);
  } }, DEFAULT_MODEL, undefined, { onTrace: event => traces.push(event) });
  try {
    const pid = session.runtime.process.pid, id = session.agent.sessionId;
    await session.runtime.execute("marker = 42");
    await session.runTurn("premier");
    session.configure({ model: "openai/gpt-5.1", effort: "low" });
    assert.equal(session.thinking.requestedThinkingLevel, "low");
    await session.runTurn("second");
    assert.equal(session.agent.state.messages.filter(m => m.role === "user").length, 2);
    assert.equal(session.runtime.process.pid, pid); assert.equal(session.agent.sessionId, id);
    assert.equal((await session.runtime.execute("print(marker)")).stdout.trim(), "42");
    assert.throws(() => session.configure({ model: "openai/does-not-exist", effort: "max" }), /Unknown model/);
    assert.throws(() => session.configure({ effort: "wat" }), /Invalid effort level/);
    assert.equal(session.agent.state.model.id, "gpt-5.1"); assert.equal(session.thinking.requestedThinkingLevel, "low");
    session.configure({ model: "openai/gpt-4.1-mini" });
    assert.equal(session.thinking.effectiveThinkingLevel, "off");
    session.configure({ model: "openai/gpt-5.1" });
    assert.equal(session.thinking.effectiveThinkingLevel, "low", "requested effort survives clamping on a non-reasoning model");
    await session.runTurn("workers");
    assert.deepEqual(calls.slice(0, 2), [{ model: "deepseek-v4.1-flash", effort: "high" }, { model: "gpt-5.1", effort: "low" }]);
    assert.equal(calls.filter(call => call.effort === "high").length, 2);
    assert.equal(calls.filter(call => call.effort === "low").length, 4);
    assert.ok(traces.some(e => e.type === "agent_created" && e.agentId !== "main" && e.requestedThinkingLevel === "low"));
    assert.ok(traces.some(e => e.type === "agent_configured" && e.model === "openai/gpt-5.1" && e.requestedThinkingLevel === "low"));
  } finally { await session.close(); }
});

test("principal et enfants : effort hérité ou choisi au lancement, adapté au modèle et visible partout", { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "harness-effort-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = new SessionLog({ root, mode: "one-shot", model: DEFAULT_MODEL });
  const observed: Record<string, unknown>[] = [];
  const levels = new Map<string, unknown>();
  const calls: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    calls.push(`${model.id} ${options?.reasoning ?? "off"}`);
    if (context.messages.some(m => m.role === "toolResult")) {
      assert.ok(context.messages.filter(m => m.role === "toolResult").every(m => !m.isError), JSON.stringify(context));
    }
    return reply(model, [{ type: "text", text: "ok" }]);
  } }, DEFAULT_MODEL, undefined, { onTrace: event => { observed.push(event); log.onTrace(event); }, onAgent: (agent, id) => levels.set(id, agent.state.thinkingLevel) });
  try {
    assert.equal(session.agent.state.thinkingLevel, "high");
    const result = await session.runtime.execute(`
for level in ['wat','',42]:
    try:
        await task.spawn('task',name='rejected',thinking=level)
    except RuntimeError as error:
        assert 'Invalid thinking level. Choose one of off, minimal, low, medium, high, xhigh, max.' in str(error)
    else:
        raise AssertionError('invalid level accepted')
a = await task.spawn('default',name='default')
b = await task.spawn('explicit',name='explicit',thinking='max')
c = await task.spawn('limited',name='limited',model='openai/gpt-5.1')
d = await task.spawn('no-reasoning',name='plain',model='openai/gpt-4.1-mini',thinking='max')
rows = await task.wait([a,b,c,d],timeout=10)
assert all(row.status == 'unstructured' for row in rows), rows
e = await task.spawn('low',name='low',thinking='low')
f = await task.spawn('unsupported',name='unsupported',thinking='medium')
g = await task.spawn('medium',name='medium',model='openai/gpt-5.1',thinking='medium')
rows = await task.wait([e,f,g],timeout=10)
assert all(row.status == 'unstructured' for row in rows), rows
`);
    assert.equal(result.status, "ok", JSON.stringify(result));
    assert.equal(await session.run("parent"), "ok");
    // Niveaux demandé puis effectif : medium n'existe pas pour DeepSeek, Pi prend high, comme pour le principal.
    const expected = { main: ["medium", "high"], default: ["medium", "high"], explicit: ["max", "max"], limited: ["medium", "medium"], plain: ["max", "off"],
      low: ["low", "low"], unsupported: ["medium", "high"], medium: ["medium", "medium"] };
    const names = new Map<unknown, unknown>([["main", "main"], ...observed.filter(e => e.type === "child_admitted").map(e => [e.agentId, e.name] as const)]);
    assert.deepEqual(Object.fromEntries([...levels].map(([id, level]) => [names.get(id), level])),
      Object.fromEntries(Object.entries(expected).map(([name, [, effective]]) => [name, effective])));
    assert.deepEqual(calls.sort(), ["deepseek-v4.1-flash high", "deepseek-v4.1-flash high", "deepseek-v4.1-flash high", "deepseek-v4.1-flash low",
      "deepseek-v4.1-flash max", "gpt-4.1-mini off", "gpt-5.1 medium", "gpt-5.1 medium"]);
    for (const type of ["agent_created", "model_input"]) {
      const events = observed.filter(e => e.type === type);
      assert.equal(events.length, 8);
      assert.deepEqual(Object.fromEntries(events.map(e => [names.get(e.agentId), [e.requestedThinkingLevel, e.effectiveThinkingLevel]])), expected);
    }
    log.finish("finished");
    const { main: _main, ...workers } = (await inspectSession(root, log.identity.sessionId)).workers;
    const { main: _policy, ...children } = expected;
    assert.deepEqual(Object.fromEntries(Object.values(workers).map(w => [w.name, [w.requestedThinkingLevel, w.effectiveThinkingLevel]])), children, "journal");
  } finally { await session.close(); }
});

test("sérialiseur fournisseur natif : principal et chaque enfant Go en max, sans réseau, compaction off/on", { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "harness-max-"));
  const bodies: Record<string, any>[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(await new Request(input, init).text());
    bodies.push(body);
    const parent = body.messages.some((m: any) => m.role === "user" && JSON.stringify(m.content).includes("parent-transport"));
    const spawn = parent && !body.messages.some((m: any) => m.role === "tool");
    const code = "a = await task.spawn('child-default',name='default')\nb = await task.spawn('child-explicit',name='explicit',thinking='max')\nrows = await task.wait([a,b],timeout=10)\nassert all(row.answer_text == 'ok' for row in rows), rows";
    const delta = spawn ? { role: "assistant", tool_calls: [{ index: 0, id: "spawn", type: "function", function: { name: "python_repl", arguments: JSON.stringify({ code }) } }] }
      : { role: "assistant", content: "ok" };
    const chunk = { id: "test", object: "chat.completion.chunk", created: 0, model: body.model,
      choices: [{ index: 0, delta, finish_reason: spawn ? "tool_calls" : "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  try {
    for (const compaction of [false, true]) {
      const observed: Record<string, unknown>[] = [];
      const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
      const session = await AgentSession.start({ ...access, stream: (model, context, options) => {
        assert.equal(options?.reasoning, "max");
        return access.stream(model, context, options);
      } }, DEFAULT_MODEL, undefined, { cwd: root, effort: "max", onTrace: event => observed.push(event),
        ...(compaction ? { compaction: { directory: join(root, "compaction"), objective: "test max" } } : {}) });
      try {
        assert.equal(await session.run("parent-transport"), "ok");
        assert.equal(new Set(observed.filter(e => e.type === "model_input").map(e => e.agentId)).size, 3);
        const payloads = observed.filter(e => e.type === "model_payload");
        assert.equal(payloads.length, 4);
        for (const event of payloads) {
          const payload = event.payload as Record<string, unknown>;
          assert.equal(payload.reasoning_effort, "max");
          assert.equal(event.providerThinkingType, "enabled");
          assert.equal(payload.max_tokens, catalog.resolve(DEFAULT_MODEL).maxTokens);
        }
      } finally { await session.close(); }
    }
    assert.equal(bodies.length, 8);
    for (const body of bodies) {
      assert.equal(body.model, "deepseek-v4.1-flash");
      assert.deepEqual(body.thinking, { type: "enabled" });
      assert.equal(body.reasoning_effort, "max");
      assert.equal(body.max_tokens, catalog.resolve(DEFAULT_MODEL).maxTokens);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
