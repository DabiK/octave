import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { AgentSession } from '../src/session.ts';
import { createModelAccess } from '../src/models.ts';

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: 'test-only' });
const selector = 'opencode-go/deepseek-v4.1-flash';
function response(model: Model<Api>, codes: string[], stopReason: AssistantMessage['stopReason'] = 'toolUse') {
  const message: AssistantMessage = { role: 'assistant', content: codes.map((code, i) => ({ type: 'toolCall', id: `c${i}`, name: 'python_repl', arguments: { code } })),
    api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, totalTokens: 17, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: 'done', reason: stopReason as 'toolUse', message }); events.end(); });
  return events;
}
const finish = (status = 'done') => `await task.finish(dict(status='${status}', artifact={'value': [42]}, checks=['computed'], remaining=[]))`;

for (const status of ['done', 'partial', 'blocked']) test(`remise ${status} terminale, copie figée, un seul appel modèle`, async () => {
  let calls = 0;
  const events: any[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model) => {
    assert.equal(++calls, 1, 'no final assistant reformulation');
    return response(model, [`value = dict(status='${status}', artifact={'value': [42]}, checks=['computed'], remaining=['limite déclarée'])
await task.finish(value)
value['artifact']['value'].append(99)`]);
  } }, selector, undefined, { onTrace: event => events.push(event) });
  const answer = await session.run('bounded task');
  assert.deepEqual(JSON.parse(answer), { status, artifact: { value: [42] }, checks: ['computed'], remaining: ['limite déclarée'] });
  assert.equal(session.result?.status, status);
  assert.ok(Object.isFrozen(session.result?.artifact));
  assert.equal(events.filter(e => e.type === 'task_finished').length, 1);
  assert.equal(calls, 1);
  assert.equal(session.agent.state.messages.at(-1)?.role, 'toolResult');
});

for (const codes of [[`${finish()}\nraise RuntimeError('after-finish')`], [finish(), "raise RuntimeError('later-batch-cell')"], ["raise RuntimeError('earlier-batch-cell')", finish()], [finish(), finish()]]) {
  test('erreur dans la cellule ou le lot ne se transforme pas en résultat accepté', async () => {
    let calls = 0;
    const session = await AgentSession.start({ ...catalog, stream: model => { assert.equal(++calls, 1); return response(model, codes); } }, selector);
    await assert.rejects(session.run('fail at boundary'), /error occurred in the batch/);
    assert.equal(session.result, undefined);
    assert.ok(session.agent.state.messages.some(m => m.role === 'toolResult' && m.isError));
  });
}

test('enveloppe invalide visible comme erreur outil, sans juge métier ni retry caché', async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    if (++calls === 1) return response(model, ["await task.finish({'status':'success','artifact':42,'checks':[],'remaining':[]})"]);
    const previous = context.messages.at(-1);
    assert.ok(previous?.role === 'toolResult' && previous.isError);
    return response(model, [finish('blocked')]);
  } }, selector);
  await session.run('invalid then corrected protocol');
  assert.equal(session.result?.status, 'blocked');
  assert.equal(calls, 2);
});

test('un entier que l’hôte arrondirait est refusé où qu’il soit, sans empêcher la remise corrigée', async () => {
  const session = await AgentSession.start({ ...catalog, stream: model => response(model, [`grand = 1790000000000000123
for champs in (dict(artifact=grand), dict(artifact=-2**53 - 1), dict(artifact=10**400), dict(artifact=10**21), dict(artifact=-10**23), dict(artifact={'lignes': [{'id': (1, grand)}]}), dict(checks=[2**70]), dict(remaining=[grand])):
    try: await task.finish(dict(status='done', **{'artifact': None, 'checks': [], 'remaining': [], **champs}))
    except ValueError as erreur: assert '53 bits' in str(erreur), erreur
    else: raise AssertionError(champs)
await task.finish(dict(status='done', artifact=[2**53 - 1, 1 - 2**53, 10**18, str(grand), {grand: 1e300}], checks=[], remaining=[]))`]) }, selector);
  await session.run('identifiants sur 64 bits');
  assert.deepEqual(session.result?.artifact, [9007199254740991, -9007199254740991, 1e18, '1790000000000000123', { '1790000000000000123': 1e300 }]);
});

