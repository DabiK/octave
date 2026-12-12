import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CompactionService } from "../src/compaction/service.ts";
import type { CompactionOptions, Summarize } from "../src/compaction/service.ts";
import { contextSize, messageGroups } from "../src/compaction/context.ts";
import { createModelAccess } from "../src/models.ts";

const model = createModelAccess({ OPENCODE_GO_API_KEY: "test" }).resolve("opencode-go/deepseek-v4.1-flash");
export function assistant(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: 0,
    usage: { input: 101, output: 22, cacheRead: 0, cacheWrite: 0, totalTokens: 123, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
function batch(id: string, text: string, count = 1): AgentMessage[] {
  return [assistant(Array.from({ length: count }, (_, n) => ({ type: "toolCall", id: `${id}-${n}`, name: "python_repl", arguments: { code: `print(${JSON.stringify(id)})` } })), "toolUse"),
    ...Array.from({ length: count }, (_, n): AgentMessage => ({ role: "toolResult", toolCallId: `${id}-${n}`, toolName: "python_repl", content: [{ type: "text", text }], isError: false, timestamp: 0 }))];
}
const base = (): AgentMessage[] => [{ role: "system", content: "INSTRUCTIONS STABLES", timestamp: 0 }, { role: "user", content: "OBJECTIF EXACT", timestamp: 0 }];
function fixture(extra: Partial<CompactionOptions> = {}, secrets: readonly string[] = []) {
  const directory = mkdtempSync(join(tmpdir(), "standard-compaction-"));
  const service = new CompactionService({ directory, objective: "Continuer et citer", contextWindow: 16000, thresholdTokens: 5000,
    reserveTokens: 2000, keepRecentTokens: 80, summaryTokens: 1000, maxSummaryChars: 1000, ...extra }, secrets);
  return { service, directory, close: () => rmSync(directory, { recursive: true, force: true }) };
}
const summary: Summarize = async () => assistant([{ type: "text", text: "Passation : continuer ; données dans les sources archivées." }]);

test("trois compactions automatiques : résumé remplacé, suffixe verbatim et lots multiples intacts, récupération exacte", async t => {
  const f = fixture(); t.after(f.close);
  const messages = base(), sizes: number[] = [];
  let firstRef: { id: string; digest: string } | undefined;
  for (let cycle = 1; cycle <= 3; cycle++) {
    messages.push(...batch(`large-${cycle}`, `DOCUMENT-${cycle}-` + "x".repeat(20000), 2), ...batch(`recent-${cycle}`, `RECENT-${cycle}`, 2));
    const view = await f.service.transform(messages, undefined, async request => {
      const input = JSON.parse(String(request.context.messages.at(-1)!.content));
      assert.equal(input.previousSummary, cycle === 1 ? null : `SYNTHÈSE ${cycle - 1}`);
      assert.equal(request.maxTokens, 1000);
      return assistant([{ type: "text", text: `SYNTHÈSE ${cycle}` }]);
    });
    assert.equal(f.service.status().status, "published");
    assert.ok(messageGroups(view, () => ({ id: "test", digest: "0".repeat(64) })).every(group => group.closed));
    assert.equal(view[0], messages[0]); assert.equal(view[1], messages[1]);
    assert.deepEqual(view.slice(-3), messages.slice(-3));
    const text = JSON.stringify(view);
    assert.equal((text.match(/Synthèse courante de passation/g) ?? []).length, 1);
    assert.ok(!text.includes(`DOCUMENT-${cycle}`));
    if (cycle > 1) assert.ok(!text.includes(`SYNTHÈSE ${cycle - 1}`));
    sizes.push(contextSize(view).utf16);
    assert.ok(contextSize(view).estimatedTokens <= f.service.ceiling);
    if (cycle === 1) firstRef = f.service.archive.list().find(row => row.kind === "message" && JSON.stringify(row.payload).includes("DOCUMENT-1"))!;
    assert.deepEqual(await f.service.transform(messages, undefined, summary), view);
  }
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < 20);
  assert.ok(JSON.stringify(f.service.archive.read(firstRef!).payload).includes("DOCUMENT-1"));
  assert.equal(f.service.archive.list().filter(row => row.kind === "summary").length, 3);
  assert.equal(f.service.archive.list().filter(row => row.kind === "compaction_usage").length, 3);
  t.diagnostic(JSON.stringify({ unit: "UTF-16 JSON active view; not provider tokens", sizes }));
});

test("échecs de synthèse/sauvegarde, résumé trop grand ou tronqué : ancienne vue et pointeur conservés", async t => {
  const f = fixture(); t.after(f.close);
  const messages = [...base(), ...batch("old", "X".repeat(21000)), ...batch("recent", "tail")];
  const previous = await f.service.transform(messages, undefined, summary);
  const pointer = readFileSync(join(f.directory, "active.json"), "utf8");
  messages.push(...batch("new", "Y".repeat(21000)), ...batch("tail", "latest"));
  const expected = [...previous, ...messages.slice(-4)];
  const failures: Summarize[] = [async () => { throw new Error("provider error with secret"); },
    async () => assistant([{ type: "text", text: "too long" }], "length"),
    async () => assistant([{ type: "text", text: "z".repeat(1001) }])];
  for (const fail of failures) {
    await f.service.handle({ type: "compaction.compact" });
    assert.deepEqual(await f.service.transform(messages, undefined, fail), expected);
    assert.equal(f.service.status().status, "refused");
    assert.equal(readFileSync(join(f.directory, "active.json"), "utf8"), pointer);
  }
  const publish = f.service.archive.publish;
  f.service.archive.publish = () => { throw new Error("disk failure"); };
  await f.service.handle({ type: "compaction.compact" });
  assert.deepEqual(await f.service.transform(messages, undefined, summary), expected);
  assert.equal(readFileSync(join(f.directory, "active.json"), "utf8"), pointer);
  f.service.archive.publish = publish;
  assert.equal(JSON.stringify(f.service.status()).includes("secret"), false);
  messages.push(...batch("unarchived", "new output kept"));
  f.service.archive.append = () => { throw new Error("archive write failed"); };
  f.service.observe({ type: "cell_start", code: "1" });
  assert.deepEqual(await f.service.transform(messages, undefined, summary), [...expected, ...messages.slice(-2)]);
  assert.equal(readFileSync(join(f.directory, "active.json"), "utf8"), pointer);
});

test("timeout borné et lot incomplet : aucune publication ni perte, aucun appel de synthèse avant frontière sûre", async t => {
  const f = fixture({ timeoutMs: 15 }); t.after(f.close);
  const messages = [...base(), ...batch("big", "x".repeat(21000)), ...batch("tail", "tail")];
  let aborted = false;
  assert.deepEqual(await f.service.transform(messages, undefined, async request => new Promise((_, reject) => {
    request.signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); });
  })), messages);
  assert.ok(aborted); assert.equal(f.service.status().status, "refused");
  const metric = f.service.archive.list().find(row => row.kind === "compaction_usage")!.payload as { usage: unknown; durationMs: number };
  assert.equal(metric.usage, null); assert.ok(metric.durationMs >= 10);
  messages.push(assistant([{ type: "toolCall", id: "missing", name: "python_repl", arguments: { code: "1" } }], "toolUse"));
  await f.service.handle({ type: "compaction.compact" });
  await f.service.transform(messages, undefined, async () => { assert.fail("incomplete batch must never summarize"); });
  assert.equal(f.service.status().reason, "incomplete_tool_batch");
});

