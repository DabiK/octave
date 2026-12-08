import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession } from "../src/session.ts";
import { createModelAccess, DEFAULT_MODEL, thinkingPolicy } from "../src/models.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-go", OPENAI_API_KEY: "test-openai" });
function reply(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "stop" | "toolUse" = "stop") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}

test("MAX demandé utilise le catalogue Pi réel : max Go, high o3, off sans reasoning", () => {
  for (const [selector, effective] of [[DEFAULT_MODEL, "max"], ["openai/o3", "high"], ["openai/gpt-4.1-mini", "off"]]) {
    const policy = thinkingPolicy(catalog.resolve(selector!));
    assert.equal(policy.requestedThinkingLevel, "max");
    assert.equal(policy.effectiveThinkingLevel, effective);
    assert.ok(policy.supportedThinkingLevels.includes(policy.effectiveThinkingLevel));
    assert.equal(policy.thinkingLimitation === null, effective === "max");
    if (effective !== "max") assert.match(policy.thinkingLimitation!, /max.*indisponible/);
  }
});

test("principal et enfants : défaut/explicite max, autre niveau refusé, limite modèle visible partout", { timeout: 15000 }, async () => {
  const observed: Record<string, unknown>[] = [];
  const levels = new Map<string, unknown>();
  const calls: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    const policy = thinkingPolicy(model);
    assert.equal(options?.reasoning, policy.effectiveThinkingLevel === "off" ? undefined : policy.effectiveThinkingLevel);
    calls.push(model.id);
    if (model.id === "o3") assert.equal(options?.reasoning, "high");
    if (context.messages.some(m => m.role === "toolResult")) {
      assert.ok(context.messages.filter(m => m.role === "toolResult").every(m => !m.isError), JSON.stringify(context));
    }
    return reply(model, [{ type: "text", text: "ok" }]);
  } }, DEFAULT_MODEL, undefined, { onTrace: event => observed.push(event), onAgent: (agent, id) => levels.set(id, agent.state.thinkingLevel) });
  try {
    assert.equal(session.agent.state.thinkingLevel, "max");
    const result = await session.runtime.execute(`
for level in ['off','minimal','low','medium','high','xhigh',42]:
    try:
        await rlm.spawn('task',name='rejected',thinking=level)
    except RuntimeError as error:
        assert "thinking='max'" in str(error)
    else:
        raise AssertionError('other level accepted')
a = await rlm.spawn('default',name='default')
b = await rlm.spawn('explicit',name='explicit',thinking='max')
c = await rlm.spawn('limited',name='limited',model='openai/o3')
d = await rlm.spawn('no-reasoning',name='plain',model='openai/gpt-4.1-mini',thinking='max')
rows = await rlm.collect([a,b,c,d],timeout_ms=10000)
assert all(row.status == 'done' for row in rows), rows
`);
    assert.equal(result.status, "ok", JSON.stringify(result));
    assert.equal(await session.run("parent"), "ok");
    assert.deepEqual([...levels.values()].sort(), ["high", "max", "max", "max", "off"]);
    assert.equal(calls.length, 5);
    for (const type of ["agent_created", "model_input"]) {
      const events = observed.filter(e => e.type === type);
      assert.equal(events.length, 5);
      assert.ok(events.every(e => e.requestedThinkingLevel === "max"));
      assert.deepEqual(events.map(e => e.effectiveThinkingLevel).sort(), ["high", "max", "max", "max", "off"]);
    }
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
    const code = "a = await rlm.spawn('child-default',name='default')\nb = await rlm.spawn('child-explicit',name='explicit',thinking='max')\nrows = await rlm.collect([a,b],timeout_ms=10000)\nassert all(row.answer_text == 'ok' for row in rows), rows";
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
      } }, DEFAULT_MODEL, undefined, { cwd: root, onTrace: event => observed.push(event),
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