test('contrat naturel au spawn, collecte structurée et attente sans tour modèle running', async () => {
  const calls = new Map<string, number>();
  const traces: any[] = [];
  const stream: StreamFn = (model, context) => {
    const parent = JSON.stringify(context.messages.find(m => m.role === 'user')).includes('parent-independent');
    const id = parent ? 'main' : 'child';
    calls.set(id, (calls.get(id) ?? 0) + 1);
    assert.equal(calls.get(id), 1);
    const instructions = JSON.stringify(context.messages.filter(m => m.role === 'system'));
    assert.match(instructions, /await task.finish/);
    assert.match(instructions, /Use the REPL as a persistent workspace/);
    assert.match(instructions, /named variables/);
    assert.match(instructions, /Group operations in one cell.*new model decision/);
    assert.match(instructions, /Reread or recompute when a source has changed/);
    assert.match(instructions, /A test result applies to the version of the code/);
    if (parent) {
      assert.match(instructions, /handle a coherent task yourself when delegation offers no concrete benefit/);
      assert.match(instructions, /Before delegating, read the relevant material\. Fork if the child needs your findings so far\. Start a fresh worker for an independent perspective\./);
      assert.match(instructions, /Delegate for independent work, a distinct skill or useful context isolation/);
      assert.doesNotMatch(instructions, /delegate from the outset/i);
      assert.match(instructions, /explicitly requested delegation protocol takes precedence over the general task.run\/spawn/);
      assert.match(instructions, /steps reserved for the principal.*Do not pass the entire protocol to a worker/);
      assert.match(instructions, /a single worker/);
      assert.match(instructions, /The worker owns execution and validation/);
      assert.match(instructions, /without investigating the same subject in parallel/);
      assert.match(instructions, /without rerunning them by default/);
      assert.doesNotMatch(instructions, /You are the worker/);
      return response(model, [`h = await task.spawn('compute result', scope='one value', deliverable='JSON value', success='return computation', partial='missing input', name='worker')
from harness_task import Remise
r = await task.wait(h)
assert isinstance(r, Remise) and r.name == h.name
assert r.status == r['status'] == 'partial'
assert r.checks == ['computed'] and r.remaining == []
assert r.artifact == {'value': [42]}
assert isinstance(r.duration_ms, int)
assert await task.collect(h) == r
assert await task.collect([h]) == await task.collect() == [r]
assert await task.wait('worker') == r
assert await task.wait([h]) == await task.wait((h,)) == await task.wait() == [r]
await task.delete(h)
assert await task.collect() == await task.wait() == []
await task.finish(r)`]);
    }
    assert.match(instructions, /You are the worker/);
    assert.match(instructions, /checks proportionate to the change/);
    assert.match(instructions, /on the delivered version/);
    assert.match(instructions, /Your children are leaf agents/);
    assert.doesNotMatch(instructions, /You are the principal agent/);
    assert.match(JSON.stringify(context.messages), /Objective: compute result.*Scope: one value.*Deliverable.*Success criteria.*Acceptable partial/s);
    const contract = context.messages.find(m => m.role === 'user');
    assert.deepEqual(contract?.content, [{ type: 'text', text: 'Objective: compute result\n\nScope: one value\n\nDeliverable / format: JSON value\n\nSuccess criteria: return computation\n\nAcceptable partial or blocked result: missing input' }]);
    return response(model, ["import asyncio\nawait asyncio.sleep(0.15)\n" + finish('partial')]);
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { onTrace: e => traces.push(e) });
  await session.run('parent-independent');
  assert.equal(session.result?.status, 'partial');
  assert.deepEqual([...calls], [['main', 1], ['child', 1]]);
  assert.equal(traces.filter(e => e.type === 'model_input').length, 2);
  assert.equal(traces.filter(e => e.type === 'runtime_event' && e.event.event === 'host_request' && e.event.data.type === 'task.wait').length, 6);
});

