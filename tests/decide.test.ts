import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, ClassifierAnswer, ClassifierContext, Message } from "@earendil-works/pi-ai";
import { DecisionService } from "../src/decisions.ts";
import { localKernel } from "../src/infra/local-kernel.ts";
import { createModelAccess, DEFAULT_DECISION_MODEL } from "../src/models.ts";
import type { ModelAccess } from "../src/models.ts";
import type { KernelLauncher } from "../src/ports/kernel.ts";
import { AgentSession, LIMITS } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only-go" }, { usage: { fetch: async () => new Response(null, { status: 503 }) } });
const selector = "openai/gpt-6.3-astra";
let seq = 0;

function reply(model: Parameters<StreamFn>[0], code?: string, usd = 0) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: code ? [{ type: "toolCall", id: "d" + ++seq, name: "python_repl", arguments: { code } }] : [{ type: "text", text: "fini" }],
    stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usd } } };
  queueMicrotask(() => { stream.push({ type: "done", message, reason: code ? "toolUse" : "stop" }); stream.end(); });
  return stream;
}
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "octave-decide-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const lastUser = (messages: Message[]) => {
  const user = messages.findLast(m => m.role === "user");
  return typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join("");
};
/** Les résultats d'outil du principal ou d'un enfant : aucune cellule ne doit échouer. */
const toolErrors = (messages: Message[]) => messages.flatMap(m => m.role === "toolResult" && m.isError ? [JSON.stringify(m.content)] : []);

type Classify = ModelAccess["classify"];
const usage = { input: 12, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0.0005, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0005 } };
function answerFor(question: ClassifierContext["questions"][string]): ClassifierAnswer {
  if (question.type === "choice") {
    const [first, ...others] = Object.keys(question.criteria);
    return { type: "choice", choice: first!, confidence: 0.8125,
      probabilities: Object.fromEntries([[first!, 0.8125], ...others.map(label => [label, 0.1875 / others.length])]) };
  }
  if (question.type === "score") return { type: "score", score: 0.6875, confidence: 0.5625 };
  return { type: "bool", probability: 0.0625 };
}
/** Faux modèle de décision : répond à chaque question posée et garde les contextes reçus. */
function classifier(calls: { model: string; context: ClassifierContext }[] = []): Classify {
  return async (model, context) => {
    calls.push({ model: `${model.provider}/${model.id}`, context: structuredClone(context) });
    const answers = Object.fromEntries(Object.entries(context.questions).map(([name, question]) => [name, answerFor(question)]));
    return { api: model.api, provider: model.provider, model: model.id, answers, usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now() };
  };
}

/** Une session réelle : le principal exécute les cellules données, puis répond « fini ». */
async function principal(t: TestContext, cells: string[], classify: Classify, options: SessionOptions = {}, stream?: StreamFn) {
  const session = await AgentSession.start({ ...catalog, classify, stream: stream ?? (model => reply(model, cells.shift())) }, selector, undefined,
    { cwd: folder(t), ...options });
  t.after(() => session.close());
  return session;
}

test("decide rend le choix, la confiance et les probabilités d'un modèle de décision", { timeout: 20000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const traces: Record<string, unknown>[] = [];
  const session = await principal(t, [`r = await decide({'ticket': 'plantage au démarrage'}, choices=['bug', 'question'], instructions='Classe le ticket.')
assert r.choice == 'bug', r
assert r.confidence == 0.8125 and r['confidence'] == 0.8125
assert r.probabilities['bug'] == 0.8125 and r.probabilities['question'] == 0.1875, r.probabilities
assert r.model == ${JSON.stringify(DEFAULT_DECISION_MODEL)}
assert r.usage.input == 12 and r.usage.cost.total == 0.0005, r.usage
assert set(r.keys()) == {'choice', 'confidence', 'probabilities', 'model', 'usage'}, r.keys()
s = await decide('Merci, ça marche.', {'merci': 'La personne remercie', 'plainte': 'La personne se plaint'}, model='opencode-go/gemini-decision-1')
assert s.choice == 'merci' and s.model == 'opencode-go/gemini-decision-1', s
assert 'decide' in repr(decide) and 'choices' in repr(decide) and 'decide.models' in repr(decide)
assert 'decision model' in decide.__call__.__doc__
async def refuse(call, kind, text):
    try:
        await call()
    except kind as error:
        assert text in str(error), (text, error)
    else:
        raise AssertionError(text)
await refuse(lambda: decide({'a': 1}), ValueError, 'choices or questions')
await refuse(lambda: decide({'a': 1}, choices=['seul']), ValueError, 'choices')
await refuse(lambda: decide({'a': 1}, choices=['même', 'même']), ValueError, 'distinct')
await refuse(lambda: decide({'a': 1}, choices={'a': 'x', 'b': ''}), ValueError, 'choices')
await refuse(lambda: decide(['pas', 'un', 'objet'], choices=['a', 'b']), TypeError, 'state')
await refuse(lambda: decide({'x': float('nan')}, choices=['a', 'b']), ValueError, 'state')
await refuse(lambda: decide({'x': object()}, choices=['a', 'b']), TypeError, 'state')
await refuse(lambda: decide({'a': 1}, choices=['a', 'b'], instructions=''), ValueError, 'instructions')
await refuse(lambda: decide({'a': 1}, choices=['a', 'b'], model=''), ValueError, 'model')
modeles = await decide.models()
assert ${JSON.stringify(DEFAULT_DECISION_MODEL)} in [m.selector for m in modeles], modeles
jev = [m for m in modeles if m.selector == ${JSON.stringify(DEFAULT_DECISION_MODEL)}][0]
assert jev.provider == 'opencode-go' and jev.id == 'jev-1.14' and jev.contextWindow > 0 and 'text' in jev.input, jev
assert all(not m.selector.startswith('openai/') or m.id == 'gpt-6-luna' for m in modeles)
assert [m.selector for m in await decide.models(query='gemini', limit=1)] == ['opencode-go/gemini-decision-1']
await refuse(lambda: decide.models(limit=0), RuntimeError, 'limit')
print('ok')`], classifier(calls), { onTrace: event => traces.push(event) });
  await session.run("décider");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.deepEqual(calls.map(call => call.model), [DEFAULT_DECISION_MODEL, "opencode-go/gemini-decision-1"]);
  assert.deepEqual(calls[0]!.context, { state: { ticket: "plantage au démarrage" }, questions: {
    decision: { type: "choice", instructions: "Classe le ticket.", criteria: { bug: "bug", question: "question" } } } });
  assert.deepEqual(calls[1]!.context, { state: { text: "Merci, ça marche." }, questions: { decision: { type: "choice",
    instructions: "Choose the criterion that best matches the state.", criteria: { merci: "La personne remercie", plainte: "La personne se plaint" } } } });
  const finished = traces.filter(event => event.type === "decision_finished");
  assert.equal(finished.length, 2);
  const first = finished[0]!;
  assert.equal(first.agentId, "main");
  assert.match(String(first.cellId), /^cell-\d+$/);
  assert.equal(first.model, DEFAULT_DECISION_MODEL);
  assert.equal(first.questions, 1);
  assert.equal(first.stateChars, JSON.stringify({ ticket: "plantage au démarrage" }).length);
  assert.equal(first.status, "done");
  assert.ok(typeof first.durationMs === "number" && first.durationMs >= 0);
  assert.deepEqual(first.usage, { input: 12, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { total: 0.0005 } });
});

