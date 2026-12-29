import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { sessionEntries, sessionMap } from "../src/advisor.ts";
import { localKernel } from "../src/infra/local-kernel.ts";
import { agentInstructions } from "../src/agent-instructions.ts";
import { createModelAccess, DEFAULT_ADVISOR_MODEL } from "../src/models.ts";
import type { KernelLauncher } from "../src/ports/kernel.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { loadResume } from "../src/session-resume.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only-go" }, { usage: { fetch: async () => new Response(null, { status: 503 }) } });
const executor = "opencode-go/deepseek-v4.1-flash", other = "openai/gpt-6.2-sol";
let seq = 0;

type Step = { code: string; thinking?: string; text?: string; yieldMs?: number; failed?: boolean } | { text: string };
function reply(model: Parameters<StreamFn>[0], step: Step) {
  const stream = createAssistantMessageEventStream();
  const code = "code" in step ? step.code : undefined;
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: [
      ...("thinking" in step && step.thinking ? [{ type: "thinking" as const, thinking: step.thinking }] : []),
      ...(step.text ? [{ type: "text" as const, text: step.text }] : []),
      ...(code ? [{ type: "toolCall" as const, id: "a" + ++seq, name: "python_repl",
        arguments: { code, ...("yieldMs" in step ? { yield_time_ms: step.yieldMs } : {}) } }] : []),
    ],
    stopReason: "failed" in step && step.failed ? "error" : code ? "toolUse" : "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  queueMicrotask(() => {
    if (message.stopReason === "error") stream.push({ type: "error", error: message, reason: "error" });
    else stream.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
    stream.end();
  });
  return stream;
}
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "octave-advise-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const textOf = (message: Message | undefined) => typeof message?.content === "string" ? message.content
  : (message?.content ?? []).map(block => block.type === "text" ? block.text : "").join("");
/** Sorties des cellules d'un agent, dans l'ordre ; une cellule en erreur fait échouer le test. */
const outputs = (messages: Message[]) => messages.flatMap(m => {
  if (m.role !== "toolResult") return [];
  assert.equal(m.isError, false, textOf(m));
  return [textOf(m)];
});

type Call = { model: string; system: string; messages: Message[] };
/** Chaque agent suit son scénario, choisi par son modèle et sa mission. Le dernier pas se répète. */
function script(steps: (call: Call) => Step[], calls: Call[] = []): StreamFn {
  return (model, context) => {
    const messages = context.messages as Message[];
    const call = { model: `${model.provider}/${model.id}`, system: textOf(messages.find(m => m.role === "system") as Message | undefined) || String((context as { systemPrompt?: string }).systemPrompt ?? ""), messages: structuredClone(messages) };
    calls.push(call);
    const list = steps(call), turn = messages.filter(m => m.role === "assistant").length;
    return reply(model, list[Math.min(turn, list.length - 1)]!);
  };
}
async function start(t: TestContext, stream: StreamFn, options: SessionOptions = {}) {
  const session = await AgentSession.start({ ...catalog, stream }, executor, undefined, { cwd: folder(t), ...options });
  t.after(() => session.close());
  return session;
}