test('attente au premier plan annulable, aucun appel supplémentaire ni processus survivant', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const agents: any[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const parent = JSON.stringify(context.messages.find(m => m.role === 'user')).includes('parent-cancel');
    calls.push(parent ? 'main' : 'child');
    return response(model, [parent ? "h = await task.spawn('child-wait', name='waiting')\nawait task.wait(h)" : "import asyncio\nawait asyncio.sleep(100)"]);
  } }, selector, undefined, { onAgent: (a, id) => agents.push({ a, id }), onTrace: e => {
    if (e.type === 'runtime_event' && (e.event as any).event === 'host_request' && (e.event as any).data.type === 'task.wait') setTimeout(() => controller.abort(), 150);
  } });
  await assert.rejects(session.run('parent-cancel', controller.signal));
  assert.equal(calls.filter(id => id === 'main').length, 1);
  assert.ok(agents.every(({ a }) => !a.state.isStreaming));
  assert.equal(session.result, undefined);
});

test('un appel length avec outils ne peut remettre un résultat', async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream: model => { ++calls; return response(model, [finish()], 'length'); } }, selector, undefined, { maxModelCalls: 1 });
  await assert.rejects(session.run('truncated'), /model call limit|Output limit/);
  assert.equal(session.result, undefined);
  assert.equal(calls, 1);
});

test('la demande source exacte reste visible aux descendants malgré une reformulation, puis change au tour suivant', async () => {
  const originals = ['Étudie la structure locale\nSans audit exhaustif : Ω', 'Explique seulement le routage\nGarde les changements locaux'];
  let turn = 0;
  const seen: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = context.messages.findLast(m => m.role === 'user');
    const text = typeof user?.content === 'string' ? user.content : user?.content.map(c => c.type === 'text' ? c.text : '').join('');
    if (text === originals[turn]) return response(model, ["r = await task.run('mission précisée')\nawait task.finish(r)"]);
    const system = context.messages.filter(m => m.role === 'system').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
    assert.ok(system.includes(JSON.stringify(originals[turn])), 'le texte source vient du tour utilisateur, pas de la reformulation');
    assert.ok(!system.includes(JSON.stringify(originals[1 - turn])), 'aucune demande source d’un autre tour');
    seen.push(text!);
    return response(model, [text === 'mission précisée'
      ? "assert await task.request() == 'mission précisée'\nr = await task.run('sous-tâche précise')\nawait task.finish(r)"
      : "assert await task.request() == 'sous-tâche précise'\n" + finish()]);
  } }, selector, undefined, { maxModelCalls: 1 });
  try {
    for (turn = 0; turn < originals.length; turn++) assert.equal(JSON.parse(await session.runTurn(originals[turn]!)).status, 'done');
    assert.deepEqual(seen, ['mission précisée', 'sous-tâche précise', 'mission précisée', 'sous-tâche précise']);
  } finally { await session.close(); }
});

for (const status of ['done', 'partial', 'blocked']) test(`task.run transmet la demande courante fidèlement et remet ${status} sans tour parent intermédiaire`, async () => {
  const calls: string[] = [];
  const original = 'Trouver la valeur demandée\nContrainte utilisateur exacte : Ω';
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = context.messages.find(m => m.role === 'user');
    const parent = calls.length === 0;
    calls.push(parent ? 'main' : 'child');
    if (parent) return response(model, [`r = await task.run()
assert isinstance(r, dict) and set(r) == {'status', 'artifact', 'checks', 'remaining'}
assert r.artifact is r['artifact'] and r.error is None
assert not hasattr(r, 'unknown_attribute')
await task.finish(r)`]);
    assert.deepEqual(user?.content, [{ type: 'text', text: original }]);
    return response(model, [finish(status)]);
  } }, selector);
  await session.run(original);
  assert.equal(session.result?.status, status);
  assert.deepEqual(calls, ['main', 'child']);
});