test("réserve et demande utilisateur protégées : refus explicite d'une vue trop grande ; bornes validées", async t => {
  const f = fixture(); t.after(f.close);
  const messages = [...base(), ...batch("big", "x".repeat(21000)), { role: "user" as const, content: "REQUEST-EXACT".repeat(1800), timestamp: 0 }, ...batch("tail", "tail")];
  assert.deepEqual(await f.service.transform(messages, undefined, async () => { assert.fail("retained context cannot fit; do not call provider"); }), messages);
  assert.equal(f.service.status().reason, "retained_context_over_budget");
  for (const extra of [{ reserveTokens: 16000 }, { keepRecentTokens: 5000 }, { summaryTokens: 4097 }, { timeoutMs: 180001 }, { thresholdTokens: NaN }, { maxSummaryChars: 0 }]) {
    assert.throws(() => new CompactionService({ directory: join(f.directory, "invalid"), objective: "x", contextWindow: 16000, thresholdTokens: 5000, ...extra }));
  }
});

test("défauts 4096 tokens / 60 s : réserve 4096 admise, 4095 refusée ; reasoning seul tronqué ne remplace pas la synthèse", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-defaults-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new CompactionService({ directory, objective: "Continuer", contextWindow: 16000,
    thresholdTokens: 5000, keepRecentTokens: 80, reserveTokens: 4096 });
  assert.equal(service.options.summaryTokens, 4096);
  assert.equal(service.options.timeoutMs, 60000);
  assert.equal(service.options.maxSummaryChars, 8192);
  assert.throws(() => new CompactionService({ directory: join(directory, "invalid"), objective: "x", contextWindow: 16000, reserveTokens: 4095 }), /Bornes/);
  const messages = [...base(), ...batch("large", "x".repeat(21000)), ...batch("recent", "tail")];
  const before = await service.transform(messages, undefined, async request => {
    assert.equal(request.maxTokens, 4096);
    return assistant([{ type: "text", text: "Passation complète" }]);
  });
  assert.equal(service.status().status, "published");
  const pointer = readFileSync(join(directory, "active.json"), "utf8");
  messages.push(...batch("next", "y".repeat(21000)), ...batch("tail", "latest"));
  const expected = [...before, ...messages.slice(-4)];
  assert.deepEqual(await service.transform(messages, undefined, async request => {
    assert.equal(request.maxTokens, 4096);
    const response = assistant([], "length");
    response.usage = { ...response.usage, output: 4096, reasoning: 4096, totalTokens: response.usage.input + 4096 };
    return response;
  }), expected);
  assert.equal(service.status().reason, "summary_incomplete");
  assert.equal(readFileSync(join(directory, "active.json"), "utf8"), pointer);
  const usage = service.archive.list().findLast(row => row.kind === "compaction_usage")!.payload as { outputBudgetTokens: number; stopReason: string; usage: { output: number; reasoning: number } };
  assert.equal(usage.outputBudgetTokens, 4096);
  assert.equal(usage.stopReason, "length");
  assert.equal(usage.usage.output, 4096); assert.equal(usage.usage.reasoning, 4096);
});