test("decide pose plusieurs questions en un seul appel", { timeout: 20000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const session = await principal(t, [`questions = {
    'nature': {'type': 'choice', 'instructions': 'Nature du ticket.', 'criteria': {'bug': 'Un défaut', 'question': 'Une question'}},
    'urgence': {'type': 'score', 'instructions': 'Urgence.', 'criteria': ['faible', 'moyenne', 'haute']},
    'spam': {'type': 'bool', 'instructions': 'Est-ce du spam ?', 'criteria': {'true': 'Spam', 'false': 'Message légitime'}},
}
r = await decide({'ticket': 'le site est en panne'}, questions=questions)
assert r.answers['nature'].choice == 'bug' and r.answers['nature'].confidence == 0.8125, r
assert r.answers['urgence'].score == 0.6875 and r.answers.urgence.confidence == 0.5625, r
assert r.answers['spam'].probability == 0.0625, r
assert r.model == 'opencode-go/jev-1.14' and r.usage.totalTokens == 12, r
assert set(r.keys()) == {'answers', 'model', 'usage'}, r.keys()
async def refuse(call, kind, text):
    try:
        await call()
    except kind as error:
        assert text in str(error), (text, error)
    else:
        raise AssertionError(text)
await refuse(lambda: decide({'a': 1}, questions=questions, instructions='non'), ValueError, 'instructions')
await refuse(lambda: decide({'a': 1}, choices=['a', 'b'], questions=questions), ValueError, 'choices or questions')
await refuse(lambda: decide({'a': 1}, questions={}), ValueError, 'questions')
await refuse(lambda: decide({'a': 1}, questions={'u': {'type': 'score', 'instructions': 'x', 'criteria': ['seul']}}), RuntimeError, 'decide:')
await refuse(lambda: decide({'a': 1}, questions={'u': {'type': 'bool', 'instructions': 'x', 'criteria': {'true': 'oui'}}}), RuntimeError, 'decide:')
await refuse(lambda: decide({'a': 1}, questions={'u': {'type': 'choice', 'instructions': '', 'criteria': {'a': 'x', 'b': 'y'}}}), RuntimeError, 'instructions')
await refuse(lambda: decide({'a': 1}, questions={'u': {'type': 'choice', 'instructions': 'x', 'criteria': {'a': 'x'}}}), RuntimeError, 'criteria')
await refuse(lambda: decide({'a': 1}, questions={'u': {'type': 'vote', 'instructions': 'x', 'criteria': ['a', 'b']}}), RuntimeError, 'choice, score or bool')
await refuse(lambda: decide({'a': 1}, questions={'': {'type': 'bool', 'instructions': 'x', 'criteria': {'true': 'a', 'false': 'b'}}}), RuntimeError, 'name')
print('ok')`], classifier(calls));
  await session.run("trier");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(calls.length, 1, "une seule requête au modèle, aucune pour une demande refusée");
  assert.deepEqual(Object.keys(calls[0]!.context.questions), ["nature", "urgence", "spam"]);
  assert.deepEqual(calls[0]!.context.questions.spam, { type: "bool", instructions: "Est-ce du spam ?", criteria: { true: "Spam", false: "Message légitime" } });
});

