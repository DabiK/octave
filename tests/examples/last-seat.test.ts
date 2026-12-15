import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../../src/models.ts";
import { AgentSession } from "../../src/session.ts";

// Le transport fournit les cellules à la place du modèle. Octave exécute le reste.
const prepare = readFileSync(new URL("./last-seat.py", import.meta.url), "utf8");
const compare = `
async with shared("recheck", "atomic") as results:
    results.recheck = {}
    results.atomic = {}

branches = [
    await task.fork(policy, access={policy: "write"})
    for policy in ("recheck", "atomic")
]
assert all("orders" not in branch.skipped for branch in branches)
reports = await task.wait(branches)
assert all(report.status == "done" for report in reports), reports
async with shared("recheck", "atomic") as results:
    summary = dict(baseline=baseline, recheck=results.recheck, atomic=results.atomic)
await task.finish(dict(status="done", artifact=summary, checks=[], remaining=[]))`;

function runBranch(policy: string) {
  return `
assert len(orders) == 756756 * 15
result = evaluate("${policy}")
async with shared("${policy}") as results:
    results.${policy} = result
await task.finish(dict(status="done", artifact="${policy}", checks=[], remaining=[]))`;
}

test("Dernière place : comparer trois stratégies sur les mêmes ordres d’exécution", async () => {
  const calls = new Map<string, number>();
  const stream: StreamFn = (model, context) => {
    const user = context.messages.findLast(message => message.role === "user")!;
    const role = typeof user.content === "string" ? user.content :
      user.content.map(part => part.type === "text" ? part.text : "").join("");
    const turn = (calls.get(role) ?? 0) + 1;
    calls.set(role, turn);
    const code = role === "parent" ? [prepare, compare][turn - 1] :
      turn === 1 && (role === "recheck" || role === "atomic") ? runBranch(role) : undefined;
    assert.ok(code, `Appel inattendu de ${role}, tour ${turn}`);
    const message: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id,
      timestamp: Date.now(), stopReason: "toolUse",
      content: [{ type: "toolCall", id: `${role}-${turn}`, name: "python_repl", arguments: { code } }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const events = createAssistantMessageEventStream();
    queueMicrotask(() => { events.push({ type: "done", reason: "toolUse", message }); events.end(); });
    return events;
  };
  const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
  const session = await AgentSession.start({ ...access, stream }, "openai/gpt-4.1-mini");
  try {
    const { artifact } = JSON.parse(await session.runTurn("parent"));
    assert.deepEqual(artifact, {
      baseline: { runs: 756756, unsold: 0, oversold: 748440 },
      recheck: { runs: 756756, unsold: 0, oversold: 461160 },
      atomic: { runs: 756756, unsold: 0, oversold: 0 },
    });
    assert.deepEqual(Object.fromEntries(calls), { parent: 2, recheck: 1, atomic: 1 });
    console.table(artifact);
  } finally {
    await session.close();
  }
});