test("vue résumeur : sortie outil à 2000 UTF-16 tête/queue, sans details dupliqué, archive et messages exacts", async t => {
  const f = fixture(); t.after(f.close);
  const output = 'HEAD-MARKER-' + '🧭'.repeat(6000) + '-MIDDLE-EXACT-8492-' + 'y'.repeat(10000) + '-TAIL-MARKER';
  const messages = [...base(), ...batch('dump', output), ...batch('recent', 'Continue')];
  const result = messages[3]!;
  assert.equal(result.role, 'toolResult');
  if (result.role !== 'toolResult') throw new Error();
  result.details = { stdout: output, stderr: '', id: 'cell-4', status: 'ok' };
  const exact = structuredClone(messages);
  const view = await f.service.transform(messages, undefined, async request => {
    const body = JSON.parse(String(request.context.messages.at(-1)!.content));
    const text = JSON.stringify(body);
    assert.ok(text.length < 8000, `summary input unexpectedly large: ${text.length}`);
    assert.ok(!text.includes('"details"'));
    assert.ok(!text.includes('"usage"'));
    assert.ok(!text.includes('MIDDLE-EXACT-8492'));
    assert.match(text, /HEAD-MARKER/); assert.match(text, /TAIL-MARKER/);
    const projected = body.conversation.flat().find((row: { role: string }) => row.role === 'toolResult');
    assert.ok(projected.omittedChars > 0);
    assert.ok(projected.head.length + projected.tail.length <= 2000);
    assert.ok(!/[\uD800-\uDBFF]$/.test(projected.head));
    assert.ok(!/^[\uDC00-\uDFFF]/.test(projected.tail));
    assert.equal(projected.originalChars, output.length);
    assert.ok(projected.ref.id && /^[a-f0-9]{64}$/.test(projected.ref.digest));
    return assistant([{ type: 'text', text: 'Continuer ; détail exact à relire par la référence de sortie archivée.' }]);
  });
  assert.equal(f.service.status().status, 'published');
  assert.deepEqual(messages, exact);
  assert.deepEqual(view.slice(-2), messages.slice(-2));
  const source = f.service.archive.list().find(row => row.kind === 'message' && JSON.stringify(row.payload).includes('MIDDLE-EXACT-8492'))!;
  const archived = f.service.archive.read(source).payload as { message: typeof result };
  assert.equal(archived.message.content[0]?.type, 'text');
  assert.equal(JSON.stringify(archived.message), JSON.stringify(result));
});