test("decide refuse un modèle de chat avant tout appel", { timeout: 20000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const traces: Record<string, unknown>[] = [];
  const session = await principal(t, [`for selecteur, attendu in [('opencode-go/deepseek-v4.1-flash', 'is a chat model'), ('opencode-go/inconnu', 'Unknown decision model')]:
    try:
        await decide({'a': 1}, choices=['oui', 'non'], model=selecteur)
        raise AssertionError(selecteur)
    except RuntimeError as error:
        assert attendu in str(error) and 'decide.models' in str(error), error
print('ok')`], classifier(calls), { onTrace: event => traces.push(event) });
  await session.run("refuser");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.deepEqual(calls, []);
  assert.deepEqual(traces.filter(event => event.type === "decision_finished"), [], "un refus avant appel n'est pas une décision");
});

test("task.spawn refuse un modèle de décision", { timeout: 20000 }, async t => {
  const session = await principal(t, [`for lancer in (lambda: task.spawn('trier', model='opencode-go/jev-1.14'), lambda: task.run('trier', model='opencode-go/gpt-6-luna-decision')):
    try:
        await lancer()
        raise AssertionError('un modèle de décision a conduit un worker')
    except RuntimeError as error:
        assert 'is a decision model and cannot run an agent' in str(error), error
assert await task.list() == []
print('ok')`], classifier());
  // Principal et /model passent par la même résolution.
  assert.throws(() => session.configure({ model: DEFAULT_DECISION_MODEL }), /decision model and cannot run an agent/);
  await session.run("déléguer");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  await assert.rejects(AgentSession.start(catalog, DEFAULT_DECISION_MODEL), /decision model and cannot run an agent/);
});

test("Un échec du modèle de décision lève une erreur Python", { timeout: 20000 }, async t => {
  const traces: Record<string, unknown>[] = [];
  const failures: Classify[] = [
    async model => ({ api: model.api, provider: model.provider, model: model.id, answers: {}, stopReason: "error", errorMessage: "System One API error (429): quota-du-fournisseur", timestamp: Date.now(),
      usage: { ...structuredClone(usage), input: 5, totalTokens: 5 } }),
    async model => ({ api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
      answers: { decision: { type: "bool", probability: 0.5 } } }),
    async model => ({ api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(), answers: {} }),
  ];
  let call = 0;
  const session = await principal(t, [`for attendu in ['quota-du-fournisseur', 'answer type mismatch', 'missing answer']:
    try:
        r = await decide({'a': 1}, choices=['oui', 'non'])
        raise AssertionError('résultat partiel')
    except RuntimeError as error:
        assert str(error).startswith('decide: ') and attendu in str(error), error
assert 'r' not in globals()
print('ok')`], (...args) => failures[call++]!(...args), { onTrace: event => traces.push(event) });
  await session.run("échouer");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(call, 3);
  const finished = traces.filter(event => event.type === "decision_finished");
  assert.deepEqual(finished.map(event => event.status), ["error", "error", "error"]);
  assert.deepEqual(finished[0]!.usage, { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { total: 0.0005 } });
  assert.equal(finished[1]!.usage, undefined);
  for (const event of finished) assert.match(String(event.error), /^decide: /);
  // Le message brut du fournisseur reste réservé au Python de l'agent.
  assert.ok(!JSON.stringify(finished).includes("quota-du-fournisseur"));
});

test("Un worker peut appeler decide", { timeout: 30000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const traces: Record<string, unknown>[] = [];
  let main = 0, worker = 0;
  const session = await principal(t, [], classifier(calls), { maxDepth: 1, onTrace: event => traces.push(event) }, (model, context) => {
    if (lastUser(context.messages) === "classer en worker") {
      worker++;
      return reply(model, worker === 1 ? `r = await decide({'ticket': 'worker'}, choices=['bug', 'question'])
await task.finish(dict(status='done', artifact=r.choice, checks=[], remaining=[]))` : undefined);
    }
    main++;
    return reply(model, main === 1 ? `r = await task.run('classer en worker')
assert r.status == 'done' and r.artifact == 'bug', r
print('ok')` : undefined);
  });
  await session.run("déléguer une décision");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(worker, 1);
  assert.deepEqual(calls.map(call => call.context.state), [{ ticket: "worker" }]);
  const finished = traces.find(event => event.type === "decision_finished");
  assert.equal(finished?.agentId, "child:1");
  assert.match(String(finished?.cellId), /^cell-\d+$/);
});

test("Une branche peut appeler decide", { timeout: 30000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const traces: Record<string, unknown>[] = [];
  let main = 0, branch = 0;
  const session = await principal(t, [], classifier(calls), { onTrace: event => traces.push(event) }, (model, context) => {
    if (lastUser(context.messages) === "branche de décision") {
      branch++;
      return reply(model, branch === 1 ? `assert 'decide' in globals() and callable(decide)
r = await decide(etat, choices=['bug', 'question'])
await task.finish(dict(status='done', artifact=[r.choice, r.model], checks=[], remaining=[]))` : undefined);
    }
    main++;
    return reply(model, main === 1 ? `etat = {'ticket': 'branche'}
h = await task.fork('branche de décision')
assert h.skipped == [], h.skipped
r = await task.wait(h)
assert r.status == 'done' and r.artifact == ['bug', 'opencode-go/jev-1.14'], r
print('ok')` : undefined);
  });
  await session.run("brancher une décision");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(branch, 1);
  assert.deepEqual(calls.map(call => call.context.state), [{ ticket: "branche" }]);
  assert.ok(traces.some(event => event.type === "child_admitted" && event.kind === "fork"));
  assert.equal(traces.find(event => event.type === "decision_finished")?.agentId, "child:1");
});