test('états sans remise : résultat enfant explicite, mauvais usage en exception et transfert refusé', { timeout: 10000 }, async () => {
  let parentCalls = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = JSON.stringify(context.messages.find(m => m.role === 'user'));
    if (user.includes('parent-run-errors')) {
      assert.equal(++parentCalls, 1);
      return response(model, [`import asyncio
from harness_task import Remise
async def assert_not_forwardable(r):
    assert isinstance(r, Remise)
    assert r == dict(status=r.status, artifact=None, checks=[], remaining=[])
    try:
        await task.finish(r)
    except RuntimeError as e:
        assert 'status of done, partial or blocked' in str(e), e
    else:
        raise AssertionError('undeclared result accepted')
for objective, status in [('classical', 'unstructured'), ('technical', 'error')]:
    r = await task.run(objective, name=objective)
    assert r.status == status and r.name == objective
    assert r.answer_text == ('plain answer' if status == 'unstructured' else None)
    assert bool(r.error) == (status == 'error')
    await assert_not_forwardable(r)
try:
    await task.wait(object())
except TypeError as e:
    assert 'task.spawn' in str(e), e
else:
    raise AssertionError('invalid selector accepted')
try:
    await task.run('')
except ValueError as e:
    assert 'objective' in str(e), e
else:
    raise AssertionError('invalid objective accepted')
h = await task.spawn('sleeping')
running = await task.collect(h)
assert running.status == 'running'
await assert_not_forwardable(running)
waiter = asyncio.create_task(task.wait(h))
await asyncio.sleep(0)
await task.delete(h)
cancelled = await waiter
assert cancelled.status == 'cancelled'
await assert_not_forwardable(cancelled)
await task.finish(dict(status='blocked', artifact=None, checks=[], remaining=['child outcomes declared']))`]);
    }
    if (user.includes('classical')) {
      const stream = createAssistantMessageEventStream();
      const msg: AssistantMessage = { role: 'assistant', content: [{ type: 'text', text: 'plain answer' }], api: model.api,
        provider: model.provider, model: model.id, stopReason: 'stop', timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      queueMicrotask(() => { stream.push({ type: 'done', reason: 'stop', message: msg }); stream.end(); });
      return stream;
    }
    if (user.includes('sleeping')) return response(model, ['import asyncio\nawait asyncio.sleep(100)']);
    return response(model, [], 'error');
  } }, selector);
  await session.run('parent-run-errors');
  assert.equal(session.result?.status, 'blocked');
});

test('contrat minimal : options facultatives, modèle omis/explicite et vide/invalide refusés sans spawn', async () => {
  const selected: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = JSON.stringify(context.messages.find(m => m.role === 'user'));
    if (user.includes('parent-minimal')) return response(model, [`for kwargs in [dict(model=''), dict(model='bad-provider/no-model'), dict(success='')]:
    try:
        await task.spawn('exact request', **kwargs)
        assert False, 'must refuse invalid options'
    except (ValueError, RuntimeError):
        pass
r = await task.run('exact request')
r2 = await task.run('exact request', model='opencode-go/deepseek-v4-pro', deliverable='JSON')
assert r == r2
await task.finish(r)`]);
    selected.push(`${model.provider}/${model.id}`);
    assert.ok(user.includes('exact request'));
    assert.doesNotMatch(user, /Success criteria|Acceptable partial|Scope/);
    return response(model, [finish()]);
  } }, selector);
  await session.run('parent-minimal');
  assert.deepEqual(selected, [selector, 'opencode-go/deepseek-v4-pro']);
});

test('task.run : capture root/enfant isolée, relecture enfant et artifact.source complet hors aperçu', async () => {
  let parentCalls = 0;
  const traces: any[] = [];
  const source = '# Complete source\n' + 'x = 42\n'.repeat(1600);
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = JSON.stringify(context.messages.find(m => m.role === 'user'));
    if (user.includes('parent-output-source')) {
      assert.equal(++parentCalls, 1);
      return response(model, [`print('root-only')
r = await task.run('child-output-source')
assert len(r['artifact']['source']) == ${source.length}
p = await repl.read('cell-1')
assert 'child-only' not in p['text']
await task.finish(r)`]);
    }
    const previous = context.messages.filter(m => m.role === 'toolResult');
    if (!previous.length) return response(model, ["print('x'*6000 + 'child-only' + 'x'*6000)"]);
    assert.equal(previous.length, 1);
    assert.doesNotMatch(JSON.stringify(previous), /child-only/);
    // Bootstrap is cell-1; the child's output is cell-2 in its own runtime.
    return response(model, [`p = await repl.read('cell-2', channel='stdout', offset=6000, limit=10)
assert p['text'] == 'child-only'
await task.finish(dict(status='done', artifact={'source': ${JSON.stringify(source)}}, checks=['retained child page'], remaining=[]))`]);
  } }, selector, undefined, { onTrace: e => traces.push(e) });
  await session.run('parent-output-source');
  assert.equal((session.result?.artifact as { source: string }).source, source);
  for (const e of traces.filter(e => e.type === 'repl_end')) {
    assert.ok(JSON.stringify(e.output).length < 5000);
    assert.doesNotMatch(JSON.stringify(e.output), /Complete source/);
  }
});

