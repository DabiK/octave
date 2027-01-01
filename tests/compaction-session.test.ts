import { summaryInput } from "./fixtures/pi-summary.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}

for (const subagents of ["enabled", "disabled"] as const) test(`hook réellement activé (${subagents}) : trois synthèses dans un run Pi, Python/PID/sentinelle conservés et récupération via archive`, { timeout: 15000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-session-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  let main = 0, summaries = 0, sessionId: string | undefined;
  const inputs: string[] = [], purposes: unknown[] = [], inspections: unknown[] = [];
  const stream: StreamFn = (model, context, options) => {
    assert.equal(options?.reasoning, "high");
    if (options?.sessionId?.endsWith(":compaction")) {
      summaries++;
      assert.equal(options.maxTokens, 1000);
      assert.ok(!JSON.stringify(context).includes('"toolsAdded"'));
      assert.ok(!JSON.stringify(context).includes("[python-state snapshot"));
      const body = summaryInput(context);
      assert.equal(body.previousSummary, summaries === 1 ? null : `Passation ${summaries - 1} : continuer la tâche et vérifier la sentinelle.`);
      return response(model, [{ type: "text", text: `Passation ${summaries} : continuer la tâche et vérifier la sentinelle.` }], "stop");
    }
    main++;
    if (sessionId) assert.equal(options?.sessionId, sessionId); else sessionId = options?.sessionId;
    const text = JSON.stringify(context.messages); inputs.push(text);
    assert.equal((text.match(/\[python-state snapshot/g) ?? []).length, main <= 2 ? 0 : 1);
    if (main > 2 && main <= 7) {
      assert.equal((text.match(/Current handoff summary/g) ?? []).length, 1);
      assert.ok(!text.includes("DETAIL-ARCHIVE-ONE"));
      const notice = context.messages.find(message => message.role === "user" && typeof message.content === "string" && message.content.startsWith("[python-state snapshot"));
      assert.match(String(notice?.content), /sentinel/);
      assert.ok(!String(notice?.content).includes("document_text"));
    }
    if (main <= 6) {
      const cycle = Math.ceil(main / 2);
      const code = main % 2 === 1
        ? `${main === 1 ? "import os\nsentinel = ('still-alive', os.getpid())\n" : "assert sentinel == ('still-alive', os.getpid())\n"}document_text = '${main === 1 ? "DETAIL-ARCHIVE-ONE" : "LARGE"}' + 'x'*22000\nprint(document_text)`
        : `del document_text\nprint('CYCLE-${cycle}-DONE')${main === 2 ? "\nprint(await compaction.compact())" : ""}`;
      return response(model, [{ type: "toolCall", id: `step-${main}`, name: "python_repl", arguments: { code } }], "toolUse");
    }
    if (main === 7) {
      assert.equal(summaries, 3);
      return response(model, [{ type: "toolCall", id: "recover", name: "python_repl", arguments: { code: `assert sentinel == ('still-alive', os.getpid())\nassert 'document_text' not in globals()\nfrom harness_compaction import Compaction\ncompaction = Compaction()\npage = await compaction.sources()\nrefs = []\nwhile True:\n    refs.extend(s['ref'] for s in page['sources'] if s['role']=='toolResult')\n    if page['next'] is None: break\n    page = await compaction.sources(cursor=page['next'])\npayload = await compaction.read_json(refs[0])\nassert 'DETAIL-ARCHIVE-ONE' in payload['message']['content'][0]['text']\nassert (await compaction.status())['status']=='published'\nprint('RECOVERY-OK', sentinel[1])` } }], "toolUse");
    }
    assert.equal(main, 8); assert.match(text, /RECOVERY-OK/);
    return response(model, [{ type: "text", text: "Reprise confirmée" }], "stop");
  };
  // Keep room for the system instructions (decide and model comparison included) and the worst-case Python notice;
  // 22K visible tool text still triggers compaction (production previews 4K).
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { subagents, resourceDiscovery: "none", replDisplayChars: 32768, compaction: {
    directory, objective: "Continuer après compaction", thresholdTokens: 6850, keepRecentTokens: 150, summaryTokens: 1000, maxSummaryChars: 1000,
  }, maxModelCalls: 11, onTrace(event) {
    if (event.type === "model_input") purposes.push(event.purpose);
    if (event.type === "cell_start" && String(event.code).includes("import harness_python_state as ")) inspections.push(event);
  } });
  const pid = session.runtime.process.pid;
  const system = session.agent.state.systemPrompt;
  try {
    assert.equal(await session.run("Faire trois étapes puis récupérer le premier document"), "Reprise confirmée");
    assert.equal(session.runtime.process.pid, pid); assert.equal(session.runtime.process.exitCode, 0);
    assert.equal(session.agent.state.tools.length, 1);
    assert.equal(session.agent.state.systemPrompt, system);
    assert.equal(inspections.length, 3);
    assert.ok(!JSON.stringify(session.agent.state.messages).includes("[python-state snapshot"));
    assert.ok(JSON.stringify(session.agent.state.messages).includes("DETAIL-ARCHIVE-ONE"));
    assert.deepEqual(purposes.filter(p => p === "compaction"), ["compaction", "compaction", "compaction"]);
    assert.ok(inputs[1]!.length > inputs[2]!.length);
    assert.equal(session.compaction!.archive.list().filter(row => row.kind === "compaction_prepared").length, 3);
  } finally { await session.close(); }
});

for (const { maxModelCalls, expected } of [{ maxModelCalls: 3, expected: 0 }, { maxModelCalls: 4, expected: 1 }]) test(`plafond de ${maxModelCalls} appels partagé tâche+synthèse : le dernier revient à l'agent`, { timeout: 10000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-limit-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  let calls = 0, summaries = 0;
  const stream: StreamFn = (model, _context, options) => {
    calls++;
    if (options?.sessionId?.endsWith(":compaction")) { summaries++; return response(model, [{ type: "text", text: "Continuer" }], "stop"); }
    return response(model, [{ type: "toolCall", id: `t${calls}`, name: "python_repl", arguments: { code: calls === 1 ? "print('x'*22000)" : "print('tail')" } }], "toolUse");
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { resourceDiscovery: "none", replDisplayChars: 32768, compaction: { directory, objective: "x", thresholdTokens: 5000, keepRecentTokens: 100 }, maxModelCalls });
  try { await assert.rejects(session.run("Run"), /model call limit/); assert.equal(calls, maxModelCalls); assert.equal(summaries, expected); }
  finally { await session.close(); }
});


test("compaction off : aucun hook/prompt ajouté et anciennes API absentes", { timeout: 10000 }, async () => {
  const session = await AgentSession.start({ ...catalog, stream: model => response(model, [{ type: "text", text: "ok" }], "stop") }, selector);
  try {
    assert.equal(session.compaction, undefined);
    assert.equal(Object.hasOwn(session, "memory"), false);
    assert.ok(!session.agent.state.systemPrompt.includes("Standard compaction is active"));
    const result = await session.runtime.execute("from rlm import host_request\nawait host_request('memory.index')");
    assert.equal(result.status, "error"); assert.match(result.error?.evalue ?? "", /Unsupported host_request/);
    assert.equal(await session.run("ok"), "ok");
  } finally { await session.close(); }
});