test("decide reste disponible sans sous-agents", { timeout: 20000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const session = await principal(t, [`r = await decide('seul', choices=['bug', 'question'])
assert r.choice == 'bug', r
assert len(await decide.models()) >= 1
try:
    await task.spawn('interdit')
    raise AssertionError('délégation acceptée')
except Exception as error:
    assert 'Subagents disabled' in str(error) or 'spawn' in str(error), error
print('ok')`], classifier(calls), { subagents: "disabled" });
  await session.run("seul");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(calls.length, 1);
});

test("Au plus huit décisions partent en même temps", { timeout: 30000 }, async t => {
  assert.equal(LIMITS.decisions, 8);
  const total = 20;
  let inFlight = 0, peak = 0, started = 0, released = 0;
  const held: (() => void)[] = [];
  const answer = classifier();
  const classify: Classify = async (model, context, options) => {
    started++; inFlight++; peak = Math.max(peak, inFlight);
    await new Promise<void>(resolve => held.push(resolve));
    inFlight--;
    return answer(model, context, options);
  };
  const until = async (condition: () => boolean) => { while (!condition()) await delay(5, undefined, { signal: t.signal }); };
  // Libère une décision à la fois, une fois la file pleine, après avoir laissé à un appel de trop le temps d'arriver.
  const pump = (async () => {
    while (released < total) {
      await until(() => held.length >= Math.min(LIMITS.decisions, total - released));
      await new Promise(resolve => setTimeout(resolve, 30));
      released++;
      held.shift()!();
    }
  })();
  const session = await principal(t, [`import asyncio
rs = await asyncio.gather(*[decide({'n': i}, choices=['bug', 'question']) for i in range(${total})])
assert len(rs) == ${total} and all(r.choice == 'bug' for r in rs)
print('ok')`], classify);
  await session.run("vingt décisions");
  await pump;
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(started, total);
  assert.equal(peak, LIMITS.decisions);
});