test("aperçus issus de l'archive expurgée : aucun secret coupé, tailles calculées à la même frontière", async t => {
  const secret = 'private-credential-across-preview-cut';
  const f = fixture({}, [secret]); t.after(f.close);
  const output = 'a'.repeat(990) + secret + 'z'.repeat(22000);
  const messages = [...base(), ...batch('secret', output), ...batch('recent', 'Continue')];
  let observed = false;
  await f.service.transform(messages, undefined, async request => {
    const body = JSON.parse(String(request.context.messages.at(-1)!.content));
    const rows = body.conversation.flat();
    const captured = rows.map((row: { ref: { id: string; digest: string } }) =>
      (f.service.archive.read(row.ref).payload as { message: AgentMessage }).message);
    assert.equal(body.serialization.sourceSize.utf16, contextSize(captured).utf16);
    const result = rows.find((row: { role: string }) => row.role === 'toolResult');
    const source = f.service.archive.read(result.ref).payload as { message: { content: { text: string }[] } };
    const full = source.message.content[0]!.text;
    assert.equal(result.originalChars, full.length);
    assert.equal(result.omittedChars, full.length - result.head.length - result.tail.length);
    assert.equal(result.head, full.slice(0, 1000));
    assert.ok(!JSON.stringify(body).includes(secret));
    assert.ok(!JSON.stringify(body).includes('private-cr')); // no partial credential at the cut
    observed = true;
    return assistant([{ type: 'text', text: 'Continuer avec la référence archivée.' }]);
  });
  assert.ok(observed); assert.equal(f.service.status().status, 'published');
  assert.ok(JSON.stringify(messages).includes(secret)); // active messages were not rewritten
});

test("une deuxième synthèse expirée laisse le tour et la vue précédente utilisables", async t => {
  const f = fixture({ timeoutMs: 30 });
  t.after(f.close);
  const { service, directory } = f;
  const global = new AbortController();
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("first", "dernier A")];
  const first = await service.transform(messages, global.signal, summary);
  const pointer = readFileSync(join(directory, "active.json"), "utf8");
  const current = service.status().current;
  assert.ok(current);
  messages.push(...batch("next", "B".repeat(22000)), ...batch("second", "dernier B"));
  const expected = [...first, ...messages.slice(-4)];
  let local: AbortSignal | undefined;
  let finish!: (message: AssistantMessage) => void;
  service.request("user");
  const result = await service.transform(messages, global.signal, request => {
    local = request.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  assert.equal(global.signal.aborted, false);
  assert.equal(local?.aborted, true);
  assert.equal(service.status().reason, "summary_timeout");
  assert.deepEqual(result, expected);
  assert.equal(service.lastSummaryUsage?.observed, null);
  assert.equal(service.lastSummaryUsage?.requested, 1000);

  finish(assistant([{ type: "text", text: "Réponse tardive à ignorer" }]));
  await Promise.resolve();
  messages.push(...batch("next-call", "résultat supplémentaire"));
  let calls = 0;
  const retried: Summarize = async () => {
    calls++;
    const response = assistant([{ type: "text", text: "Nouvelle passation" }]);
    response.usage.output = 6697;
    return response;
  };
  assert.deepEqual(await service.transform(messages, global.signal, retried), [...expected, ...messages.slice(-2)]);
  assert.equal(calls, 0);
  assert.deepEqual(service.status().current, current);
  assert.equal(readFileSync(join(directory, "active.json"), "utf8"), pointer);
  assert.equal(service.archive.list().filter(row => row.kind === "summary").length, 1);
  service.request("user");
  const published = await service.transform(messages, global.signal, retried);
  assert.equal(calls, 1);
  assert.equal(service.status().lastSummaryUsage?.observed, 6697);
  assert.match(JSON.stringify(published), /Nouvelle passation/);
  assert.doesNotMatch(JSON.stringify(published), /Réponse tardive/);
  assert.notDeepEqual(service.status().current, current);
});

test("l’arrêt global interrompt aussi une synthèse qui ne répond plus", async t => {
  const f = fixture({ timeoutMs: 1000, useProviderUsage: true });
  t.after(f.close);
  const global = new AbortController();
  const messages = [...base(), ...batch("old", "C".repeat(22000)), ...batch("latest", "suite")];
  let child: AbortSignal | undefined;
  const pending = f.service.transform(messages, global.signal, request => {
    child = request.signal;
    global.abort(new Error("ARRÊT GLOBAL"));
    return new Promise<AssistantMessage>(() => {});
  });
  await assert.rejects(pending, /ARRÊT GLOBAL/);
  assert.equal(child?.aborted, true);
  assert.equal(f.service.status().reason, "summary_aborted");
  assert.equal(f.service.lastSummaryUsage?.observed, null);
  assert.equal(f.service.status().current, null);
});

test("l'usage mesuré évite une synthèse prématurée et une seule invitation suffit par dépassement", async t => {
  const f = fixture({ useProviderUsage: true, percentages: { invite: 20, net: 30 } });
  t.after(f.close);
  const last = assistant([{ type: "text", text: "suite" }]);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), last];
  const update = (tokens: number) => {
    last.usage.input = tokens - last.usage.output;
    f.service.agentCallEnded(last);
  };
  update(4000);
  let calls = 0;
  const view = await f.service.transform(messages, undefined, async () => { calls++; return last; });
  assert.ok(contextSize(view).estimatedTokens > f.service.ceiling);
  assert.equal(calls, 0);
  assert.equal(f.service.occupation().source, "usage");
  assert.equal(f.service.notice()?.percent, 25);
  assert.equal(f.service.notice(), undefined);
  update(3000);
  assert.equal(f.service.notice(), undefined);
  update(4000);
  assert.equal(f.service.notice()?.percent, 25);
});

