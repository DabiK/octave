import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession, FORK_NOTICE } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import { FORK_API } from "../src/agent-instructions.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop" = "toolUse") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}
/** The loop reports a throwing stream as a generic provider failure: keep the real assertion visible. */
const guarded = (stream: StreamFn): StreamFn => (...args) => { try { return stream(...args); } catch (error) { console.error(error); throw error; } };
const cell = (id: string, code: string): AssistantMessage["content"][number] => ({ type: "toolCall", id, name: "python_repl", arguments: { code } });
const lastUser = (messages: Message[]) => { const user = messages.findLast(m => m.role === "user");
  return typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join(""); };
const finish = (expression: string) => `await task.finish(dict(status='done', artifact={'value': ${expression}}, checks=[], remaining=[]))`;
const text = (message: Message | undefined) => JSON.stringify(message?.content);

test("fork : même préfixe que le parent, copie isolée des variables, trois remises dépilées", { timeout: 30000 }, async () => {
  const traces: Record<string, unknown>[] = [], sessions = new Map<string, Set<string | undefined>>();
  let parentCalls = 0, parentBeforeFork: Message[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    const request = lastUser(context.messages);
    (sessions.get(request) ?? sessions.set(request, new Set()).get(request)!).add(options?.sessionId);
    if (request === "demande") {
      parentCalls++;
      if (parentCalls === 1) return response(model, [cell("explore", "data = {'k': [1, 2, 3]}\nsecret = 41\ndef double(n):\n    return n * 2\nprint('exploration faite')")]);
      if (parentCalls === 2) {
        parentBeforeFork = structuredClone(context.messages);
        return response(model, [cell("forks", `handles = [await task.fork('tâche ' + letter, name=letter) for letter in 'abc']
assert all(h.kind == 'fork' and h.skipped == [] for h in handles)
rows = await task.wait(handles)
values = [row.artifact['value'] for row in rows]
assert secret == 41 and data == {'k': [1, 2, 3]}, 'les branches ne modifient pas le parent'
import glob, tempfile
assert glob.glob(tempfile.gettempdir() + '/harness-fork-*') == [], 'copies des branches supprimées après usage'
print(values)`)]);
      }
      assert.match(text(context.messages.at(-1)), /\[138, 139, 140\]/);
      return response(model, [cell("end", finish("values"))]);
    }
    // First and only model call of a branch.
    const letter = request.at(-1)!;
    assert.match(request, /^tâche [abc]$/);
    const n = parentBeforeFork.length;
    assert.deepEqual(context.messages.slice(0, n), parentBeforeFork, "préfixe identique au parent");
    assert.equal(context.messages.length, n + 3);
    assert.equal(context.messages[n]?.role, "assistant");
    assert.match(text(context.messages[n]), /task\.fork/);
    const result = context.messages[n + 1];
    assert.ok(result?.role === "toolResult" && result.toolCallId === "forks" && !result.isError);
    assert.equal(text(result), JSON.stringify([{ type: "text", text: FORK_NOTICE }]));
    return response(model, [cell(`work-${letter}`, `assert secret == 41 and data == {'k': [1, 2, 3]} and double(2) == 4
assert 'handles' not in globals(), 'état de la cellule en cours non copié à moitié'
page = await repl.read('cell-2', channel='stdout', offset=0, limit=100)
assert 'exploration faite' in str(page)
secret += ord(${JSON.stringify(letter)})
data['k'].clear()
try:
    await task.fork('interdit')
    raise AssertionError('une branche ne délègue pas')
except Exception as error:
    assert 'leaf' in str(error), error
${finish("secret")}`)]);
  } }, selector, undefined, { onTrace: event => traces.push(event) });
  try {
    assert.ok(session.agent.state.systemPrompt.includes(FORK_API));
    assert.deepEqual(JSON.parse(await session.runTurn("demande")).artifact.value, [138, 139, 140]);
    const admitted = traces.filter(e => e.type === "child_admitted");
    assert.deepEqual(admitted.map(e => [e.kind, e.base, e.name, e.access]), [["fork", "tip", "a", {}], ["fork", "tip", "b", {}], ["fork", "tip", "c", {}]]);
    // Default: branches reuse the parent's provider session.
    assert.deepEqual([...sessions.get("tâche a")!], [session.agent.sessionId]);
    // The branch continues the parent's cell numbering: bootstrap, explore, forks, then its own cell.
    const branchCells = traces.filter(e => e.type === "cell_start" && e.agentId === "child:1").map(e => e.cellId);
    assert.equal(branchCells.at(-1), "cell-4");
    assert.equal((await session.runtime.execute("assert secret == 41")).status, "ok");
  } finally { await session.close(); }
});