test("advise lance l'advisor par défaut avec toute la session de l'appelant et rend son conseil en texte", { timeout: 30000 }, async t => {
  const calls: Call[] = [], traces: Record<string, unknown>[] = [];
  const session = await start(t, script(call => call.model === DEFAULT_ADVISOR_MODEL ? [
    { code: `cell = next(e for e in session if e.kind == 'cell' and 'range(2000)' in e.code)
assert len(cell.stdout) > 6000 and 'ligne 1000\\n' in cell.stdout, len(cell.stdout)
assert cell.status == 'ok' and cell.id.startswith('cell-') and not cell.truncated
running = session[-1]
assert running.kind == 'cell' and running.status == 'running' and 'await advise' in running.code, running
assert 'avant le conseil' in running.stdout, running
assert [e.n for e in session] == list(range(len(session)))
assert session[0].kind == 'user' and session[0].text == 'Corrige le parseur', session[0]
assert any(e.kind == 'agent' and e.text == 'Je lis les données.' for e in session)
everything = repr(session)
assert 'secret-de-test-123' not in everything, 'secret'
assert 'raisonnement privé' not in everything, 'thinking'
assert 'advise' not in globals()
print('lu')` },
    { text: "Écris d'abord un test qui échoue." },
  ] : [
    { thinking: "raisonnement privé", text: "Je lis les données.", code: "for i in range(2000): print('ligne', i)\ncle = 'secret-de-test-123'" },
    { code: "print('avant le conseil')\nadvice = await advise('Par où commencer ?')\nassert advice == \"Écris d'abord un test qui échoue.\", advice\nprint(advice)" },
    { text: "fini" },
  ], calls), { secrets: ["secret-de-test-123"], onTrace: event => traces.push(event) });
  await session.run("Corrige le parseur");

  assert.equal(DEFAULT_ADVISOR_MODEL, "openai/gpt-6.3-astra");
  const advisor = calls.filter(call => call.model === DEFAULT_ADVISOR_MODEL);
  outputs(advisor.at(-1)!.messages);
  assert.match(outputs(calls.at(-1)!.messages).at(-1)!, /Écris d'abord un test/);
  const mission = textOf(advisor[0]!.messages.find(m => m.role === "user"));
  assert.match(mission, /Par où commencer \?/);
  assert.match(mission, /Corrige le parseur/);
  assert.match(mission, /\[2\] cell cell-\d+ · ok/);
  assert.doesNotMatch(mission, /ligne 1000|raisonnement privé|secret-de-test-123/, "la carte ne contient ni sorties, ni raisonnement, ni secret");
  assert.match(advisor[0]!.system, /You are the advisor/);
  assert.match(calls[0]!.system, /await advise\(/);
  assert.match(calls[0]!.system, /openai\/gpt-6\.3-astra/);
  const admitted = traces.find(event => event.type === "child_admitted")!;
  assert.deepEqual([admitted.kind, admitted.name, admitted.model, admitted.objective], ["advisor", "advisor", DEFAULT_ADVISOR_MODEL, "Par où commencer ?"]);
});

/** L'advisor imprime ce qu'il lit de chaque cellule ; `read` rend cette sortie. */
const PROBE = "print([(e.id, e.status, e.code.split(chr(10))[0], e.stdout) for e in session if e.kind == 'cell'])";
function probing(steps: Step[], calls: Call[]) {
  const stream = script(call => /You are the advisor/.test(call.system) ? [{ code: PROBE }, { text: "conseil" }] : steps, calls);
  const read = () => outputs(calls.findLast(call => /You are the advisor/.test(call.system))!.messages).at(-1)!;
  return { stream, read };
}

test("un appel coupé par une erreur du fournisseur n'usurpe pas la cellule qui demande conseil", { timeout: 30000 }, async t => {
  const calls: Call[] = [];
  const { stream, read } = probing([{ code: "import shutil; shutil.rmtree('PARTIEL", failed: true },
    { code: "print('avant le conseil')\nawait advise('Que faire ?')" }, { text: "fini" }], calls);
  const session = await start(t, stream, { modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 0 } });
  await assert.rejects(session.runTurn("Tour 1"));
  await session.runTurn("Tour 2");
  assert.doesNotMatch(read(), /PARTIEL/, "un appel jamais exécuté ne figure pas dans la session");
  assert.match(read(), /\('cell-2', 'running', "print\('avant le conseil'\)", 'avant le conseil\\n'\)/);
});

test("un conseil demandé en arrière-plan attribue sa sortie à chaque cellule en cours", { timeout: 30000 }, async t => {
  const calls: Call[] = [];
  const { stream, read } = probing([
    { code: "print('fond')\nimport asyncio\nawait asyncio.sleep(1)\nawait advise('Que faire ?')\nprint('fond fini')", yieldMs: 100 },
    { code: "print('premier plan')\nawait asyncio.sleep(3)" }, { text: "fini" }], calls);
  const session = await start(t, stream);
  await session.runTurn("Avance");
  assert.match(read(), /\('cell-2', 'running', "print\('fond'\)", 'fond\\n'\), \('cell-3', 'running', "print\('premier plan'\)", 'premier plan\\n'\)/);
});

test("annuler advise dès son lancement arrête aussi l'advisor et efface la copie", { timeout: 30000 }, async t => {
  const calls: Call[] = [], directories: string[] = [];
  const launcher: KernelLauncher = { sandbox: "essai", delegation: "same-workspace", start(launch) {
    if (launch.snapshot) directories.push(launch.snapshot);
    return localKernel.start(launch);
  } };
  const session = await start(t, script(call => /You are the advisor/.test(call.system) ? [{ code: "import asyncio\nawait asyncio.sleep(60)" }] : [{ code: `import asyncio
for delay in (0, 0.001, 0.3):
    asking = asyncio.create_task(advise('Que faire ?'))
    await asyncio.sleep(delay)
    asking.cancel()
    try:
        await asking
    except asyncio.CancelledError:
        pass
asking = asyncio.create_task(advise('Que faire ?'))
await asyncio.sleep(0)
asking.cancel()
await asyncio.sleep(0)
asking.cancel()
await asyncio.gather(asking, return_exceptions=True)
await asyncio.sleep(1)
print([child.status for child in await task.list()])` }, { text: "fini" }], calls), { childKernel: launcher });
  await session.run("Avance");
  const statuses = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.doesNotMatch(statuses, /running/);
  assert.match(statuses, /cancelled/);
  assert.ok(directories.every(directory => !existsSync(directory)));
});

test("une annulation pendant un refus ne laisse aucune trace d'erreur", { timeout: 30000 }, async t => {
  const calls: Call[] = [];
  const session = await start(t, script(() => [{ code: `import asyncio
asking = asyncio.create_task(advise('Que faire ?'))
await asyncio.sleep(0)
asking.cancel()
print([type(error).__name__ for error in await asyncio.gather(asking, return_exceptions=True)])` }, { text: "fini" }], calls), { advisor: "off" });
  await session.run("Avance");
  const shown = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(shown, /\['CancelledError'\]/);
  assert.doesNotMatch(shown, /Traceback|\[stderr\]/);
});

test("interrompre le tour ou fermer la session arrête l'advisor et efface la copie", { timeout: 40000 }, async t => {
  for (const stop of [(session: AgentSession) => session.interrupt(), (session: AgentSession) => session.close()]) {
    const directories: string[] = [];
    let launched = () => {};
    const advising = new Promise<void>(resolve => { launched = resolve; });
    const launcher: KernelLauncher = { sandbox: "essai", delegation: "same-workspace", start(launch) {
      if (launch.snapshot) { directories.push(launch.snapshot); launched(); }
      return localKernel.start(launch);
    } };
    const session = await start(t, script(call => /You are the advisor/.test(call.system) ? [{ code: "import asyncio\nawait asyncio.sleep(60)" }]
      : [{ code: "await advise('Que faire ?')" }, { text: "fini" }]), { childKernel: launcher });
    const turn = session.runTurn("Avance").catch(() => undefined);
    await advising;
    await stop(session);
    await turn;
    await session.close();
    assert.equal(directories.length, 1);
    assert.equal(existsSync(directories[0]!), false);
  }
});

test("la session distingue les appels au même identifiant et l'état d'une cellule dont la capture est perdue", () => {
  const assistant = (code: string) => ({ role: "assistant", content: [{ type: "toolCall", id: "call_0", name: "python_repl", arguments: { code } }], stopReason: "toolUse" });
  const result = (id: string, status: string, text: string) => ({ role: "toolResult", toolCallId: "call_0", toolName: "python_repl", content: [{ type: "text", text }], isError: false, details: { id, status } });
  const messages = [{ role: "user", content: "Demande" }, assistant("un"), result("cell-2", "running", "sortie un"), assistant("deux"), result("cell-3", "ok", "sortie deux"), assistant("trois")] as unknown as AgentMessage[];
  const entries = sessionEntries(messages, { of: () => "cell-4", capture: id => id === "cell-4" ? { id, status: "running", stdout: "en cours", stderr: "", result: "", truncated: false } : undefined });
  assert.deepEqual(entries.slice(1).map(entry => entry.kind === "cell" && [entry.id, entry.code, entry.status, entry.stdout, entry.truncated]), [
    ["cell-2", "un", "running when last seen", "sortie un", true], ["cell-3", "deux", "ok", "sortie deux", true], ["cell-4", "trois", "running", "en cours", false]]);
});

test("un worker fait lire sa propre session à son advisor, qui ne peut pas consulter à son tour", { timeout: 30000 }, async t => {
  const calls: Call[] = [];
  const session = await start(t, script(call => {
    if (/You are the advisor/.test(call.system)) return [{ code: `print([getattr(e, 'text', None) or e.code for e in session])
from rlm import host_request
try:
    await host_request('task.advise', {'question': 'Et toi ?'})
except RuntimeError as error:
    print('refus :', error)` }, { text: outputs(call.messages).at(-1) ?? "" }];
    if (textOf(call.messages.find(m => m.role === "user")) === "mission-worker") return [{ code: "await task.finish(dict(status='done', artifact=await advise('Que faire ?'), checks=[], remaining=[]))" }];
    return [{ code: "secret_du_principal = 1\nprint((await task.run('mission-worker')).artifact)" }, { text: "fini" }];
  }, calls));
  await session.run("Demande du principal");
  const shown = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(shown, /mission-worker/);
  assert.match(shown, /refus : /);
  assert.doesNotMatch(shown, /secret_du_principal/, "l'advisor d'un worker ne lit pas la session du principal");
});

test("spawn refuse un advisor que le worker ne pourrait pas consulter", { timeout: 30000 }, async t => {
  const calls: Call[] = [];
  const session = await start(t, script(() => [{ code: `try:
    await task.spawn('mission', advisor=${JSON.stringify(other)})
except RuntimeError as error:
    print('refus :', error)` }, { text: "fini" }], calls), { maxDepth: 1 });
  await session.run("Avance");
  assert.match(outputs(calls.at(-1)!.messages).at(-1)!, /refus : .*cannot delegate/);
  assert.match(calls[0]!.system, /await advise\(/);
  assert.doesNotMatch(calls[0]!.system, /inherit your advisor/, "aucun worker ne peut consulter à cette profondeur");
});

test("après un compactage, la session garde les messages d'origine et une seule synthèse, sans l'avis sur les variables", { timeout: 30000 }, async t => {
  const calls: Call[] = [], directory = folder(t);
  const steps = script(call => /You are the advisor/.test(call.system)
    ? [{ code: "print([(e.kind, (getattr(e, 'text', None) or e.code)[:60], len(getattr(e, 'stdout', ''))) for e in session])" }, { text: "conseil" }]
    : [{ code: "print('D' * 22000)" }, { code: "print(await compaction.compact())" }, { code: "print(await advise('Et maintenant ?'))" }, { text: "fini" }], calls);
  const session = await start(t, (model, context, options) => options?.sessionId?.endsWith(":compaction") ? reply(model, { text: "SYNTHESE" }) : steps(model, context, options),
    { replDisplayChars: 32_768, compaction: { directory, objective: "essai", thresholdTokens: 9_000, keepRecentTokens: 150, summaryTokens: 1_000, maxSummaryChars: 1_000 } });
  await session.runTurn("Demande initiale");
  const seen = outputs(calls.findLast(call => /You are the advisor/.test(call.system))!.messages).at(-1)!;
  assert.match(seen, /\[\('user', 'Demande initiale', 0\), \('summary', '[^']*Current handoff summary/);
  assert.match(seen, /22001/, "la sortie d'origine reste lisible");
  assert.equal(seen.match(/'summary'/g)?.length, 1);
  assert.doesNotMatch(seen, /python-state/);
});

test("l'agent trouve advise par discover, help et print(task), et seulement quand il peut consulter", { timeout: 40000 }, async t => {
  const calls: Call[] = [];
  const probe = `import contextlib, io
buffer = io.StringIO()
with contextlib.redirect_stdout(buffer):
    help(advise)
print(dict(advise=repr(advise), task='await advise(' in repr(task), help='Start the advisor on a frozen copy' in buffer.getvalue(),
           exact=[card['name'] for card in discover('advise')], family='advise' in discover()))`;
  const leaf = "print(dict(name='advise' in globals(), task='advise' in repr(task), exact=discover('advise')))";
  const session = await start(t, script(call => {
    const mission = textOf(call.messages.find(m => m.role === "user"));
    if (/You are the advisor/.test(call.system)) return [{ code: leaf }, { text: outputs(call.messages).at(-1) ?? "" }];
    if (mission === "mission-worker") return [{ code: probe }, { text: outputs(call.messages).at(-1) ?? "" }];
    return [{ code: probe }, { text: "tour 1" }, { code: probe }, { text: "tour 2" },
      { code: "print((await task.run('mission-worker')).answer_text)\nprint(await advise('Que vois-tu ?'))" }, { text: "tour 3" }];
  }, calls), { discovery: true });
  const shown = () => outputs(calls.at(-1)!.messages).at(-1)!;
  await session.runTurn("Tour 1");
  const available = (model: string) => new RegExp(`'advise': "advise — get advice from your advisor, ${model.replaceAll(".", "\\.")}[^]*'task': True, 'help': True, 'exact': \\['advise'\\], 'family': True`);
  assert.match(shown(), available(DEFAULT_ADVISOR_MODEL));
  session.configure({ advisor: "off" });
  await session.runTurn("Tour 2");
  assert.match(shown(), /'advise': 'advise unavailable[^]*'task': False, 'help': True, 'exact': \[\], 'family': False/);
  session.configure({ advisor: other });
  await session.runTurn("Tour 3");
  assert.match(shown(), available(other), "un worker qui peut déléguer voit l'advisor hérité");
  assert.match(shown(), /'name': False, 'task': False, 'exact': \[\]/, "un advisor ne trouve pas advise");
  assert.match(calls[0]!.system, /print\(advise\)/);
});

test("un agent qui délègue connaît son modèle, son tarif et ceux de son advisor", { timeout: 40000 }, async t => {
  const calls: Call[] = [], sol = "openai/gpt-6.2-sol", astra = "openai/gpt-6.3-astra", free = "opencode-go/sans-tarif";
  const card = { [sol]: "openai/gpt-6.2-sol (GPT-6.2 Sol, $2 input and $10 output per million tokens)",
    [astra]: "openai/gpt-6.3-astra (GPT-6.3 Astra, $8 input and $40 output per million tokens)" };
  const unpriced = { ...catalog.resolve(executor), id: "sans-tarif", name: "Sans tarif", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const stream = script(call => {
    const mission = textOf(call.messages.find(m => m.role === "user"));
    if (/^mission-/.test(mission)) return [{ code: mission === "mission-manager" ? "print((await task.run('mission-feuille')).answer_text)" : "1" }, { text: "fait" }];
    return [{ code: "await task.run('mission-manager', model='openai/gpt-6.2-sol')" }, { text: "tour 1" }, { text: "tour 2" }, { text: "tour 3" }];
  }, calls);
  const session = await AgentSession.start({ ...catalog, stream, resolve: (selector, options) => selector === free ? unpriced : catalog.resolve(selector, options) },
    sol, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  await session.runTurn("Tour 1");
  const system = (mission: string) => calls.find(call => textOf(call.messages.find(m => m.role === "user")) === mission)!.system;
  for (const prompt of [calls[0]!.system, system("mission-manager")]) {
    assert.ok(prompt.includes(`You run on ${card[sol]}.`));
    assert.ok(prompt.includes(`asks your advisor, ${card[astra]},`));
    assert.doesNotMatch(prompt, /same model as you/, "l'advisor est un autre modèle");
    assert.doesNotMatch(prompt, /meant to be stronger/, "la consigne ne promet pas un advisor plus fort");
    assert.match(prompt, /If its model is stronger than yours, bring it the judgment you trust least/);
    assert.match(prompt, /Omit model= to keep automatic selection/, "connaître son niveau ne pousse pas à contourner le routage");
  }
  assert.doesNotMatch(system("mission-feuille"), /You run on/, "une feuille ne choisit pas à qui confier le travail");

  session.configure({ model: astra });
  await session.runTurn("Tour 2");
  assert.ok(calls.at(-1)!.system.includes(`You run on ${card[astra]}.`), "la consigne suit le changement de modèle");
  assert.match(calls.at(-1)!.system, /It runs on the same model as you/);
  assert.doesNotMatch(calls.at(-1)!.system, /If its model is stronger than yours/);

  session.configure({ model: free, advisor: "off" });
  await session.runTurn("Tour 3");
  assert.ok(calls.at(-1)!.system.includes("You run on opencode-go/sans-tarif (Sans tarif)."), "un tarif nul ou inconnu n'est pas annoncé");
  assert.doesNotMatch(calls.at(-1)!.system, /your advisor,|judgment you trust least/, "sans advisor, la consigne n'invite pas à consulter un autre modèle");
});

test("l'advisor est le même modèle que l'agent, même par un autre fournisseur", () => {
  const prompt = (model: string, advisor: string) => agentInstructions("main", { displayChars: 4096, completion: true, reminders: false,
    model: { selector: model, name: "Agent" }, advisor: { selector: advisor, name: "Advisor" } });
  for (const model of ["openai/gpt-6.3-astra", "openai-codex/gpt-6.3-astra", "openrouter/openai/gpt-6.3-astra"]) assert.match(prompt(model, "openai/gpt-6.3-astra"), /runs on the same model as you/, model);
  assert.doesNotMatch(prompt("openai/gpt-6.2-astra", "openai/gpt-6.3-astra"), /runs on the same model as you/);
});

test("task.models donne le tarif des modèles, ou None quand il est inconnu", { timeout: 30000 }, async t => {
  const calls: Call[] = [], unpriced = { ...catalog.resolve(executor), id: "sans-tarif", name: "Sans tarif", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const stream = script(() => [{ code: `astra = (await task.models(query='gpt-6.3-astra', limit=1))[0]
assert (astra.usd_per_million.input, astra.usd_per_million.output) == (8, 40), astra
assert (await task.models(query='sans-tarif'))[0].usd_per_million is None` }, { text: "fini" }], calls);
  const session = await AgentSession.start({ ...catalog, stream, list: options => [...catalog.list(options), unpriced] }, executor, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  await session.runTurn("Compare");
  outputs(calls.at(-1)!.messages);
});

test("changer d'advisor pendant qu'une cellule occupe le kernel ne retient pas l'agent", { timeout: 40000 }, async t => {
  const calls: Call[] = [], busy: boolean[] = [];
  const stream = script(() => [{ code: "import time\ntime.sleep(4)", yieldMs: 0 }, { text: "tour 1" }, { text: "tour 2" },
    { code: "1" }, { code: "print(advise)" }, { text: "tour 3" }], calls);
  const session: AgentSession = await start(t, (...args) => { busy.push(session.runtime.hasBackground); return stream(...args); });
  await session.runTurn("Tour 1");
  session.configure({ advisor: other });
  await session.runTurn("Tour 2");
  assert.equal(busy[2], true, "l'appel part pendant que la cellule tourne encore");
  assert.ok(calls[2]!.system.includes(other), "la consigne suit déjà le réglage");
  await session.runTurn("Tour 3");
  assert.match(outputs(calls.at(-1)!.messages).at(-1)!, new RegExp(other), "print(advise) suit dès que le kernel est libre");
});

test("/advisor atteint print(advise) même si une cellule asynchrone tourne en arrière-plan", { timeout: 40000 }, async t => {
  const calls: Call[] = [];
  const session = await start(t, script(() => [{ code: "import asyncio\nwhile True: await asyncio.sleep(0.05)", yieldMs: 0 }, { text: "tour 1" },
    { code: "print(advise)" }, { text: "tour 2" }], calls));
  await session.runTurn("Tour 1");
  session.configure({ advisor: "off" });
  await session.runTurn("Tour 2");
  assert.equal(session.runtime.hasBackground, true);
  assert.match(outputs(calls.at(-1)!.messages).at(-1)!, /advise unavailable/);
});

test("revenir au réglage précédent pendant un calcul remet les rappels Python à jour", { timeout: 40000 }, async t => {
  const calls: Call[] = [], vision = "openai/gpt-6.2-sol", blind = "opencode-go/texte-seul";
  const text = { ...catalog.resolve(executor), id: "texte-seul", input: ["text" as const] };
  const stream = script(() => [{ code: "import time\ntime.sleep(3)", yieldMs: 0 }, { text: "tour 1" }, { text: "tour 2" }, { text: "tour 3" },
    { code: "print(advise)\nprint(repl)" }, { text: "tour 4" }], calls);
  const session = await AgentSession.start({ ...catalog, stream, resolve: (selector, options) => selector === blind ? text : catalog.resolve(selector, options) },
    vision, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  await session.runTurn("Tour 1");
  session.configure({ advisor: "off", model: blind });
  await session.runTurn("Tour 2");
  session.configure({ advisor: DEFAULT_ADVISOR_MODEL, model: vision });
  await session.runTurn("Tour 3");
  // Les mises à jour en retard passent dans un ordre variable quand le calcul finit : le tour suivant rétablit le bon état.
  while (session.runtime.hasBackground) await delay(20);
  await session.runTurn("Tour 4");
  const shown = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(shown, /advise — get advice from your advisor/);
  assert.doesNotMatch(shown, /repl\.image[^\n]*unavailable/i);
});

test("après une mise à jour tardive des rappels, la suivante est renvoyée une fois de plus, puis plus rien", { timeout: 30000 }, async t => {
  const session = await start(t, script(() => [{ text: "fini" }]));
  const execute = session.runtime.execute.bind(session.runtime), sent: string[] = [];
  session.runtime.execute = async (code, ...rest) => {
    if (!code.includes("harness_advise")) return execute(code, ...rest);
    sent.push(/advise\._configure\("?([^")]+)/.exec(code)![1]!);
    const result = await execute(code, ...rest);
    return sent.length === 1 ? { ...result, status: "running" } : result;
  };
  await session.runTurn("Tour 1");
  assert.deepEqual(sent, [], "rien à envoyer sans changement");
  session.configure({ advisor: "off" });
  await session.runTurn("Tour 2");
  session.configure({ advisor: other });
  for (const turn of [3, 4, 5, 6]) await session.runTurn(`Tour ${turn}`);
  // La première peut encore s'exécuter après la deuxième : seule la troisième confirme l'état.
  assert.deepEqual(sent, ["None", other, other]);
});

test("un secret connu dans la demande n'atteint ni l'advisor ni ses workers", { timeout: 40000 }, async t => {
  const secret = "valeur-tres-privee-4821", calls: Call[] = [];
  const session = await start(t, script(call => {
    if (/You are the advisor/.test(call.system)) return [{ code: "print((await task.run('Lis session')).answer_text)" }, { text: "conseil" }];
    if (textOf(call.messages.find(m => m.role === "user")) === "Lis session") return [{ text: "lu" }];
    return [{ code: "print(await advise('Que faire ?'))" }, { text: "fini" }];
  }, calls), { secrets: [secret] });
  await session.runTurn(`Connecte-toi avec ${secret}`);
  const main = calls.filter(call => call.model === executor), others = calls.filter(call => call.model !== executor);
  assert.ok(JSON.stringify(main).includes(secret), "le principal garde la demande exacte");
  assert.equal(others.length, 3);
  for (const call of others) {
    assert.match(call.system, /Connecte-toi avec/, "la demande reste transmise");
    assert.doesNotMatch(JSON.stringify(call), new RegExp(secret));
  }
});

test("une cellule pas encore lancée ne reprend pas la sortie d'un ancien appel au même identifiant", { timeout: 40000 }, async t => {
  const calls: Call[] = [];
  const batch = (model: Parameters<StreamFn>[0], codes: string[]) => {
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider, stopReason: "toolUse", timestamp: Date.now(),
      content: codes.map((code, index) => ({ type: "toolCall" as const, id: "call_" + index, name: "python_repl", arguments: { code } })),
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    queueMicrotask(() => { stream.push({ type: "done", message, reason: "toolUse" }); stream.end(); });
    return stream;
  };
  const rest = script(call => /You are the advisor/.test(call.system)
    ? [{ code: "print([(e['code'], e['status'], e['stdout']) for e in session if e['kind'] == 'cell'])" }, { text: "conseil" }]
    : [{ text: "fini" }], calls);
  let turns = 0;
  const session = await start(t, (model, context, options) => {
    if (`${model.provider}/${model.id}` !== executor) return rest(model, context, options);
    turns++;
    if (turns === 1) return batch(model, ["print('a')", "print('ancien')"]);
    if (turns === 2) return batch(model, ["print(await advise('Que faire ?'))", "print('pas encore')"]);
    return rest(model, context, options);
  });
  await session.runTurn("Avance");
  const seen = outputs(calls.findLast(call => /You are the advisor/.test(call.system))!.messages).at(-1)!;
  assert.match(seen, /"print\('ancien'\)", 'ok', 'ancien/);
  assert.match(seen, /"print\('pas encore'\)", 'not started', ''/);
});

test("un worker hérite de l'advisor de son parent, et spawn(advisor=) le remplace ou le coupe", { timeout: 40000 }, async t => {
  const calls: Call[] = [];
  const session = await start(t, script(call => {
    const mission = textOf(call.messages.find(m => m.role === "user"));
    if (/You are the advisor/.test(call.system)) return [{ text: `conseil de ${call.model}` }];
    if (/^mission-(herite|autre)$/.test(mission)) return [{ code: "print(await advise('Que faire ?'))" }, { text: outputs(call.messages).at(-1) ?? "" }];
    if (mission === "mission-sans") return [{ code: `try:
    await advise('Que faire ?')
except RuntimeError as error:
    print('refus :', error)` }, { text: outputs(call.messages).at(-1) ?? "" }];
    return [{ code: `a = await task.run('mission-herite')
b = await task.run('mission-autre', advisor=${JSON.stringify(DEFAULT_ADVISOR_MODEL)})
c = await task.run('mission-sans', advisor='off')
assert ${JSON.stringify(`conseil de ${other}`)} in a.answer_text, a
assert ${JSON.stringify(`conseil de ${DEFAULT_ADVISOR_MODEL}`)} in b.answer_text, b
assert 'refus :' in c.answer_text and 'advisor is off' in c.answer_text, c
try:
    await task.spawn('mission-herite', advisor='openai/inconnu')
except RuntimeError as error:
    assert 'openai/inconnu' in str(error), error
else:
    raise AssertionError('advisor inconnu accepté')
print('ok')` }, { text: "fini" }];
  }, calls), { advisor: other });
  await session.run("Compare");
  outputs(calls.at(-1)!.messages);
  const system = (mission: string) => calls.find(call => textOf(call.messages.find(m => m.role === "user")) === mission)!.system;
  assert.ok(system("mission-herite").includes(other));
  assert.ok(system("mission-autre").includes(DEFAULT_ADVISOR_MODEL));
  assert.doesNotMatch(system("mission-sans"), /await advise\(/, "un agent sans advisor n'en reçoit pas la consigne");
});

test("l'advisor peut déléguer : ses workers reçoivent la même session, et la copie disparaît ensuite", { timeout: 30000 }, async t => {
  const calls: Call[] = [], snapshots: string[] = [], local = localKernel;
  const launcher: KernelLauncher = { sandbox: "essai", delegation: "same-workspace", start(launch) {
    if (launch.snapshot) snapshots.push(launch.snapshot);
    return local.start(launch);
  } };
  const session = await start(t, script(call => {
    const mission = textOf(call.messages.find(m => m.role === "user"));
    if (/You are the advisor/.test(call.system)) return [
      { code: "r = await task.run('compte', model='openai/gpt-6.3-astra')\nassert r.artifact == {'entries': len(session)}, r\nassert not hasattr(task, 'fork')\nfrom rlm import host_request\ntry:\n    await host_request('task.advise', {'question': 'Et toi ?'})\nexcept RuntimeError as error:\n    assert 'advisor is off' in str(error), error\nelse:\n    raise AssertionError('un advisor en consulte un autre')" },
      { code: "await task.finish(dict(status='partial', artifact={'answer': 'Conseil vérifié.'}, checks=[], remaining=['Le réseau']))" }];
    if (mission === "compte") return [{ code: "await task.finish(dict(status='done', artifact={'entries': len(session)}, checks=[], remaining=[]))" }];
    return [{ code: "print(await advise('Que penses-tu du plan ?'))" }, { text: "fini" }];
  }, calls), { childKernel: launcher });
  await session.run("Planifie");
  const shown = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(shown, /Conseil vérifié\./);
  assert.match(shown, /Le réseau/, "ce que l'advisor n'a pas pu vérifier accompagne le conseil");
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0], snapshots[1]);
  assert.equal(existsSync(snapshots[0]!), false);
});

test("un advisor indisponible ou en échec lève une erreur dans la cellule, et l'agent continue", { timeout: 30000 }, async t => {
  const calls: Call[] = [];
  const failing = script(call => [
    { code: `try:
    await advise('Que faire ?')
except RuntimeError as error:
    print('échec :', error)
try:
    await advise('  ')
except ValueError as error:
    print('vide :', error)` },
    { text: "fini sans conseil" }], calls);
  const session = await start(t, (model, ...rest) => {
    if (`${model.provider}/${model.id}` === DEFAULT_ADVISOR_MODEL) throw new Error("panne");
    return failing(model, ...rest);
  }, { modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 0 } });
  assert.equal(await session.run("Avance"), "fini sans conseil");
  const shown = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(shown, /échec : .*You can also continue without it/);
  assert.match(shown, /vide : /);

  const withoutKey = createModelAccess({ OPENCODE_GO_API_KEY: "test-only-go" }, { usage: { fetch: async () => new Response(null, { status: 503 }) } });
  const lone = await AgentSession.start({ ...withoutKey, stream: failing }, executor, undefined, { cwd: folder(t) });
  t.after(() => lone.close());
  await lone.run("Avance");
  assert.match(outputs(calls.at(-1)!.messages).at(-1)!, /échec : .*openai\/gpt-6\.3-astra/);
  assert.doesNotMatch(calls.at(-1)!.system, /await advise\(/, "sans accès au modèle, la consigne ne propose pas l'advisor");
});

test("un advisor sans conseil ou au-delà de la limite d'enfants lève une erreur, sans laisser de copie de la session", { timeout: 30000 }, async t => {
  const calls: Call[] = [], previous = process.env.TMPDIR, temporary = folder(t);
  process.env.TMPDIR = temporary;
  t.after(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; });
  const session = await start(t, script(call => /You are the advisor/.test(call.system)
    ? [{ code: "await task.finish(dict(status='blocked', artifact=None, checks=[], remaining=['Accès']))" }]
    : [{ code: `for _ in range(2):
    try:
        await advise('Que faire ?')
    except RuntimeError as error:
        print('échec :', error)` }, { text: "fini" }], calls), { childLimits: { children: 1, concurrent: 1 } });
  await session.run("Avance");
  const shown = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(shown, /échec : Advisor openai\/gpt-6\.3-astra returned no advice \(status blocked\)/);
  assert.equal(shown.match(/échec : /g)?.length, 2, shown);
  assert.equal(calls.filter(call => call.model === DEFAULT_ADVISOR_MODEL).length, 1, "le second appel est refusé avant tout modèle");
  assert.deepEqual(readdirSync(temporary).filter(name => name.startsWith("harness-advise-")), []);
});

test("configure change l'advisor au repos, le garde dans la reprise et refuse un modèle inconnu", { timeout: 30000 }, async t => {
  const root = folder(t), cwd = folder(t), calls: Call[] = [];
  const log = new SessionLog({ root, cwd, mode: "chat", model: executor });
  t.after(() => log.finish("finished"));
  const { directory } = log, { sessionId } = log.identity;
  const session = await start(t, script(call => /You are the advisor/.test(call.system) ? [{ text: "conseil" }]
    : [{ code: "print(await advise('Que faire ?'))" }, { text: "fini" }], calls),
  { cwd, resumeSave: { directory, sessionId }, onTrace: log.onTrace, onAgent: log.onAgent });
  assert.equal(session.advisor, DEFAULT_ADVISOR_MODEL);
  assert.throws(() => session.configure({ advisor: "openai/inconnu" }), /openai\/inconnu/);
  assert.equal(session.advisor, DEFAULT_ADVISOR_MODEL);
  session.configure({ advisor: other });
  await session.runTurn("Avance");
  await session.waitForResumeSave();
  assert.ok(calls.some(call => call.model === other && /You are the advisor/.test(call.system)));
  const saved = () => {
    const resume = join(directory, "resume");
    const { version } = JSON.parse(readFileSync(join(resume, "current.json"), "utf8")) as { version: string | number };
    return JSON.parse(readFileSync(join(resume, String(version), "transcript.json"), "utf8")) as { advisor?: string; messages: AgentMessage[] };
  };
  assert.equal(saved().advisor, other);
  session.configure({ advisor: "off" });
  await session.waitForResumeSave();
  assert.equal(session.advisor, "off");
  assert.equal(saved().advisor, "off");

  await session.close();
  log.finish("finished");
  const events = readFileSync(join(directory, "events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { type: string; data: Record<string, unknown> });
  assert.equal(events.find(event => event.type === "worker_created")!.data.kind, "advisor");
  assert.deepEqual(events.filter(event => event.type === "agent_configured" && "advisor" in event.data).map(event => event.data.advisor), [other, "off"]);

  const resumed = await start(t, script(call => /You are the advisor/.test(call.system) ? [{ code: "print([getattr(e, 'text', None) or e.code for e in session])" }, { text: outputs(call.messages).at(-1) ?? "" }]
    : [...Array.from({ length: 2 }, () => ({ text: "inutilisé" })), { code: "print(await advise('Et après la reprise ?'))" }, { text: "repris" }], calls), { cwd, resume: await loadResume(root, cwd, sessionId) });
  assert.equal(resumed.advisor, "off");
  resumed.configure({ advisor: other });
  await resumed.runTurn("Continue");
  const seen = outputs(calls.at(-1)!.messages).at(-1)!;
  assert.match(seen, /'Avance'.*Que faire \?.*Et après la reprise \?/s, "la session d'avant la reprise reste lisible");
});

test("la carte de la session reste bornée et garde la demande, les derniers échanges et les numéros omis", () => {
  const messages = Array.from({ length: 400 }, (_, i) => ({ role: "user", timestamp: i, content: `message ${i} ${"x".repeat(1000)}` })) as AgentMessage[];
  const entries = sessionEntries(messages, { of: () => undefined, capture: () => undefined });
  const map = sessionMap(entries, 20_000);
  assert.ok(map.length <= 20_500, String(map.length));
  assert.match(map, /message 0 /);
  assert.match(map, /message 399 /);
  assert.match(map, /entries 1 to \d+ omitted/);
});
