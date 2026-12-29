import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CompactionService } from "../src/compaction/service.ts";
import { PythonRuntime } from "../src/python-runtime.ts";
import { inspectPythonNames } from "../src/python-state.ts";

const assistant = (content: AssistantMessage["content"], stopReason: "stop" | "toolUse" = "stop"): AssistantMessage => ({
  role: "assistant", content, api: "openai-completions", provider: "test", model: "test", stopReason, timestamp: 0,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
const summary = async () => assistant([{ type: "text", text: "Continuer avec les références archivées." }]);
function batch(id: string, text: string): AgentMessage[] {
  return [assistant([{ type: "toolCall", id, name: "python_repl", arguments: { code: "print('source')" } }], "toolUse"),
    { role: "toolResult", toolCallId: id, toolName: "python_repl", content: [{ type: "text", text }], isError: false, timestamp: 0 }];
}
const history = (): AgentMessage[] => [
  { role: "system", content: "STABLE SYSTEM", timestamp: 0 }, { role: "user", content: "ORIGINAL REQUEST", timestamp: 0 },
  ...batch("large", "ARCHIVE-EXACT" + "x".repeat(24000)),
  { role: "user", content: "LATEST REQUEST", timestamp: 0 }, ...batch("recent", "tail"),
];
const state = (messages: AgentMessage[]) => messages.filter(message => message.role === "user" && typeof message.content === "string" && message.content.startsWith("[python-state snapshot"));

test("publication puis listing réel une fois : préfixe, demandes, archive et paires intacts ; deuxième cycle remplace le snapshot", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-state-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const runtime = await PythonRuntime.start(); t.after(() => runtime.close());
  await runtime.execute(`import sys\nsys.path.insert(0, ${JSON.stringify(resolve("python"))})\nfirst_object = object()\nidentity = first_object\nvalue = 'PRIVATE-VALUE-8492'`);
  let probes = 0;
  const service = new CompactionService({ directory, objective: "Continuer", thresholdTokens: 6000, keepRecentTokens: 100 }, [], async signal => {
    probes++;
    assert.equal(service.status().status, "published");
    assert.equal(JSON.parse(readFileSync(join(directory, "active.json"), "utf8")).id, service.status().id);
    return inspectPythonNames(runtime, signal);
  });
  const messages = history(), exact = structuredClone(messages);
  const first = await service.transform(messages, undefined, summary);
  assert.equal(probes, 1);
  assert.equal(state(first).length, 1);
  assert.match(JSON.stringify(state(first)), /first_object/);
  assert.ok(!JSON.stringify(state(first)).includes("PRIVATE-VALUE-8492"));
  assert.deepEqual(first.slice(0, 2), exact.slice(0, 2));
  assert.deepEqual(first.slice(-2), exact.slice(-2));
  assert.ok(first.indexOf(state(first)[0]!) > first.findIndex(message => message.role === "user" && message.content === "LATEST REQUEST"));
  assert.deepEqual(messages, exact);
  await runtime.execute("del first_object\nsecond_object = identity\nassert second_object is identity");
  for (let i = 0; i < 3; i++) assert.deepEqual(await service.transform(messages, undefined, summary), first);
  assert.equal(probes, 1);
  // The old snapshot remains explicitly stale until the next publication.
  assert.match(JSON.stringify(state(first)), /first_object/);
  messages.push(...batch("next", "y".repeat(24000)), ...batch("tail", "latest"));
  const second = await service.transform(messages, undefined, async request => {
    assert.ok(!JSON.stringify(request.context).includes("[python-state snapshot"));
    return summary();
  });
  assert.equal(probes, 2);
  assert.equal(state(second).length, 1);
  assert.match(JSON.stringify(state(second)), /second_object/);
  assert.ok(!JSON.stringify(state(second)).includes("first_object"));
  assert.equal(service.archive.list().filter(row => row.kind === "python_state").length, 2);
  const source = service.archive.list().find(row => row.kind === "message" && JSON.stringify(row.payload).includes("ARCHIVE-EXACT"))!;
  assert.match(JSON.stringify(service.archive.read(source).payload), /ARCHIVE-EXACT/);
  assert.equal((await runtime.execute("assert second_object is identity")).status, "ok");
});

test("compaction refusée ou publication échouée : aucun listing ni rappel", async t => {
  for (const fail of ["summary", "publish"]) {
    const directory = mkdtempSync(join(tmpdir(), "compaction-state-fail-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
    let probes = 0;
    const service = new CompactionService({ directory, objective: "x", thresholdTokens: 6000, keepRecentTokens: 100 }, [], async () => { probes++; return { names: [], omitted: 0 }; });
    if (fail === "publish") service.archive.publish = () => { throw new Error("disk failed"); };
    const messages = history();
    assert.deepEqual(await service.transform(messages, undefined, fail === "summary" ? async () => { throw new Error("provider failed"); } : summary), messages);
    assert.equal(probes, 0); assert.equal(state(messages).length, 0);
    assert.equal(service.status().status, "refused");
    assert.equal(existsSync(join(directory, "active.json")), false);
  }
});

test("listing indisponible : publication conservée, limite explicite, aucun retry aux tours ordinaires", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-state-unavailable-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  let probes = 0;
  const service = new CompactionService({ directory, objective: "x", thresholdTokens: 6000, keepRecentTokens: 100 }, [], async () => { probes++; throw new Error("PRIVATE-FAILURE"); });
  const messages = history();
  const view = await service.transform(messages, undefined, summary);
  assert.equal(service.status().status, "published");
  assert.equal(probes, 1); assert.equal(state(view).length, 1);
  assert.match(JSON.stringify(state(view)), /unavailable/);
  assert.ok(!JSON.stringify(state(view)).includes('"names":[]'));
  assert.ok(!JSON.stringify(state(view)).includes("PRIVATE-FAILURE"));
  assert.deepEqual(await service.transform(messages, undefined, summary), view); assert.equal(probes, 1);
});

test("vraies annulations avant et après publication : propagation, pointeur cohérent, aucun nouvel essai du listing", async t => {
  for (const phase of ["summary", "listing"]) {
    const directory = mkdtempSync(join(tmpdir(), "compaction-state-abort-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
    const abort = new AbortController(); let probes = 0;
    const service = new CompactionService({ directory, objective: "x", thresholdTokens: 6000, keepRecentTokens: 100 }, [], async signal => {
      probes++; abort.abort(new Error("REAL_ABORT")); signal!.throwIfAborted(); return { names: [], omitted: 0 };
    });
    const messages = history();
    await assert.rejects(service.transform(messages, abort.signal, phase === "summary" ? async () => { abort.abort(new Error("REAL_ABORT")); return summary(); } : summary), /REAL_ABORT/);
    assert.equal(existsSync(join(directory, "active.json")), phase === "listing");
    assert.equal(probes, phase === "listing" ? 1 : 0);
    if (phase === "listing") {
      assert.equal(service.status().status, "published");
      const next = await service.transform(messages, undefined, summary);
      assert.equal(probes, 1); assert.match(JSON.stringify(state(next)), /unavailable/);
    }
  }
});

test("une inspection impossible à la reprise remplace les anciens noms par un avis explicite", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-state-resume-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = new CompactionService({ directory: join(directory, "initial"), objective: "x", thresholdTokens: 6000, keepRecentTokens: 100 },
    [], async () => ({ names: ["obsolete"], omitted: 0 }));
  const saved = await first.transform(history(), undefined, summary);
  assert.match(JSON.stringify(state(saved)), /obsolete/);
  const resumed = new CompactionService({ directory: join(directory, "reprise"), objective: "x" },
    [], async () => { throw new Error("Python occupé"); });
  const original = await resumed.restore(saved);
  const view = resumed.resumeMessages(original);
  assert.equal(state(view).length, 1);
  assert.match(JSON.stringify(state(view)), /unavailable/);
  assert.doesNotMatch(JSON.stringify(view), /obsolete/);
  assert.deepEqual(resumed.status().current, first.status().current);
});

test("une nouvelle demande s'ajoute à la fin de la vue : la notice Python garde sa place et le préfixe reste réutilisable", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-state-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new CompactionService({ directory, objective: "Continuer", thresholdTokens: 6000, keepRecentTokens: 100 }, [],
    async () => ({ names: ["first_object"], omitted: 0 }));
  const messages = history();
  await service.transform(messages, undefined, summary);
  assert.equal(service.status().status, "published");
  for (const request of ["DEMANDE 2", "DEMANDE 3"]) {
    messages.push(...batch(`avant-${request}`, "court"));
    const before = await service.transform(messages, undefined, summary);
    messages.push({ role: "user", content: request, timestamp: Date.now() });
    const after = await service.transform(messages, undefined, summary);
    assert.equal(state(after).length, 1);
    assert.deepEqual(after.slice(0, before.length), before);
    assert.equal(after.at(-1)!.role === "user" && after.at(-1)!.content, request);
  }
});

test("une reprise remet la notice Python à sa place sauvegardée, même si d'autres demandes ont suivi la synthèse", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-state-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const start = (name: string) => new CompactionService({ directory: join(directory, name), objective: "Continuer", thresholdTokens: 6000, keepRecentTokens: 100 }, [],
    async () => ({ names: ["first_object"], omitted: 0 }));
  const first = start("avant"), messages = history();
  await first.transform(messages, undefined, summary);
  assert.equal(first.status().status, "published");
  messages.push({ role: "user", content: "DEMANDE 2", timestamp: 1 }, ...batch("suite", "court"));
  const saved: AgentMessage[] = JSON.parse(JSON.stringify(first.resumeMessages(messages)));
  const second = start("après");
  const restored = await second.restore(saved);
  assert.equal(state(restored).length, 0);
  assert.deepEqual(second.resumeMessages(restored), saved);
});
