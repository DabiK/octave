// Tours successifs et lectures concurrentes avec de vrais noyaux Python et des modèles simulés.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { kernelEnvironment } from "../src/kernel-environment.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test" });
const selector = "openai/gpt-6.3-astra";
const slow = { timeout: 30_000 };
/** Un pas du principal : une réponse libre, une cellule, ou ce qui se décide au moment de l'appel. */
type Step = string | { code: string } | (() => string | { code: string });
let seq = 0;

function reply(model: Parameters<StreamFn>[0], step: string | { code: string }, input = 1) {
  const stream = createAssistantMessageEventStream();
  const reason = typeof step === "string" ? "stop" as const : "toolUse" as const;
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: typeof step === "string" ? [{ type: "text", text: step }] : [{ type: "toolCall", id: "t" + ++seq, name: "python_repl", arguments: step }],
    stopReason: reason, timestamp: Date.now(),
    usage: { input, output: 1, totalTokens: input + 1, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason });
  stream.end();
  return stream;
}

const finish = (artifact = "42") => `await task.finish(dict(status="done", artifact=${artifact}, checks=[], remaining=[]))`;
const spawn = { code: 'h = await task.spawn("observer", name="analyste")' };

function temporary(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "octave-review-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

async function rig(t: TestContext, steps: Step[], options: SessionOptions = {}) {
  const seen: string[] = [], settled: string[] = [];
  let mainId: string | undefined;
  const session = await AgentSession.start({ ...catalog, stream(model, context, request) {
    if (request?.sessionId?.endsWith(":compaction")) return reply(model, "handoff summary");
    if (request?.sessionId !== mainId) return reply(model, { code: finish() });
    seen.push(JSON.stringify(context.messages));
    const step = steps.shift() ?? "appel imprévu";
    return reply(model, typeof step === "function" ? step() : step);
  } }, selector, undefined, { cwd: temporary(t), resourceDiscovery: "none", ...options,
    onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; },
    onTrace(event) { if (event.type === "agent_settled" && event.agentId !== "main") settled.push(String(event.status)); } });
  t.after(() => session.close());
  return { session, seen, settled };
}

test("Le nettoyage préserve les fichiers étrangers au runtime", { skip: process.platform === "win32" }, async t => {
  const home = temporary(t), independent = join(home, "personal");
  mkdirSync(independent);
  mkdirSync(join(home, ".octave"));
  symlinkSync(independent, join(home, ".octave/runtime"));
  const file = join(independent, "20261221-notes.md");
  writeFileSync(file, "example");
  try { await kernelEnvironment("/python", "/bin", { HOME: home }).dispose(); }
  finally { assert.ok(existsSync(file), "le fichier témoin a disparu"); }
});

test("Une admission en attente à la clôture de A ne rejoint pas B", slow, async t => {
  let admit!: () => void;
  const admitted = new Promise<void>(resolve => { admit = resolve; });
  let selecting = false;
  const routing = { config: { learning: false }, history: {}, checkInherited: async () => {},
    select: async () => { selecting = true; await admitted; return { selector, routing: { mode: "automatic", reason: "test" } }; }
  } as unknown as SessionOptions["routing"];
  const r = await rig(t, [
    { code: 'import asyncio\nbg = asyncio.create_task(task.run("A", name="old"))\nawait asyncio.sleep(0.1)\n' + finish() },
    () => { admit(); return { code: 'await asyncio.sleep(0.5)\nprint([c.name for c in await task.list()])' }; },
    "B", "rappel de A",
  ], { routing });
  await r.session.runTurn("A");
  assert.ok(selecting);
  const answer = await r.session.runTurn("B");
  assert.deepEqual({ answer, settled: r.settled }, { answer: "B", settled: [] });
});

test("wait_any conserve la remise obtenue quand le worker est supprimé", slow, async t => {
  const r = await rig(t, [{ code: `import asyncio
${spawn.code}
while (await task.list())[0].status == "running": await asyncio.sleep(.02)
async def cleanup():
    await asyncio.sleep(0)
    await task.delete(h)
res,_ = await asyncio.gather(wait_any(h),cleanup(),return_exceptions=True)
print(type(res).__name__, getattr(getattr(res, "result", None), "artifact", str(res)[:120]))` }, "fin"]);
  await r.session.runTurn("go");
  assert.equal(r.seen[1]?.match(/\[stdout\]\\n(.*?)\\n/)?.[1], "Event 42");
});

test("Le principal ne relit pas une remise obtenue par rlm.collect", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}
from rlm import rlm
old = (await rlm.collect("analyste",timeout_ms=5000))[0]
assert old.status == "done" and "42" in old.answer_text, old
print("read 42")` }, "fini", "rappel"]);
  const answer = await r.session.runTurn("go");
  assert.match(r.seen[1]!, /\[stdout\]\\nread 42/);
  assert.equal(answer, "fini");
});

test("Le seuil de compaction du worker est indépendant de onTrace", slow, async t => {
  const counts: number[] = [];
  for (const trace of [true, false]) {
    let mainId: string | undefined, calls = 0, workers = 0, summaries = 0;
    const session = await AgentSession.start({ ...catalog, stream(model, _ctx, opts) {
      if (opts?.sessionId === mainId) return reply(model, ++calls === 1 ? { code: 'r=await task.run("mission")' } : "ok");
      if (opts?.sessionId?.endsWith(":compaction")) {
        if (opts.sessionId !== mainId + ":compaction") summaries++;
        return reply(model, "handoff");
      }
      return reply(model, { code: ++workers === 3 ? finish() : 'print("x"*3400)' }, 14400);
    } }, selector, undefined, { resourceDiscovery: "none", cwd: temporary(t),
      compaction: { directory: temporary(t), objective: "goal", percentages: { windowCap: 16000 }, useProviderUsage: true },
      onTrace: trace ? () => {} : undefined, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; } });
    try { await session.runTurn("go"); assert.equal(workers, 3); counts.push(summaries); }
    finally { await session.close(); }
  }
  assert.deepEqual(counts, [1, 1]);
});

test("Une compaction explicite laisse le dernier appel au principal", slow, async t => {
  const r = await rig(t, [{ code: 'print("x"*3500)' }, { code: 'await compaction.compact("preserve")' }, "fini"],
    { maxModelCalls: 3, compaction: { objective: "goal", directory: temporary(t), percentages: {}, contextWindow: 32000 } });
  assert.equal(await r.session.runTurn("go"), "fini");
});
