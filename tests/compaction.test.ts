import { summaryInput } from "./fixtures/pi-summary.ts";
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
import type { SourceRef } from "../src/compaction/archive.ts";
import { createModelAccess } from "../src/models.ts";
import { DEFAULT_DISPLAY_CHARS, MAX_CELL_CHARS } from "../src/python-runtime.ts";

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
function fixture(extra: Partial<CompactionOptions> = {}, secrets: readonly string[] = [], transcript?: () => AgentMessage[]) {
  const directory = mkdtempSync(join(tmpdir(), "standard-compaction-"));
  const service = new CompactionService({ directory, objective: "Continuer et citer", contextWindow: 16000, thresholdTokens: 5000,
    reserveTokens: 2000, keepRecentTokens: 80, summaryTokens: 1000, maxSummaryChars: 1000, ...extra }, secrets, undefined, undefined, transcript);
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
      const input = summaryInput(request.context);
      assert.equal(input.previousSummary, cycle === 1 ? null : `SYNTHÈSE ${cycle - 1}`);
      assert.equal(request.maxTokens, 1000);
      return assistant([{ type: "text", text: `SYNTHÈSE ${cycle}` }]);
    });
    assert.equal(f.service.status().status, "published");
    assert.ok(messageGroups(view, () => ({ id: "test", digest: "0".repeat(64) })).every(group => group.closed));
    assert.equal(view[0], messages[0]); assert.equal(view[1], messages[1]);
    assert.deepEqual(view.slice(-3), messages.slice(-3));
    const text = JSON.stringify(view);
    assert.equal((text.match(/Current handoff summary/g) ?? []).length, 1);
    assert.ok(!text.includes(`DOCUMENT-${cycle}`));
    if (cycle > 1) assert.ok(!text.includes(`SYNTHÈSE ${cycle - 1}`));
    sizes.push(contextSize(view).utf16);
    assert.ok(contextSize(view).estimatedTokens <= f.service.ceiling);
    if (cycle === 1) firstRef = f.service.archive.list().find(row => row.kind === "message" && JSON.stringify(row.payload).includes("DOCUMENT-1"))!;
    assert.deepEqual(await f.service.transform(messages, undefined, summary), view);
  }
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < 20);
  assert.ok(JSON.stringify(f.service.archive.read(firstRef!).payload).includes("DOCUMENT-1"));
  const boundary = f.service.archive.list().find(row => row.kind === "boundary")!.payload as { options: { directory?: string } };
  assert.equal(boundary.options.directory, f.directory, "la trace de départ dit où est l'archive");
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
  for (const extra of [{ reserveTokens: 16000 }, { keepRecentTokens: 5000 }, { summaryTokens: 32769 }, { timeoutMs: 180001 }, { thresholdTokens: NaN }, { maxSummaryChars: 0 }]) {
    assert.throws(() => new CompactionService({ directory: join(f.directory, "invalid"), objective: "x", contextWindow: 16000, thresholdTokens: 5000, ...extra }));
  }
});