test("Une décision en attente annulée n'appelle pas le modèle", { timeout: 30000 }, async t => {
  let started = 0, inFlight = 0, peak = 0, interrupted = true;
  const answer = classifier();
  const classify: Classify = async (model, context, options) => {
    started++; inFlight++; peak = Math.max(peak, inFlight);
    try {
      if (interrupted) {
        await new Promise<void>(resolve => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
        return { api: model.api, provider: model.provider, model: model.id, answers: {}, stopReason: "aborted", timestamp: Date.now() };
      }
      // Second tour : chaque appel attend que les huit places soient prises (au plus 2 s), preuve qu'aucune n'a fui.
      const deadline = Date.now() + 2000;
      while (peak < LIMITS.decisions && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      return answer(model, context, options);
    } finally { inFlight--; }
  };
  const session = await principal(t, [`import asyncio
await asyncio.gather(*[decide({'n': i}, choices=['bug', 'question']) for i in range(12)])`, `import asyncio
rs = await asyncio.gather(*[decide({'n': i}, choices=['bug', 'question']) for i in range(${LIMITS.decisions})])
assert all(r.choice == 'bug' for r in rs)
print('ok')`], classify);
  const running = session.runTurn("annuler").catch(() => undefined);
  while (started < LIMITS.decisions) await delay(5, undefined, { signal: t.signal });
  await new Promise(resolve => setTimeout(resolve, 50));
  // Interrompre le tour garde le kernel : la cellule est annulée, avec ses décisions en vol et en file.
  session.interrupt();
  await running;
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(started, LIMITS.decisions, "les décisions en file ne partent pas après l'annulation");
  interrupted = false; started = 0; peak = 0;
  await session.runTurn("reprendre");
  assert.equal(toolErrors(session.agent.state.messages).length, 1, "seule la cellule interrompue échoue");
  assert.equal(started, LIMITS.decisions);
  assert.equal(peak, LIMITS.decisions, "toutes les places sont rendues après l'annulation");
});

test("Le journal d'une décision ne garde ni l'état ni les réponses", { timeout: 20000 }, async t => {
  const root = folder(t);
  const log = new SessionLog({ root, mode: "one-shot", model: selector });
  const calls: { model: string; context: ClassifierContext }[] = [];
  const marker = "ETATPRIVE" + "42";
  try {
    const session = await principal(t, [`etat = {'note': 'ETAT' + 'PRIVE' + str(6 * 7)}
r = await decide(etat, questions={
    'nature': {'type': 'choice', 'instructions': 'Classe.', 'criteria': {'reponse-alpha': 'A', 'reponse-beta': 'B'}},
    'spam': {'type': 'bool', 'instructions': 'Spam ?', 'criteria': {'true': 'oui', 'false': 'non'}},
})
print(r)`], classifier(calls), { onAgent: log.onAgent, onTrace: log.onTrace });
    await session.run("journaliser");
    assert.deepEqual(toolErrors(session.agent.state.messages), []);
    await session.close();
  } finally { log.finish("finished"); }
  assert.equal(calls[0]?.context.state.note, marker, "l'état a bien atteint le modèle de décision");
  const [directory] = readdirSync(root);
  const raw = readFileSync(join(root, directory!, "events.jsonl"), "utf8");
  assert.ok(!raw.includes(marker), "l'état reste hors du journal");
  const events = raw.trim().split("\n").map(line => JSON.parse(line) as { type: string; agentId?: string; turnId: string | null; data: Record<string, unknown> });
  const decisions = events.filter(event => event.type === "decision_finished");
  assert.equal(decisions.length, 1);
  const [decision] = decisions;
  assert.equal(decision!.agentId, "main");
  assert.ok(decision!.turnId, "rattachée au tour de sa cellule");
  assert.deepEqual(Object.keys(decision!.data).sort(), ["cellId", "durationMs", "model", "questions", "stateChars", "status", "usage"]);
  for (const key of Object.keys(decision!.data)) assert.ok(["model", "questions", "stateChars", "durationMs", "status", "usage", "error", "cellId"].includes(key), key);
  assert.equal(decision!.data.model, DEFAULT_DECISION_MODEL);
  assert.equal(decision!.data.questions, 2);
  assert.equal(decision!.data.stateChars, JSON.stringify({ note: marker }).length);
  assert.equal(decision!.data.status, "done");
  const recorded = JSON.stringify(decision);
  for (const answer of ["reponse-alpha", "0.8125", "0.0625", "probabilit", "Classe.", "Spam ?"]) assert.ok(!recorded.includes(answer), answer);
});

test("Une décision annulée depuis Python quitte la file sans appeler le modèle", { timeout: 30000 }, async t => {
  const burst = 12;
  let started = 0, aborted = 0, inFlight = 0, peak = 0, phase = 1;
  const answer = classifier();
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const classify: Classify = async (model, context, options) => {
    started++; inFlight++; peak = Math.max(peak, inFlight);
    try {
      if (phase === 1) {
        // Attend l'annulation venue du Python, au plus 3 s : une annulation perdue échoue sur une assertion, pas sur le délai du test.
        const signal = options?.signal;
        const seen = await new Promise<boolean>(resolve => {
          if (signal?.aborted) return resolve(true);
          const timer = setTimeout(() => resolve(false), 3000);
          signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(true); }, { once: true });
        });
        if (seen) aborted++;
        // Un appel réel ne s'arrête pas à l'instant : les annulations des requêtes en file arrivent avant que la place ne se libère.
        await sleep(50);
        return { api: model.api, provider: model.provider, model: model.id, answers: {}, stopReason: "aborted", timestamp: Date.now() };
      }
      // Second tour : chaque appel attend que les huit places soient prises (au plus 2 s), preuve qu'aucune n'a fui.
      const deadline = Date.now() + 2000;
      while (peak < LIMITS.decisions && Date.now() < deadline) await sleep(5);
      return answer(model, context, options);
    } finally { inFlight--; }
  };
  const session = await principal(t, [`import asyncio
try:
    await asyncio.wait_for(asyncio.gather(*[decide({'n': i}, choices=['bug', 'question']) for i in range(${burst})]), 1)
    raise AssertionError('délai non atteint')
except TimeoutError:
    print('annulé')`, "", `import asyncio
rs = await asyncio.gather(*[decide({'n': i}, choices=['bug', 'question']) for i in range(${LIMITS.decisions})])
assert all(r.choice == 'bug' for r in rs)
print('ok')`], classify);
  await session.runTurn("annuler");
  await sleep(150);
  assert.equal(aborted, LIMITS.decisions, "les décisions en vol reçoivent l'annulation du Python");
  assert.equal(started, LIMITS.decisions, "les décisions en file ne partent jamais");
  for (const deadline = Date.now() + 2000; inFlight > 0 && Date.now() < deadline;) await sleep(5);
  assert.equal(inFlight, 0);
  phase = 2; started = 0; peak = 0;
  await session.runTurn("reprendre");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(started, LIMITS.decisions);
  assert.equal(peak, LIMITS.decisions, "toutes les places sont rendues après l'annulation");
});