test('task.run annulé attend le nettoyage sans remise ni second appel parent', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const parent = JSON.stringify(context.messages.find(m => m.role === 'user')).includes('parent-cancel-run');
    if (parent) { assert.equal(++calls, 1); return response(model, ["r = await task.run('child-sleep')\nawait task.finish(r)"]); }
    return response(model, ['import asyncio\nawait asyncio.sleep(100)']);
  } }, selector, undefined, { onTrace: e => {
    if (e.type === 'runtime_event' && (e.event as any).data?.type === 'task.wait') setTimeout(() => controller.abort(), 150);
  } });
  await assert.rejects(session.run('parent-cancel-run', controller.signal));
  assert.equal(session.result, undefined);
  assert.equal(calls, 1);
  assert.notEqual(session.runtime.process.exitCode ?? session.runtime.process.signalCode, null);
});

test('La délégation par task conserve le statut de mission dans la liste et la remise', async () => {
  const session = await AgentSession.start({ ...catalog, stream: model => response(model, [
    "assert 'rlm' not in globals()\n" + finish('blocked')
  ]) }, selector);
  try {
    assert.doesNotMatch(session.agent.state.systemPrompt, /\brlm\./);
    const result = await session.runtime.execute(`assert 'rlm' not in globals()
models = await task.models('deepseek', limit=3)
assert 0 < len(models) <= 3 and all('deepseek' in m.selector for m in models)
h = await task.spawn('analyse', name='analyse')
r = await task.wait(h, timeout=10)
assert r.status == 'blocked' and r.artifact == {'value':[42]}
item, = await task.list()
assert item.name == h.name and item.model == h.model and item.status == r.status
assert (await task.collect(item)).status == r.status
assert (await task.delete(h)).status == r.status
assert await task.list() == []
for timeout in [True, -1, float('nan'), float('inf'), '2', 10**7]:
    try:
        await task.wait(timeout=timeout)
    except ValueError:
        continue
    raise AssertionError(timeout)
from rlm import rlm
old = await rlm.spawn('ancienne cellule', name='ancien')
assert (await task.wait(old)).status == 'blocked'
assert (await rlm.collect(old))[0].status == 'done'
assert (await rlm.delete_subagent(old)).status == 'completed'`);
    assert.equal(result.status, 'ok', result.error?.traceback.join(''));
  } finally { await session.close(); }
});

test('une remise restaurée avant le routage reste lisible sans proposer de note', async () => {
  const session = await AgentSession.start(catalog,selector);
  try {
    const result = await session.runtime.execute(`from harness_task import Remise
import dill
old = Remise.__new__(Remise)
dict.__init__(old, status="done", artifact=42, checks=[], remaining=[])
old.name, old.error, old.answer_text, old.duration_ms = "old", None, None, 12
r = dill.loads(dill.dumps(old))
assert "artifact=42" in repr(r) and r.model is None and r.routing is None
try:
    await r.feedback("accepted")
except ValueError as e:
    assert "unavailable" in str(e)
else:
    raise AssertionError("unexpected feedback")`);
    assert.equal(result.status,'ok',result.error?.traceback.join(''));
  } finally { await session.close(); }
});

test("une remise en arrière-plan ne clôt pas un lot encore en cours", async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream: model =>
    response(model, [++calls === 1 ? finish() + '\nimport asyncio\nawait asyncio.sleep(.3)\nraise ValueError()' : finish('partial')])
  }, selector, undefined, { maxModelCalls: 2, onTrace(event) {
    if (calls === 1 && event.type === 'cell_start') setTimeout(() => session.background('main', String(event.cellId)), 80);
  } });
  await session.run('submit');
  assert.equal(session.result?.status, 'partial');
});