test("checkpoint : la branche repart du point figé, sans la suite du parent, et signale le non copiable", { timeout: 30000 }, async () => {
  let parentCalls = 0;
  const seen: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context, options) => {
    const request = lastUser(context.messages);
    if (request === "demande") {
      parentCalls++;
      if (parentCalls === 1) return response(model, [cell("base", "lock = (i for i in range(3))\nx = 1\ncp = await task.checkpoint('base')\nassert cp.name == 'base' and cp.skipped == ['lock'], cp")]);
      const previous = context.messages.at(-1);
      if (previous?.role === "toolResult") assert.equal(previous.isError, false, text(previous));
      if (parentCalls === 2) return response(model, [cell("later", "x = 2\nprint('SUITE-DU-PARENT')")]);
      if (parentCalls === 3) return response(model, [cell("branch", `try:
    await task.fork('rien', at='inconnu')
    raise AssertionError('checkpoint inconnu accepté')
except Exception as error:
    assert 'Checkpoint inconnu' in str(error), error
h = await task.fork('depuis base', at=cp)
row = await task.wait(h)
again = await task.wait(await task.fork('depuis base', at='base', name='second'))
assert x == 2
${finish("[row.artifact['value'], again.artifact['value'], h.skipped]")}`)]);
      throw new Error("appel parent inattendu");
    }
    assert.equal(request, "depuis base");
    assert.notEqual(options?.sessionId, session.agent.sessionId, "forkSession fresh");
    // Only the appended user message carries a per-branch clock value.
    seen.push(JSON.stringify(context.messages, (key, value) => key === "timestamp" ? undefined : value));
    assert.doesNotMatch(seen.at(-1)!, /SUITE-DU-PARENT/);
    const result = context.messages.at(-2);
    assert.ok(result?.role === "toolResult" && result.toolCallId === "base");
    assert.match(text(result), /Variables non copiées : lock\./);
    return response(model, [cell("work", `assert x == 1 and 'lock' not in globals()\n${finish("x")}`)]);
  }) }, selector, undefined, { forkSession: "fresh" });
  try {
    assert.deepEqual(JSON.parse(await session.runTurn("demande")).artifact.value, [1, 1, ["lock"]]);
    assert.equal(seen.length, 2);
    assert.equal(seen[0], seen[1], "deux branches du même checkpoint partagent exactement le même préfixe");
  } finally { await session.close(); }
});

test("fork depuis la deuxième cellule du lot : la sortie et la remise de la première sont conservées", { timeout: 30000 }, async () => {
  let parentCalls = 0, branches = 0;
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context) => {
    const request = lastUser(context.messages);
    if (request === "remise à copier") return response(model, [cell("worker", finish("'seed-' * 1000"))]);
    if (request === "demande") {
      if (++parentCalls === 1) return response(model, [cell("first", `found = 'MARQUEUR-1'
print(found)
seed = await task.run('remise à copier', name='seed')
assert 'seed-' in repr(seed) and len(repr(seed)) < 240
assert seed.artifact['value'] == 'seed-' * 1000`),
        cell("second", `row = await task.wait(await task.fork('branche'))\n${finish("row.artifact['value']")}`)]);
      throw new Error("appel parent inattendu");
    }
    branches++;
    const results = context.messages.filter(message => message.role === "toolResult");
    assert.deepEqual(results.map(message => message.toolCallId), ["first", "second"]);
    assert.match(text(results[0]), /MARQUEUR-1/);
    assert.ok(text(results[1]).includes("Branche : "));
    return response(model, [cell("work", `from harness_task import Remise
assert isinstance(seed, Remise) and seed.status == 'done' and seed.name == 'seed'
assert seed.artifact['value'] == 'seed-' * 1000
assert seed.duration_ms >= 0 and not hasattr(seed, 'unknown_attribute')
${finish("found")}`)]);
  }) }, selector);
  try {
    assert.equal(JSON.parse(await session.runTurn("demande")).artifact.value, "MARQUEUR-1");
    assert.equal(branches, 1);
  } finally { await session.close(); }
});
