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
    await assert.rejects(session.run('fail at boundary'), /erreur dans le lot/);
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
    assert.match(instructions, /Utilise le REPL comme un environnement de travail persistant/);
    assert.match(instructions, /variables nommées/);
    assert.match(instructions, /Regroupe dans une même cellule.*nouvelle décision du modèle/);
    assert.match(instructions, /Relis ou recalcule lorsqu’une source a changé/);
    assert.match(instructions, /Un résultat de test concerne la version du code/);
    if (parent) {
      assert.match(instructions, /Pour une tâche sur le dépôt, délègue dès le départ/);
      assert.match(instructions, /un seul worker/);
      assert.match(instructions, /Le worker possède l'exécution et la validation/);
      assert.match(instructions, /sans enquête parallèle sur le même sujet/);
      assert.match(instructions, /sans les rejouer par défaut/);
      assert.doesNotMatch(instructions, /Tu es le worker/);
      return response(model, [`h = await task.spawn('compute result', scope='one value', deliverable='JSON value', success='return computation', partial='missing input', name='worker')
rows = await task.wait(h)
assert rows[0].settled and rows[0].status == 'done'
assert rows[0].result['status'] == 'partial'
assert rows[0].result['checks'] == ['computed']
assert rows[0].result['artifact']['value'] == [42]
assert (await task.collect(h))[0].result == rows[0].result
await rlm.delete_subagent(h)
assert await task.collect() == []
await task.finish(rows[0].result)`]);
    }
    assert.match(instructions, /Tu es le worker/);
    assert.match(instructions, /vérifications proportionnées au changement/);
    assert.match(instructions, /sur la version remise/);
    assert.doesNotMatch(instructions, /h = await task.spawn|Tu es l'interlocuteur principal/);
    assert.match(JSON.stringify(context.messages), /Objectif: compute result.*Périmètre: one value.*Livrable.*Critères.*Retour partiel/s);
    const contract = context.messages.find(m => m.role === 'user');
    assert.deepEqual(contract?.content, [{ type: 'text', text: 'Objectif: compute result\n\nPérimètre: one value\n\nLivrable / format: JSON value\n\nCritères de réussite: return computation\n\nRetour partiel ou bloqué légitime: missing input' }]);
    return response(model, ["import asyncio\nawait asyncio.sleep(0.15)\n" + finish('partial')]);
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { onTrace: e => traces.push(e) });
  await session.run('parent-independent');
  assert.equal(session.result?.status, 'partial');
  assert.deepEqual([...calls], [['main', 1], ['child', 1]]);
  assert.equal(traces.filter(e => e.type === 'model_input').length, 2);
  assert.equal(traces.filter(e => e.type === 'runtime_event' && e.event.event === 'host_request' && e.event.data.type === 'task.wait').length, 1);
});

test('attente au premier plan annulable, aucun appel supplémentaire ni processus survivant', { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const agents: any[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const parent = JSON.stringify(context.messages.find(m => m.role === 'user')).includes('parent-cancel');
    calls.push(parent ? 'main' : 'child');
    return response(model, [parent ? "h = await rlm.spawn('child-wait', name='waiting')\nawait task.wait(h)" : "import asyncio\nawait asyncio.sleep(100)"]);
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
  await assert.rejects(session.run('truncated'), /Limite d’appels|limite de sortie/);
  assert.equal(session.result, undefined);
  assert.equal(calls, 1);
});

for (const status of ['done', 'partial', 'blocked']) test(`task.run transmet la demande courante fidèlement et remet ${status} sans tour parent intermédiaire`, async () => {
  const calls: string[] = [];
  const original = 'Trouver la valeur demandée\nContrainte utilisateur exacte : Ω';
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = context.messages.find(m => m.role === 'user');
    const parent = calls.length === 0;
    calls.push(parent ? 'main' : 'child');
    if (parent) return response(model, ["r = await task.run()\nassert isinstance(r, dict) and 'result' not in r and 'answer_text' not in r\nawait task.finish(r)"]);
    assert.deepEqual(user?.content, [{ type: 'text', text: original }]);
    return response(model, [finish(status)]);
  } }, selector);
  await session.run(original);
  assert.equal(session.result?.status, status);
  assert.deepEqual(calls, ['main', 'child']);
});

test('task.run : erreur technique et réponse classique sont explicites, jamais done fabriqué', async () => {
  let parentCalls = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = JSON.stringify(context.messages.find(m => m.role === 'user'));
    if (user.includes('parent-run-errors')) {
      assert.equal(++parentCalls, 1);
      return response(model, [`from harness_task import TaskRunError
for objective, kind in [('classical', 'unstructured'), ('technical', 'error')]:
    try:
        await task.run(objective)
        assert False, 'must not fabricate a successful envelope'
    except TaskRunError as e:
        assert e.kind == kind
        assert e.answer_text == ('plain answer' if kind == 'unstructured' else None)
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
    assert.doesNotMatch(user, /Critères de réussite|Retour partiel|Périmètre/);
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
    if (!previous.length) return response(model, ["print('x'*6000 + 'child-only')"]);
    assert.equal(previous.length, 1);
    assert.doesNotMatch(JSON.stringify(previous), /child-only/);
    // Bootstrap is cell-1; the child's output is cell-2 in its own runtime.
    return response(model, [`p = await repl.read('cell-2', channel='stdout', offset=6000, limit=100)
assert p['text'] == 'child-only\\n'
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