test("Un enfant lancé avec authorize= ne peut pas appeler decide", { timeout: 30000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const traces: Record<string, unknown>[] = [];
  const launched: string[] = [];
  // Sandbox simulée : les deux lancements délèguent au kernel local ; seul le second porte un filtre.
  const childKernel: KernelLauncher = {
    async start(launch) { launched.push("libre"); return localKernel.start(launch); },
    async startAuthorized(launch) { launched.push("filtré"); return localKernel.start(launch); },
  };
  const turns = new Map<string, number>();
  const session = await principal(t, [], classifier(calls), { childKernel, onTrace: event => traces.push(event) }, (model, context) => {
    const request = lastUser(context.messages);
    const turn = (turns.get(request) ?? 0) + 1;
    turns.set(request, turn);
    if (turn > 1) return reply(model);
    if (request === "enfant filtré") {
      assert.doesNotMatch(JSON.stringify(context.messages[0]), /await decide|await repl.image|task.spawn\(/);
      return reply(model, `assert 'decide' not in globals()
assert 'unavailable' in repr(repl) and 'unavailable' in repl.image.__doc__
from harness_decide import decide
try:
    await decide({'ticket': 'filtré'}, choices=['bug', 'question'])
    raise AssertionError('decide accepté')
except RuntimeError as error:
    assert "decide: unavailable to a child started with authorize= because its data would bypass the filter via the host." in str(error), error
await task.finish(dict(status='done', artifact='refusé', checks=[], remaining=[]))`);
    }
    if (request === "enfant libre") return reply(model, `r = await decide({'ticket': 'libre'}, choices=['bug', 'question'])
await task.finish(dict(status='done', artifact=r.choice, checks=[], remaining=[]))`);
    return reply(model, `assert 'decide' in task.spawn.__doc__, task.spawn.__doc__
a = await task.run('enfant filtré', authorize=lambda action: True)
b = await task.run('enfant libre')
assert a.status == 'done' and a.artifact == 'refusé', a
assert b.status == 'done' and b.artifact == 'bug', b
print('ok')`);
  });
  await session.run("filtrer");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.deepEqual(launched, ["filtré", "libre"]);
  assert.deepEqual(calls.map(call => call.context.state), [{ ticket: "libre" }], "le modèle de décision ne voit jamais l'enfant filtré");
  assert.deepEqual(traces.filter(event => event.type === "decision_finished").map(event => event.agentId), ["child:2"]);
});

test("Une question nommée __proto__ garde sa réponse", { timeout: 20000 }, async t => {
  const calls: { model: string; context: ClassifierContext }[] = [];
  const session = await principal(t, [`r = await decide({'ticket': 'proto'}, questions={
    '__proto__': {'type': 'bool', 'instructions': 'Spam ?', 'criteria': {'true': 'oui', 'false': 'non'}},
    'nature': {'type': 'choice', 'instructions': 'Classe.', 'criteria': {'bug': 'A', 'question': 'B'}},
})
assert set(r.answers.keys()) == {'__proto__', 'nature'}, r.answers
assert r.answers['__proto__'].probability == 0.0625 and r.answers['nature'].choice == 'bug', r.answers
print('ok')`], classifier(calls));
  await session.run("proto");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.deepEqual(Object.keys(calls[0]!.context.questions), ["__proto__", "nature"]);
  assert.ok(Object.hasOwn(calls[0]!.context.questions, "__proto__"));
});

const boolQuestion = { type: "bool", instructions: "Spam ?", criteria: { true: "oui", false: "non" } };

test("Une réponse absente n'est pas lue sur le prototype", async () => {
  const access: ModelAccess = { ...catalog, classify: async model => ({ api: model.api, provider: model.provider, model: model.id,
    answers: {}, usage: structuredClone(usage), stopReason: "stop", timestamp: Date.now() }) };
  const service = new DecisionService(access, 1);
  await assert.rejects(service.handle("main", undefined, { type: "decide.classify", state: {}, questions: { toString: boolQuestion } }, new AbortController().signal),
    /decide: missing answer for question "toString"\./);
});

test("Une décision annulée au moment où elle reçoit sa place n'appelle pas le modèle et rend la place", async () => {
  const started: string[] = [];
  let finishFirst!: () => void;
  const firstHeld = new Promise<void>(resolve => { finishFirst = resolve; });
  const answer = classifier();
  const access: ModelAccess = { ...catalog, classify: async (model, context, options) => {
    started.push(String(context.state.n));
    if (context.state.n === "a") await firstHeld;
    return answer(model, context, options);
  } };
  const second = new AbortController();
  // La trace de « a » part juste après release() : la place vient d'être donnée à « b », qui n'écoute plus l'annulation de son attente.
  const service = new DecisionService(access, 1, event => { if (event.type === "decision_finished" && started.length === 1) second.abort(); });
  const ask = (n: string, signal: AbortSignal) => service.handle("main", undefined, { type: "decide.classify", state: { n }, questions: { spam: boolQuestion } }, signal);
  const a = ask("a", new AbortController().signal);
  const b = ask("b", second.signal);
  await new Promise(resolve => setTimeout(resolve, 10));
  finishFirst();
  await a;
  await assert.rejects(b, /decide: wait interrupted before the model call\./);
  await ask("c", new AbortController().signal);
  assert.deepEqual(started, ["a", "c"], "« b » n'appelle pas le modèle et rend sa place à « c »");
});

test("routing: JEV sélectionne un worker, model explicite reste prioritaire et la cellule informe le parent", {timeout: 20000}, async t => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const parent = "opencode-go/deepseek-v4.1-flash", worker = "opencode-go/gpt-6-luna";
  const calls: { model: string; context: ClassifierContext }[] = [];
  const access = { ...catalog, classify: classifier(calls) };
  const routing = new WorkerRouter({ sync: false, models: { [worker]: { scores: { extraction: 98 } } } });
  const cells = [`h = await task.spawn("group the errors")`, `assert {h: 1}[h] == 1 and h.model == '${worker}' and h.routing.skill == "extraction"
r = await task.wait(h)
assert r.model == h.model and r.routing == h.routing and "routing" not in dict(r)
r = await task.run("edit", model='${parent}')
assert r.model == '${parent}' and r.routing.mode == 'explicit'`];
  const stream: StreamFn = (model, context) => reply(model, lastUser(context.messages) === "parent" ? cells.shift() : undefined);
  const session = await AgentSession.start({ ...access, stream }, parent, undefined, {cwd:folder(t), routing});
  t.after(() => session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(calls.length, 1);
  const results = session.agent.state.messages.filter(m => m.role === "toolResult");
  assert.match(JSON.stringify(results[0]?.content), /opencode-go\/gpt-6-luna/);
  assert.match(JSON.stringify(results[1]?.content), /explicit/);
});

test("routing: le seuil filtre avant le prix, une confiance faible ou des droits insuffisants conservent le parent", async () => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const parent = catalog.resolve("opencode-go/deepseek-v4.1-flash");
  const fast = "opencode-go/mimo-v2.6-flash", expensive = "opencode-go/minimax-m4";
  const access = { ...catalog, classify: classifier() };
  const service = new DecisionService(access, 1);
  async function choose(minimum: number, minConfidence = 0.5, available = [fast, expensive]) {
    const router = new WorkerRouter({ sync: false, minConfidence, skills: { extraction: { minimum } },
      models: { [fast]: { scores: { extraction: 55 } }, [expensive]: { scores: { extraction: 94 } } } });
    return router.select({ ...access, availableWorkers: async () => available.map(m => access.resolve(m)) },
      service, parent, "max", "group failures", "main", undefined, new AbortController().signal, false);
  }
  assert.equal((await choose(55)).selector, fast);
  assert.equal((await choose(56)).selector, expensive);
  assert.equal((await choose(55, 0.85)).routing.reason, "uncertain");
  assert.equal((await choose(56, 0.5, [fast])).routing.reason, "no_qualified_model");
  assert.equal((await choose(56, 0.5, [])).routing.reason, "no_scores");
});