test("les compteurs vides de Pi après erreur ou interruption ne valent pas une sortie de zéro jeton", async t => {
  const f = fixture();
  t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("last", "suite")];
  for (const reason of ["error", "aborted"] as const) {
    f.service.request("agent");
    assert.deepEqual(await f.service.transform(messages, undefined, async () => {
      const result = assistant([], reason);
      Object.assign(result.usage, { input: 0, output: 0, totalTokens: 0 });
      return result;
    }), messages);
    assert.equal(f.service.status().lastSummaryUsage?.observed, null);
    const metric = f.service.archive.list().findLast(row => row.kind === "compaction_usage")!;
    assert.equal((metric.payload as { usage: unknown }).usage, null);
  }
});

test("une requête interrompue en plein appel Python ne bloque pas la synthèse suivante", async t => {
  for (const reason of ["aborted", "error"] as const) {
    const f = fixture();
    t.after(f.close);
    const partial = assistant([{ type: "toolCall", id: "inachevé", name: "python_repl", arguments: { code: "non_exécuté(" } }], reason);
    const messages: AgentMessage[] = [...base(), ...batch("old", "A".repeat(22000)), partial,
      { role: "user", content: "Continuer", timestamp: 2 }, ...batch("recent", "ok")];
    const view = await f.service.transform(messages, undefined, async request => {
      assert.doesNotMatch(JSON.stringify(request.context), /non_exécuté/);
      return summary(request);
    });
    assert.equal(f.service.status().status, "published");
    assert.ok(messages.includes(partial));
    assert.ok(f.service.archive.list().some(row => row.kind === "message" && JSON.stringify(row.payload).includes("non_exécuté")));
    assert.ok(!view.includes(partial));
    assert.deepEqual(f.service.resumeMessages(messages), view);
  }
});

test("une consigne concurrente conserve son tour et le coût de la synthèse remplacée", async t => {
  const f = fixture();
  t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  const view = await f.service.transform(messages, undefined, async request => {
    f.service.request("user", "Garder les tests");
    return summary(request);
  });
  assert.deepEqual(view, messages);
  assert.equal(f.service.status().status, "pending");
  const refusals = f.service.archive.list().filter(row => row.kind === "compaction_refused");
  assert.equal(refusals.length, 1);
  assert.equal((refusals[0]!.payload as { reason: string }).reason, "superseded");
  assert.equal((refusals[0]!.payload as { usage: { output: number } }).usage.output, 22);
  await f.service.transform(messages, undefined, summary);
  assert.equal(f.service.status().status, "published");
});