test("défauts 4096 tokens / 180 s ; reasoning seul tronqué ne remplace pas la synthèse", async t => {
  const directory = mkdtempSync(join(tmpdir(), "compaction-defaults-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = new CompactionService({ directory, objective: "Continuer", contextWindow: 16000,
    thresholdTokens: 5000, keepRecentTokens: 80, reserveTokens: 4096 });
  assert.equal(service.options.summaryTokens, 4096);
  assert.equal(service.options.timeoutMs, 180000);
  assert.equal(service.options.maxSummaryChars, 16384);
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

test("tout ce que l'agent a pu lire arrive entier au résumeur quand la place le permet", async t => {
  for (const length of [DEFAULT_DISPLAY_CHARS, 20_000]) {
    const f = fixture({ thresholdTokens: 1000 }); t.after(f.close);
    const output = "cell=cell-2 status=ok\n" + "x".repeat(length / 2) + "CODE-DU-MILIEU" + "y".repeat(length / 2);
    const messages = [...base(), ...batch("lecture", output), ...batch("recent", "Continue")];
    let seen = "";
    await f.service.transform(messages, undefined, async request => {
      seen = JSON.stringify(summaryInput(request.context).conversation);
      return assistant([{ type: "text", text: "Continuer." }]);
    });
    assert.match(seen, /CODE-DU-MILIEU/, `${length}`);
    assert.doesNotMatch(seen, /omission/);
  }
});

test("un lot qui ne tient pas seul est coupé, sans affirmer que l'agent l'a lu ou non", async t => {
  const f = fixture({ thresholdTokens: 1000 }); t.after(f.close);
  // Six sorties de 30 000 caractères : 45 000 jetons estimés pour une fenêtre de 16 000.
  // Un petit message précède : le résumer seul ne libérerait rien.
  const messages = [...base(), { role: "user", content: "Précision", timestamp: 1 } as AgentMessage, ...batch("lecture", "DEBUT" + "x".repeat(30_000) + "FIN", 6), ...batch("recent", "Continue")];
  await f.service.transform(messages, undefined, async request => {
    const rows = summaryInput(request.context).conversation.flat().filter((row: { role: string }) => row.role === "toolResult");
    assert.equal(rows.length, 6);
    for (const row of rows) { assert.match(row.head, /^DEBUT/); assert.match(row.tail, /FIN$/); assert.match(row.omission, /may have read it/); }
    return assistant([{ type: "text", text: "Continuer." }]);
  });
  assert.equal(f.service.status().status, "published");
});

test("l'entrée de la synthèse suit les jetons réels, pas l'estimation", async t => {
  const real = (value: unknown) => Math.ceil(JSON.stringify(value).length / 2.5);
  for (const recovery of [false, true]) {
    const f = fixture({ useProviderUsage: true, summaryTokens: 4096 }); t.after(f.close);
    const messages = [...base(), ...Array.from({ length: 9 }, (_, n) => batch(`lecture-${n}`, "x".repeat(4000))).flat(), ...batch("recent", "Continue")];
    if (!recovery) {
      const last = messages.at(-2) as AssistantMessage;
      last.usage = { ...last.usage, input: real(messages), output: 0 };
      f.service.agentCallEnded(last);
    }
    const needs: number[] = [];
    await f.service.transform(messages, undefined, async request => {
      needs.push(real(request.context.messages) + request.maxTokens!);
      return assistant([{ type: "text", text: "Continuer." }]);
    }, { recovery });
    assert.equal(f.service.status().status, "published");
    assert.ok(needs.every(need => need <= 16_000), `${recovery} ${needs}`);
  }
});

/** Texte dense : deux caractères par jeton, comme un tableau de nombres. */
const dense = (messages: readonly unknown[]) => Math.ceil(messages.map(message => {
  const { content } = message as AgentMessage;
  return typeof content === "string" ? content : content.map(block => block.type === "text" ? block.text : block.type === "toolCall" ? JSON.stringify(block.arguments) : "").join("");
}).join("").length / 2);
const small = { contextWindow: 24_000, thresholdTokens: undefined, reserveTokens: undefined, keepRecentTokens: undefined, summaryTokens: undefined,
  maxSummaryChars: undefined, useProviderUsage: true, percentages: {} };
/** Le fournisseur compte l'historique jusqu'à la dernière réponse de l'agent. */
function counted(service: CompactionService, messages: AgentMessage[]) {
  const at = messages.findLastIndex(message => message.role === "assistant"), last = messages[at] as AssistantMessage;
  last.usage = { ...last.usage, input: dense(service.resumeMessages(messages.slice(0, at))), output: dense([last]) };
  service.agentCallEnded(last);
}

test("texte dense : la vue rendue tient dans la fenêtre en jetons réels", async t => {
  // Un dernier lot moyen après un long passé, puis un gros lot.
  for (const [past, size, count] of [[18_000, 12_000, 3], [12_000, 32_000, 2]] as const) {
    const f = fixture(small); t.after(f.close);
    const messages = base();
    for (let n = 0; dense(messages) < past; n++) messages.push(...batch(`lecture-${n}`, "x".repeat(3000)));
    const last = batch("dernier", "x".repeat(size), count);
    messages.push(last[0]!); counted(f.service, messages); messages.push(...last.slice(1));
    const inputs: number[] = [];
    const view = await f.service.transform(messages, undefined, async request => {
      inputs.push(dense(request.context.messages));
      return assistant([{ type: "text", text: "- fait\n".repeat(800) }]);
    });
    assert.ok(inputs.length > 0 && inputs.every(input => input <= 24_000), `${size} × ${count} : ${inputs}`);
    assert.ok(dense(view) <= 24_000, `${size} × ${count} : vue de ${dense(view)} jetons`);
  }
});

test("une longue synthèse précédente qui prend toute la place n'empêche pas la suivante", async t => {
  const f = fixture(small); t.after(f.close);
  const messages = [...base(), ...batch("ancien", "x".repeat(60_000))];
  await f.service.transform(messages, undefined, async () => assistant([{ type: "text", text: "- fait\n".repeat(4000) }]), { recovery: true });
  const first = f.service.status().current;
  messages.push(...batch("gros", "x".repeat(30_000), 2), ...batch("recent", "Continue"));
  counted(f.service, messages);
  const inputs: number[] = [];
  await f.service.transform(messages, undefined, async request => {
    inputs.push(dense(request.context.messages));
    return assistant([{ type: "text", text: "Continuer." }]);
  });
  assert.equal(f.service.status().status, "published");
  assert.notDeepEqual(f.service.status().current, first);
  assert.ok(inputs.every(input => input <= 24_000), `${inputs}`);
});

test("un passage suivant sans rien à retirer, ou en échec, garde la synthèse déjà publiée", async t => {
  for (const failing of [false, true]) {
    const f = fixture({ ...small, contextWindow: 32_000 }); t.after(f.close);
    const messages = base();
    // Une demande protégée qui remplit la fenêtre à elle seule, ou un passé à résumer en deux fois.
    if (failing) for (let n = 0; n < 90; n++) messages.push(assistant([{ type: "text", text: "x".repeat(3800) }]));
    else messages.push(...batch("ancien", "x".repeat(4000)), { role: "user", content: "x".repeat(56_000), timestamp: 1 });
    messages.push(...batch("recent", "Continue"));
    counted(f.service, messages);
    let calls = 0;
    const view = await f.service.transform(messages, undefined, async () => ++calls === 1
      ? assistant([{ type: "text", text: "Continuer." }]) : assistant([], "error"));
    assert.ok(dense(view) < dense(messages) && dense(view) > f.service.ceiling, "un second passage est nécessaire");
    assert.equal(calls, failing ? 2 : 1);
    assert.equal(f.service.status().status, "published");
    // Un appel payé reste compté. Sinon, rien à signaler après une réussite.
    assert.equal(f.service.archive.list().filter(row => row.kind === "compaction_refused").length, failing ? 1 : 0);
  }
});

test("de longues demandes gardées laissent au résumeur la place de répondre", async t => {
  const f = fixture({ ...small, keeps: message => message.role === "user" }); t.after(f.close);
  const messages = base();
  for (let n = 0; n < 3; n++) messages.push({ role: "user", content: "w".repeat(8000), timestamp: n + 1 });
  // Texte ordinaire : quatre caractères par jeton, dans une fenêtre presque pleine.
  while (contextSize(messages).estimatedTokens < 22_000) messages.push(...batch(`lecture-${messages.length}`, "w".repeat(3600)));
  const last = messages.at(-2) as AssistantMessage;
  last.usage = { ...last.usage, input: contextSize(messages.slice(0, -2)).estimatedTokens, output: 20 };
  f.service.agentCallEnded(last);
  await f.service.transform(messages, undefined, async request => request.maxTokens! < 4096
    ? assistant([], "length") : assistant([{ type: "text", text: "Continuer." }]));
  assert.equal(f.service.status().status, "published", f.service.status().reason);
});

test("un secours vise assez bas pour un lot plus dense que la mesure", async t => {
  const f = fixture({ ...small, contextWindow: 32_000 }); t.after(f.close);
  // Prose à quatre caractères par jeton, puis un lot jamais mesuré à deux.
  const tokens = (messages: readonly unknown[]) => { const text = JSON.stringify(messages); return Math.ceil((text.length + (text.match(/x/g)?.length ?? 0)) / 4); };
  const messages = [...base(), ...batch("prose", "w".repeat(23_000)), ...batch("dense", "x".repeat(17_000), 4)];
  assert.ok(tokens(messages) > 32_000);
  const view = await f.service.transform(messages, undefined, summary, { recovery: true });
  assert.ok(tokens(view) <= 32_000, `vue de ${tokens(view)} jetons`);
});

test("un raisonnement non rejoué ne réduit pas la place de la conversation", async t => {
  const f = fixture(small); t.after(f.close);
  const messages = base();
  for (let n = 0; n < 20; n++) messages.push(...batch(`lecture-${n}`, "w".repeat(3600)));
  const last = messages.at(-2) as AssistantMessage;
  last.usage = { ...last.usage, input: contextSize(messages.slice(0, -2)).estimatedTokens, output: 12_000 };
  f.service.agentCallEnded(last);
  let calls = 0;
  await f.service.transform(messages, undefined, async () => { calls++; return assistant([{ type: "text", text: "Continuer." }]); });
  assert.equal(f.service.status().status, "published");
  assert.equal(calls, 1);
});

test("la taille annoncée après une synthèse suit la mesure, comme celle d'avant", async () => {
  const sizes: { before: number; after: number }[] = [];
  const service = new CompactionService({ objective: "Mission", ...small }, [], undefined, event => {
    if (event.type === "compaction_finished") sizes.push({ before: (event.before as { tokens: number }).tokens, after: (event.after as { tokens: number }).tokens });
  });
  const messages = base();
  for (let n = 0; dense(messages) < 21_000; n++) messages.push(...batch(`lecture-${n}`, "x".repeat(3000)));
  counted(service, messages);
  const view = await service.transform(messages, undefined, summary);
  assert.equal(sizes.length, 1);
  assert.ok(sizes[0]!.after >= dense(view) && sizes[0]!.after < sizes[0]!.before, `${JSON.stringify(sizes)} pour ${dense(view)}`);
});

test("un /compact reçu entre deux passages est une nouvelle demande : son refus se voit", async () => {
  const events: string[] = [];
  let asked = false;
  const service: CompactionService = new CompactionService({ objective: "Mission", ...small, contextWindow: 32_000 }, [], async () => {
    if (!asked) { asked = true; service.request("user", "garde les ports"); }
    return { names: [], omitted: 0 };
  }, event => { events.push(event.type); });
  const messages = [...base(), ...batch("ancien", "x".repeat(4000)), { role: "user", content: "x".repeat(56_000), timestamp: 1 } as AgentMessage, ...batch("recent", "Continue")];
  counted(service, messages);
  await service.transform(messages, undefined, summary);
  assert.equal(service.status().status, "refused");
  assert.equal(events.filter(type => type === "compaction_refused").length, 1);
});

test("vue résumeur : sortie outil bornée tête/queue, sans details dupliqué, archive et messages exacts", async t => {
  const f = fixture(); t.after(f.close);
  const output = 'HEAD-MARKER-' + '🧭'.repeat(20000) + '-MIDDLE-EXACT-8492-' + 'y'.repeat(30000) + '-TAIL-MARKER';
  const messages = [...base(), ...batch('dump', output), ...batch('recent', 'Continue')];
  const result = messages[3]!;
  assert.equal(result.role, 'toolResult');
  if (result.role !== 'toolResult') throw new Error();
  result.details = { stdout: output, stderr: '', id: 'cell-4', status: 'ok' };
  const exact = structuredClone(messages);
  const view = await f.service.transform(messages, undefined, async request => {
    const body = summaryInput(request.context);
    const text = JSON.stringify(body);
    assert.ok(text.length < 36_000, `summary input unexpectedly large: ${text.length}`);
    assert.ok(!text.includes('"details"'));
    assert.ok(!text.includes('"usage"'));
    assert.ok(!text.includes('MIDDLE-EXACT-8492'));
    assert.match(text, /HEAD-MARKER/); assert.match(text, /TAIL-MARKER/);
    const projected = body.conversation.flat().find((row: { role: string }) => row.role === 'toolResult');
    assert.ok(projected.omittedChars > 0);
    assert.ok(projected.head.length + projected.tail.length <= MAX_CELL_CHARS);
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
  const output = 'a'.repeat(MAX_CELL_CHARS / 2 - 10) + secret + 'z'.repeat(80000);
  const messages = [...base(), ...batch('secret', output), ...batch('recent', 'Continue')];
  let observed = false;
  await f.service.transform(messages, undefined, async request => {
    const body = summaryInput(request.context);
    const rows = body.conversation.flat();
    const captured = rows.map((row: { ref: { id: string; digest: string } }) =>
      (f.service.archive.read(row.ref).payload as { message: AgentMessage }).message);
    assert.equal(body.serialization.sourceSize.utf16, contextSize(captured).utf16);
    const result = rows.find((row: { role: string }) => row.role === 'toolResult');
    const source = f.service.archive.read(result.ref).payload as { message: { content: { text: string }[] } };
    const full = source.message.content[0]!.text;
    assert.equal(result.originalChars, full.length);
    assert.equal(result.omittedChars, full.length - result.head.length - result.tail.length);
    assert.equal(result.head, full.slice(0, MAX_CELL_CHARS / 2));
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

test("un appel interrompu ou en erreur ne fait pas perdre la mesure du contexte", async t => {
  for (const reason of ["aborted", "error"] as const) for (const input of [0, 4100]) {
    const measured = assistant([{ type: "text", text: "suite" }]);
    measured.usage.input = 4000 - measured.usage.output;
    const messages = [...base(), ...batch("old", "A".repeat(22000)), measured];
    const f = fixture({ useProviderUsage: true, percentages: { invite: 20, net: 30 } }, [], () => messages);
    t.after(f.close);
    const before = f.service.agentCallEnded(measured);
    assert.deepEqual([before.tokens, before.source], [4000, "usage"]);
    const cut = assistant([{ type: "text", text: "B".repeat(8000) }], reason);
    Object.assign(cut.usage, { input, output: 0 });
    messages.push(cut);
    // Pi ne rejoue pas ce texte partiel : ni la jauge ni la décision ne le comptent.
    assert.deepEqual(f.service.agentCallEnded(cut), before, `${reason}, ${input} jetons annoncés`);
    messages.push({ role: "user", content: "continue", timestamp: 1 });
    let summaries = 0;
    await f.service.transform(messages, undefined, async request => { summaries++; return summary(request); });
    assert.equal(summaries, 0, `${reason}, ${input} jetons annoncés`);
  }
});

test("une reprise n'archive son historique que si une synthèse part, sans bloquer le moteur", async t => {
  const saved = () => [...base(), ...Array.from({ length: 12 }, (_, i) => batch(`lot-${i}`, "x".repeat(1500))).flat()];
  const resumed = async () => {
    const f = fixture({ percentages: { invite: 20, net: 60 }, thresholdTokens: undefined }, [], () => messages);
    t.after(f.close);
    const messages = await f.service.restore(saved());
    messages.push({ role: "user", content: "suite", timestamp: 1 });
    f.service.observe({ type: "message", message: messages.at(-1) });
    const archived = () => f.service.archive.list().filter(row => row.kind === "message").length;
    const summaries: string[] = [];
    const run = (signal?: AbortSignal) => f.service.transform(messages, signal, async request => {
      summaries.push(JSON.stringify(request.context));
      return assistant([{ type: "text", text: "Passation courte." }]);
    });
    await run();
    assert.equal(archived(), 1, "seule la nouvelle demande est écrite pour un premier appel sous le filet");
    // Le reste du moteur passe entre deux écritures ; `during` y agit après `after` messages archivés.
    const append = f.service.archive.append.bind(f.service.archive);
    let since = 0, longest = 0, written = 0;
    f.service.archive.append = (kind, value) => {
      if (kind === "message") { written++; longest = Math.max(longest, ++since); }
      return append(kind, value);
    };
    return { ...f, run, messages, summaries, archived, longest: () => longest, written: () => written,
      async during(after: number, act: () => void) {
        for (let acted = false, idle = 0; idle < 200; idle++) {
          await new Promise(resolve => setImmediate(resolve));
          if (since) idle = 0;
          since = 0;
          if (!acted && written >= after) { acted = true; act(); }
        }
      } };
  };

  const read = await resumed();
  const page = await read.service.handle({ type: "compaction.sources", cursor: 0, limit: 3 }) as { sources: { ref: SourceRef; role: string }[]; next: number };
  assert.deepEqual([page.sources.map(source => source.role), page.next], [["user", "system", "user"], 3]);
  const [asking, system, first] = page.sources.map(source => (read.service.archive.read(source.ref).payload as { message: AgentMessage }).message);
  assert.deepEqual([asking, system, first], [read.messages.at(-1), ...read.messages.slice(0, 2)], "l'ordre de la liste ne change pas");
  assert.equal(read.archived(), 3, "seule la page lue est écrite");

  const asked = await resumed();
  asked.service.request("user", "ANCIENNE CONSIGNE");
  await Promise.all([asked.run(), asked.during(3, () => asked.service.request("user", "NOUVELLE CONSIGNE"))]);
  assert.equal(asked.archived(), asked.messages.length);
  assert.ok(asked.longest() <= 8, `${asked.longest()} écritures d'affilée`);
  assert.equal(asked.service.status().status, "published");
  assert.equal(asked.summaries.length, 1, "aucune synthèse payée pour la consigne remplacée");
  assert.match(asked.summaries[0]!, /NOUVELLE CONSIGNE/);

  const stopped = await resumed(), controller = new AbortController();
  stopped.service.request("user");
  await Promise.all([assert.rejects(stopped.run(controller.signal)), stopped.during(3, () => controller.abort())]);
  assert.ok(stopped.written() < stopped.messages.length, "l'arrêt n'attend pas la fin de l'archivage");
  assert.equal(stopped.summaries.length, 0);
});

test("une écriture d'archive refusée ne suspend la synthèse que tant qu'il manque un message", async t => {
  const f = fixture(); t.after(f.close);
  const messages = [...base(), ...batch("old", "X".repeat(21000)), ...batch("recent", "tail")];
  const write = f.service.archive.immutable;
  const full = () => { f.service.archive.immutable = () => { throw new Error("ENOSPC"); }; };
  let summaries = 0;
  const compact = async () => {
    f.service.request("user");
    await f.service.transform(messages, undefined, async request => { summaries++; return summary(request); });
    return [f.service.status().status, f.service.status().reason];
  };
  full();
  for (const message of messages) f.service.observe({ type: "message", message });
  assert.deepEqual(await compact(), ["refused", "archive_failed"]);
  assert.equal(summaries, 0, "aucune synthèse payée sans ses sources");
  f.service.archive.immutable = write;
  assert.deepEqual(await compact(), ["published", undefined]);
  // L'instantané des noms Python n'est qu'un complément : le perdre ne condamne pas la synthèse suivante.
  const named = new CompactionService({ ...f.service.options, directory: join(f.directory, "noms") }, [], async () => {
    named.archive.immutable = () => { throw new Error("ENOSPC"); };
    return { names: [], omitted: 0 };
  });
  const run = async () => { named.request("user"); await named.transform(messages, undefined, summary); named.archive.immutable = write; return named.status().status; };
  assert.equal(await run(), "published");
  messages.push(...batch("new", "Y".repeat(21000)), ...batch("last", "tail"));
  assert.equal(await run(), "published");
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

test("une synthèse trop longue est publiée raccourcie par lignes entières, le texte complet reste dans l'archive", async t => {
  const f = fixture(); t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  const lines = ["## Goal", "Port 48213", ...Array.from({ length: 60 }, (_, i) => `- [x] étape ${i} ${"m".repeat(20)}`), "## Critical Context", "- cache_iris_v4"];
  const view = await f.service.transform(messages, undefined, async request => {
    // Le modèle dépasse souvent la longueur demandée : la consigne vise la moitié du plafond.
    assert.match(JSON.stringify(request.context), /at most 500 characters/);
    return assistant([{ type: "text", text: lines.join("\n") }]);
  });
  assert.equal(f.service.status().status, "published");
  const published = (view.find(m => m.role === "user" && String(m.content).startsWith("[Current handoff summary")) as { content: string }).content;
  const [heading, ...body] = published.split("\n");
  assert.ok(body.join("\n").length <= 1000, String(body.join("\n").length));
  assert.deepEqual([body[0], body[1], body.at(-2), body.at(-1)], ["## Goal", "Port 48213", "## Critical Context", "- cache_iris_v4"]);
  assert.equal(body.filter(line => !lines.includes(line)).length, 1);
  assert.match(published, /\n\[.*omitted.*archive.*\]\n/);
  const ref = JSON.parse(/archive (\{.*?\})\]/.exec(heading!)![1]!);
  assert.equal((f.service.archive.read(ref).payload as { summary: string }).summary, lines.join("\n"));
});

test("une synthèse lente mais vivante est publiée", async t => {
  const f = fixture(); t.after(f.close);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  await f.service.transform(messages, undefined, async request => {
    t.mock.timers.tick(150_000);
    request.signal.throwIfAborted();
    return summary(request);
  });
  assert.equal(f.service.status().status, "published");
});

test("en session interactive, le raisonnement du modèle ne prend pas la place de la synthèse", async t => {
  const f = fixture({ summaryTokens: undefined, percentages: {}, contextWindow: 100000, reserveTokens: undefined, thresholdTokens: undefined });
  t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  const budgets: number[] = [];
  const reasoner: Summarize = async request => {
    budgets.push(request.maxTokens);
    return request.maxTokens > 4097 + 2500 ? summary(request) : assistant([], "length");
  };
  f.service.request("user");
  await f.service.transform(messages, undefined, reasoner);
  assert.equal(f.service.status().status, "published");
  // Le budget reste borné par le modèle courant.
  messages.push(...batch("next", "B".repeat(22000)), ...batch("last", "ok"));
  f.service.request("user");
  await f.service.transform(messages, undefined, reasoner, { model: { ...model, maxTokens: 7000 } });
  assert.deepEqual(budgets, [32768, 7000]);
});

test("près de la fenêtre pleine, la synthèse demande au plus la moitié de la place estimée", async t => {
  const f = fixture({ contextWindow: 16000, thresholdTokens: 8000, summaryTokens: 9000, maxSummaryChars: 2000 }); t.after(f.close);
  const messages = [...base()];
  for (let i = 0; i < 20; i++) messages.push(...batch(`lot-${i}`, "A".repeat(1900)));
  let budget = 0, input = 0;
  await f.service.transform(messages, undefined, async request => {
    budget = request.maxTokens;
    input = contextSize(request.context.messages).estimatedTokens;
    return summary(request);
  });
  assert.equal(f.service.status().status, "published");
  assert.ok(input > 7000, String(input));
  assert.equal(budget, Math.ceil((16000 - input) / 2));
});

const longSummary = ["## Goal", ...Array.from({ length: 60 }, (_, i) => i === 30 ? "- port 48213" : `- [x] étape ${i} ${"m".repeat(20)}`), "- fin"].join("\n");

test("la synthèse suivante repart du texte complet d'une synthèse raccourcie, aussi après une reprise", async t => {
  const f = fixture(); t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  const view = await f.service.transform(messages, undefined, async () => assistant([{ type: "text", text: longSummary }]));
  assert.doesNotMatch(JSON.stringify(view), /48213/);
  const directory = mkdtempSync(join(tmpdir(), "compaction-reprise-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const resume = async (archives: (typeof f.service.archive)[]) => {
    const service = new CompactionService({ ...f.service.options, directory: join(directory, String(archives.length)) }, [], undefined, undefined, undefined, archives);
    return { service, messages: await service.restore(structuredClone(view)), expected: archives.length ? longSummary : /Middle of this summary omitted/ };
  };
  for (const { service, messages: history, expected } of [await resume([f.service.archive]), await resume([]), { service: f.service, messages, expected: longSummary }]) {
    const more = [...history, ...batch("next", "B".repeat(22000)), ...batch("last", "ok")];
    service.request("user");
    await service.transform(more, undefined, async request => {
      const { previousSummary } = summaryInput(request.context);
      if (typeof expected === "string") assert.equal(previousSummary, expected); else assert.match(previousSummary!, expected);
      return summary(request);
    });
    assert.equal(service.status().status, "published");
  }
});

test("un passé plus grand que la fenêtre est résumé en commençant par le plus ancien, en autant d’appels qu’il faut", async t => {
  for (const [turns, recovery, count, repeated] of [[4, true, 36, false], [1, true, 36, false], [4, false, 36, false], [4, false, 90, true], [4, true, 90, true]] as const) {
    const f = fixture({ percentages: {}, contextWindow: 32000, thresholdTokens: undefined, reserveTokens: undefined, summaryTokens: undefined, maxSummaryChars: undefined });
    t.after(f.close);
    const messages = base();
    for (let i = 0; i < count; i++) {
      if (i % Math.floor(count / turns) === 1) messages.push({ role: "user", content: `TOUR ${i}`, timestamp: 1 });
      messages.push(assistant([{ type: "text", text: `REPONSE-${i}. ${"p".repeat(3800)}` }]));
    }
    messages.push(...batch("fin", "ok"));
    assert.ok(contextSize(messages).estimatedTokens > 32000);
    let calls = 0, input = "";
    if (!recovery) f.service.request("user", "garde les ports");
    const view = await f.service.transform(messages, undefined, async request => { calls++; input += JSON.stringify(request.context);
      if (!recovery) assert.equal(summaryInput(request.context).agentInstructions, "garde les ports");
      return summary(request); }, { recovery });
    assert.equal(f.service.status().status, "published", String(f.service.status().reason));
    assert.equal(calls > 1, repeated, String(calls));
    assert.ok(contextSize(view).estimatedTokens <= f.service.ceiling);
    // Chaque réponse est soit résumée, soit encore visible.
    for (let i = 0; i < count; i++) assert.notEqual(input.includes(`REPONSE-${i}.`), JSON.stringify(view).includes(`REPONSE-${i}.`), `réponse ${i}`);
    assert.match(input, /REPONSE-0\./);
  }
});

test("une synthèse qui dépasserait le filet est raccourcie davantage", async t => {
  const f = fixture({ thresholdTokens: 1500, maxSummaryChars: 16384 }); t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  const text = Array.from({ length: 200 }, (_, i) => `- [x] étape ${i} ${"m".repeat(50)}`).join("\n");
  const view = await f.service.transform(messages, undefined, async () => assistant([{ type: "text", text }]));
  assert.equal(f.service.status().status, "published");
  assert.ok(contextSize(view).estimatedTokens <= f.service.ceiling);
  assert.match(JSON.stringify(view), /étape 0 .*omitted/);
});

test("sans dossier, l'archive reste en mémoire et la synthèse n'y renvoie pas", async () => {
  const service = new CompactionService({ objective: "Mission", contextWindow: 16000, percentages: {}, useProviderUsage: true, maxSummaryChars: 1000 });
  const correction: AgentMessage = { role: "user", content: "CORRECTION EXACTE", timestamp: 1 };
  const kept = new CompactionService({ objective: "Mission", contextWindow: 16000, percentages: {}, maxSummaryChars: 1000, keeps: message => message === correction });
  const messages = [...base(), correction, ...batch("old", "A".repeat(60000)), { role: "user", content: "Suite", timestamp: 2 } as AgentMessage, ...batch("recent", "ok")];
  const long = Array.from({ length: 60 }, (_, i) => `- étape ${i} ${"m".repeat(50)}`).join("\n");
  let prompt = "";
  for (const current of [service, kept]) {
    const view = JSON.stringify(await current.transform(messages, undefined, async request => {
      prompt = JSON.stringify(request.context);
      return assistant([{ type: "text", text: long }]);
    }));
    assert.equal(current.status().status, "published");
    assert.match(view, /\[Current handoff summary compact-1\]\\n- étape 0 .*\[Middle of this summary omitted\.\]/);
    assert.doesNotMatch(view, /archive/);
    assert.match(prompt, /Omit archive references because the agent cannot read them/);
    assert.equal(view.includes("CORRECTION EXACTE"), current === kept);
    // La synthèse suivante repart du texte complet, relu en mémoire.
    const first = current.archive.list().find(row => row.kind === "summary")!;
    assert.equal((current.archive.read(first).payload as { summary: string }).summary, long);
    assert.throws(() => current.archive.read({ ...first, digest: "0".repeat(64) }), /Source not found/);
  }
  service.agentCallEnded({ ...assistant([{ type: "text", text: "plein" }]), usage: { ...assistant([]).usage, input: 15900 } });
  assert.equal(service.notice(), undefined, "l'invitation cite une façade que l'enfant n'a pas");
});

test("une longue dernière ligne ne fait pas perdre le début de la synthèse", async t => {
  const f = fixture(); t.after(f.close);
  const messages = [...base(), ...batch("old", "A".repeat(22000)), ...batch("recent", "ok")];
  const view = await f.service.transform(messages, undefined, async () => assistant([{ type: "text", text: `## Goal\nPort 48213\n${"z".repeat(3000)}` }]));
  assert.equal(f.service.status().status, "published");
  assert.match(JSON.stringify(view), /Port 48213\\n\[Middle/);
});

test("les passages successifs laissent un appel à l'agent", async t => {
  const f = fixture({ percentages: {}, contextWindow: 32000, thresholdTokens: undefined, reserveTokens: undefined }); t.after(f.close);
  const messages = base();
  for (let i = 0; i < 90; i++) messages.push(assistant([{ type: "text", text: "p".repeat(3800) }]));
  for (const [remainingCalls, expected] of [[2, 1], [3, 2]] as const) {
    let calls = 0;
    f.service.request("user");
    await f.service.transform(messages, undefined, async request => { calls++; return summary(request); }, { remainingCalls });
    assert.equal(calls, expected);
    assert.equal(f.service.status().status, "published");
  }
});