test("routing: annuler un spawn pendant la décision ne lance aucun worker", { timeout: 20000 }, async t => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const parent = "opencode-go/deepseek-v4.1-flash";
  const routing = new WorkerRouter({ sync: false, models: { [parent]: { scores: { extraction: 80 } } } });
  let cancelled = false, admitted = false;
  const classify: Classify = async (_model, _context, options) => {
    await new Promise<void>(resolve => options!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    cancelled = true;
    throw Error("interrupted");
  };
  const cells = [`import asyncio
try:
    await asyncio.wait_for(task.spawn("group the errors"), 0.4)
except TimeoutError:
    pass
assert not await task.list()`];
  const session = await AgentSession.start({ ...catalog, classify, stream: model => reply(model, cells.shift()) }, parent, undefined,
    { cwd: folder(t), routing, onTrace: e => { if (e.type === "child_admitted") admitted = true; } });
  t.after(() => session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.ok(cancelled);
  assert.equal(admitted, false);
});

test("routing: deux admissions en parallèle ne peuvent pas prendre le même nom", { timeout: 20000 }, async t => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const parent = "opencode-go/deepseek-v4.1-flash";
  const routing = new WorkerRouter({ sync: false, models: { [parent]: { scores: { extraction: 80 } } } });
  const cells = [`import asyncio
a, b = await asyncio.gather(task.spawn("a", name="same"), task.spawn("b", name="same"), return_exceptions=True)
assert sum(isinstance(v, Exception) for v in (a,b)) == 1
assert len(await task.list()) == 1
await task.wait("same")`];
  const stream: StreamFn = (model, context) => reply(model, lastUser(context.messages) === "parent" ? cells.shift() : undefined);
  const session = await AgentSession.start({ ...catalog, stream, classify: classifier() }, parent, undefined, { cwd: folder(t), routing });
  t.after(() => session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
});

test("routing: un classifieur Go autorisé peut garder le parent Astra dans la sélection", async () => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const astra = "openai/gpt-6.3-astra", worker = "opencode-go/hy4";
  const calls: { model: string; context: ClassifierContext }[] = [];
  const access = { ...catalog, classify: classifier(calls) };
  const service = new DecisionService(access, 1);
  async function choose(minimum: number) {
    const router = new WorkerRouter({ crossProvider: true, sync: false, skills: { extraction: { minimum } },
      models: { [astra]: { scores: { extraction: 98 } }, [worker]: { scores: { extraction: 62 } } } });
    return router.select(access, service, access.resolve(astra), "max", "group failures", "main", undefined, new AbortController().signal, false);
  }
  const kept = await choose(95);
  assert.equal(kept.selector, astra);
  assert.equal(kept.routing.mode, "automatic");
  assert.equal((await choose(60)).selector, worker);
  assert.deepEqual(calls.map(c => c.model), [DEFAULT_DECISION_MODEL, DEFAULT_DECISION_MODEL]);
});

test("routing: seul le parent peut noter une fois la remise automatique après lecture", { timeout: 20000 }, async (t) => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const parent = "opencode-go/deepseek-v4.1-flash",
    worker = "opencode-go/gpt-6-luna";
  const routing = new WorkerRouter({ sync: false, models: { [worker]: { scores: { extraction: 90 } } } });
  const cells = [
    'h = await task.spawn("group errors")',
    "r = await task.wait(h)\nprint(r)",
    `assert set(r)=={"status","artifact","checks","remaining"}
assert (await r.feedback("rework")).rating == "rework"
again = await task.collect(h)
for obj in (r, again, await task.run("explicit", model="${worker}")):
    try:
        await obj.feedback("accepted")
    except Exception:
        pass
    else:
        raise AssertionError("unexpected rating")`,
  ];
  const stream: StreamFn = (model, context) =>
    reply(model, lastUser(context.messages) === "parent" ? cells.shift() : undefined);
  const session = await AgentSession.start({ ...catalog, classify: classifier(), stream }, parent, undefined, {
    cwd: folder(t),
    routing,
  });
  t.after(() => session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  const results = session.agent.state.messages.filter((m) => m.role === "toolResult");
  assert.match(JSON.stringify(results[1]?.content), /\.feedback/);
  assert.doesNotMatch(JSON.stringify([results[0], results[2]].map((r) => r?.content)), /\.feedback/);
  assert.deepEqual(
    routing.history.read("extraction").map((x) => [x.selector, x.verdict]),
    [[worker, "rework"]],
  );
});

test(
  "routing: le coût inclut les appels du worker et sa décision, une relance ne réutilise pas sa note",
  { timeout: 20000 },
  async (t) => {
    const { WorkerRouter } = await import("../src/routing/router.ts");
    const parent = "opencode-go/deepseek-v4.1-flash",
      worker = "opencode-go/gpt-6-luna";
    const routing = new WorkerRouter({ sync: false, models: { [worker]: { scores: { extraction: 90 } } } });
    const cells = [
      `h = await task.spawn("group errors", keep=True)
r = await task.wait(h)
assert r.status == 'done'
assert r.routing.decision_usd == .0005`,
      `await task.follow_up(h,"retry")
next_result = await task.wait(h)
assert next_result.status == "done"
for obj in (r,next_result):
    try:
        await obj.feedback("accepted")
    except Exception:
        pass
    else:
        raise AssertionError("unexpected rating")`,
    ];
    const stream: StreamFn = (model) =>
      model.id === "gpt-6-luna"
        ? reply(
            model,
            `await decide("group",choices=["a","b"])
await task.finish(dict(status='done',artifact='ok',checks=[],remaining=[]))`,
            0.007,
          )
        : reply(model, cells.shift());
    const session = await AgentSession.start({ ...catalog, classify: classifier(), stream }, parent, undefined, {
      cwd: folder(t),
      routing,
    });
    t.after(() => session.close());
    await session.run("parent");
    assert.deepEqual(toolErrors(session.agent.state.messages), []);
    assert.deepEqual(
      routing.history.read("extraction").map((x) => [x.usd, x.verdict]),
      [[0.0075, undefined]],
    );
  },
);

test("routing: learning désactivé ne lit ni n'écrit de note et ne demande aucun avis", { timeout: 20000 }, async (t) => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const parent = "opencode-go/deepseek-v4.1-flash",
    worker = "opencode-go/gpt-6-luna";
  const routing = new WorkerRouter({ sync: false, learning: false, models: { [worker]: { scores: { extraction: 90 } } } });
  const cells = ['r = await task.run("group errors")\nassert r.routing.mode == "automatic" and r.routing.ratings == 0'];
  const stream: StreamFn = (model, context) =>
    reply(model, lastUser(context.messages) === "parent" ? cells.shift() : undefined);
  const read = t.mock.method(routing.history, "read");
  const write = t.mock.method(routing.history, "write");
  const session = await AgentSession.start({ ...catalog, classify: classifier(), stream }, parent, undefined, {
    cwd: folder(t),
    routing,
  });
  t.after(() => session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(read.mock.callCount() + write.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(session.agent.state.messages), /\.feedback/);
});

test("routing: la réserve empêche un spawn implicite mais respecte un modèle explicite", { timeout: 20000 }, async t => {
  const { WorkerRouter } = await import("../src/routing/router.ts");
  const routing = new WorkerRouter({ sync: false, crossProvider: true, models: { [selector]: { scores: { extraction: 95 } } } });
  let reads = 0;
  const access = { ...catalog, classify: classifier(), readProviderUsage: async () => {
    reads++;
    return { providers: [{ id: "openai", models: [], limits: { status: 200, at: new Date().toISOString(), other: [],
      windows: [{ id: "codex:primary", label: "5h", unit: "percent" as const, usedPercent: 99 }] } }] };
  } };
  const cells = [`try:
    await task.spawn("group errors")
except Exception as e:
    assert "quota reserve" in str(e), str(e)
else:
    raise AssertionError("worker admitted despite reserve")
assert not await task.list()
r = await task.run("explicit", model="${selector}")
assert r.routing.mode == "explicit"`];
  const stream: StreamFn = (model, context) => reply(model, lastUser(context.messages) === "parent" ? cells.shift() : undefined);
  const session = await AgentSession.start({ ...access, stream }, selector, undefined, { cwd: folder(t), routing });
  t.after(() => session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages), []);
  assert.equal(reads, 1);
});

test("routing: l’ancienne API conserve le parent mais vérifie sa réserve sans classifieur", {timeout:20000}, async t=>{
  const {WorkerRouter}=await import("../src/routing/router.ts");
  const routing=new WorkerRouter({sync:false,crossProvider:true});
  const calls: {model:string;context:ClassifierContext}[]=[];
  let reads=0;
  const access={...catalog,classify:classifier(calls),providerUsage:()=>({providers:[{id:"openai",models:[],limits:{
    status:200,at:new Date().toISOString(),other:[],windows:[{id:"codex:secondary",label:"weekly",unit:"percent" as const,usedPercent:++reads===1?99:10}]
  }}]})};
  const cells=[`from rlm import rlm
try:
    await rlm.spawn("low",name="low")
except Exception as e:
    assert "quota reserve" in str(e), str(e)
else:
    raise AssertionError("legacy quota bypass")
assert not await task.list()
explicit = await rlm.spawn("forced",name="forced",model="${selector}")
assert explicit.model == "${selector}"
h = await rlm.spawn("old",name="old")
assert h.model == "${selector}"
await task.wait([h, explicit])`];
  const stream: StreamFn=(model,context)=>reply(model,lastUser(context.messages)==="parent"?cells.shift():undefined);
  const session=await AgentSession.start({...access,stream},selector,undefined,{cwd:folder(t),routing});
  t.after(()=>session.close());
  await session.run("parent");
  assert.deepEqual(toolErrors(session.agent.state.messages),[]);
  assert.equal(reads,2);
  assert.equal(calls.length,0);
});
