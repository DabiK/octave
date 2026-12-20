import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import { SessionLog } from "../src/session-log.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function reply(model: Model<Api>, codes: string[], text = "fini") {
  const stopReason = codes.length ? "toolUse" : "stop";
  const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(), usage,
    content: codes.length ? codes.map((code, i) => ({ type: "toolCall", id: `c${i}`, name: "python_repl", arguments: { code } })) : [{ type: "text", text }] };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}

const FINISH = "await task.finish(dict(status='done', artifact={'ok': True}, checks=['cellules exécutées'], remaining=[]))";

/** Exécute les cellules du principal dans un vrai Python. Les workers jouent `worker` (par défaut, remettent aussitôt). Une cellule du principal en erreur fait échouer le test. */
async function principal(cells: string[], options: SessionOptions = {}, worker: (model: Model<Api>, request: string) => ReturnType<typeof reply> = model => reply(model, [FINISH])) {
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const request = JSON.stringify(context.messages.find(message => message.role === "user"));
    if (!request.includes("principal-facades")) return worker(model, request);
    return reply(model, context.messages.some(message => message.role === "toolResult") ? [] : [...cells, FINISH]);
  } }, selector, undefined, options);
  try {
    const failure = await session.run("principal-facades").then(() => undefined, (error: unknown) => error);
    const failed = session.agent.state.messages.filter(message => message.role === "toolResult" && message.isError);
    assert.deepEqual(failed.map(message => JSON.stringify(message.content)), []);
    assert.equal(failure, undefined);
    assert.equal(session.result?.status, "done");
  } finally {
    await session.close();
  }
}

test("les retours des façades se lisent par attribut et par clé", { timeout: 20_000 }, async () => {
  await principal([`from rlm.repl import current_cell_id
premiere = current_cell_id()
print('bonjour façade')`, `from harness_record import Record
h = await task.spawn('mission enfant', name='enfant')
await task.wait(h)
retours = {}
retours['enfants'] = (await task.list())[0]
retours['page'] = await repl.read(premiere)
commande = await process.start('true')
await commande.wait(timeout=10)
retours['commande'] = await commande.status()
retours['liste'] = (await process.list())[0]
retours['point'] = await task.checkpoint('avant')
for nom, r in retours.items():
    assert isinstance(r, Record), (nom, type(r))
    assert r.keys(), nom
    for champ in r:
        assert getattr(r, champ) == r[champ], (nom, champ)
    assert type(r.to_dict()) is dict, nom
    assert type(r).__name__ + '(' in repr(r), nom
long_text = 'x' * 500
assert long_text in repr(Record(text=long_text, rows=list(range(20)))) and '19]' in repr(Record(rows=list(range(20))))
async with shared('etat') as env:
    env.etat = retours['commande']
async with shared('etat') as env:
    assert env.etat == retours['commande'].to_dict()
assert retours['enfants'].name == 'enfant' and retours['enfants']['name'] == 'enfant'
assert 'bonjour façade' in retours['page'].text and retours['page'].next is None
assert retours['commande'].pid == commande.pid == retours['liste']['pid']`]);
});

test("un champ absent nomme les champs disponibles", { timeout: 20_000 }, async () => {
  await principal([`from harness_record import record
r = record({'statut': 'ok', 'lots': [{'id': 'T1'}]})
assert r.lots[0].id == 'T1' and r.to_dict() == {'statut': 'ok', 'lots': [{'id': 'T1'}]}
try:
    r.status
except AttributeError as erreur:
    assert "'status'" in str(erreur) and 'statut, lots' in str(erreur), erreur
else:
    raise AssertionError('champ absent accepté')
assert not hasattr(r, 'absent') and 'statut' in dir(r)`]);
});

test("une remise garde ses métadonnées hors des champs transmis", { timeout: 20_000 }, async () => {
  await principal([`import json, pickle
from harness_record import Record
from harness_task import Remise
r = await task.run('mission enfant', name='enfant')
assert isinstance(r, Remise) and isinstance(r, Record)
assert sorted(json.loads(json.dumps(r))) == ['artifact', 'checks', 'remaining', 'status']
assert r.to_dict() == {'status': 'done', 'artifact': {'ok': True}, 'checks': ['cellules exécutées'], 'remaining': []}
assert r.name == 'enfant' and r.error is None and r.duration_ms >= 0
assert r.status == r['status'] == 'done' and r.artifact['ok'] is True
r.note = 'relu'
assert r.note == 'relu' and sorted(r) == ['artifact', 'checks', 'remaining', 'status']
try:
    r.absent
except AttributeError as erreur:
    assert 'answer_text' in str(erreur), erreur
copie = pickle.loads(pickle.dumps(r))
assert copie == r and copie.name == 'enfant' and sorted(copie) == sorted(r)`]);
});

test("chaque façade se présente et documente ses méthodes", { timeout: 20_000 }, async () => {
  await principal([`import inspect
facades = dict(task=task, team=team, repl=repl, process=process, web=web, user=user, shared=shared, decide=decide)
for nom, facade in facades.items():
    assert type(facade).__doc__ and type(facade).__doc__.strip(), nom
    for methode, valeur in inspect.getmembers(type(facade), inspect.isfunction):
        if not methode.startswith('_'):
            assert valeur.__doc__ and valeur.__doc__.strip(), f'{nom}.{methode} sans documentation'
assert type(shared.lots).__doc__ and repr(shared.lots).startswith('shared.lots') and 'print(shared.lots)' in repr(shared)
for nom in ('task', 'team', 'repl', 'process', 'web', 'user', 'decide'):
    fiche = repr(facades[nom])
    assert fiche.startswith(nom) and f'{nom}.' in fiche and len(fiche) < 1200, (nom, fiche)
assert 'task.fork' in repr(task) and 'task.finish' in repr(task) and 'help(task.spawn)' in repr(task)
commande = await process.start('true')
question_doc = type(commande).__doc__
assert question_doc and 'j.wait' in question_doc
await commande.wait(timeout=10)`]);
});

test("une erreur d'usage dit en français quoi fournir", { timeout: 20_000 }, async () => {
  await principal([`async def refuse(appel, genre, *fragments):
    try:
        await appel()
    except genre as erreur:
        for fragment in fragments:
            assert fragment in str(erreur), (fragment, str(erreur))
    else:
        raise AssertionError('appel invalide accepté')
await refuse(lambda: task.wait(object()), TypeError, 'task.spawn', 'task.list()')
await refuse(lambda: task.run(''), ValueError, 'objective must be nonempty text')
await refuse(lambda: task.spawn('mission', model=''), ValueError, 'Omit model', 'task.models()')
await refuse(lambda: task.spawn('mission', scope=''), ValueError, 'scope', 'nonempty text')
await refuse(lambda: task.wait('enfant', timeout=-1), ValueError, 'timeout must be between 0 and', 'With no timeout')
await refuse(lambda: task.fork('mission', workspace='ailleurs'), ValueError, "workspace must be 'shared' or 'isolated'")
await refuse(lambda: task.checkpoint(''), ValueError, 'name must be nonempty text')
await refuse(lambda: bash('true', timeout=-1), ValueError, 'timeout must be a positive number of seconds')
await refuse(lambda: process.start(''), ValueError, 'command must be a nonempty string')
await refuse(lambda: wait_any(), ValueError, 'sources requires')
await refuse(lambda: web.search('', limit=3), ValueError, 'query must be nonempty text')
await refuse(lambda: decide({'a': 1}), ValueError, 'choices or questions')
await refuse(lambda: decide({'a': 1}, choices=['seul']), ValueError, 'choices requires')
try:
    process.get(-1)
except KeyError as erreur:
    assert 'process.list()' in str(erreur), erreur
else:
    raise AssertionError('pid inconnu accepté')`]);
});

test("un paquet du dossier de lancement s'importe sans modifier sys.path", { timeout: 20_000 }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "harness-facades-"));
  try {
    await writeFile(join(cwd, "paquet_du_projet.py"), "VALEUR = 'projet'\n");
    await writeFile(join(cwd, "json.py"), "raise RuntimeError('la bibliothèque standard est masquée')\n");
    await principal([`import os, sys
import paquet_du_projet, json
assert paquet_du_projet.VALEUR == 'projet'
assert json.dumps([1]) == '[1]'
assert sys.path[-1] == os.getcwd() and sys.path.count(os.getcwd()) == 1`], { cwd, resourceDiscovery: "none" });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("le retour de task.finish se lit comme la remise soumise", { timeout: 20_000 }, async () => {
  await principal([`r = await task.run('mission enfant', name='enfant')
assert r.status == 'done', (repr(r), r.error)
assert r.artifact['ok'] is True and len(r.artifact['texte']) == 5000 and r.checks == ['relu']`], {}, model => reply(model, [`soumis = await task.finish(dict(status='done', artifact={'ok': True, 'texte': 'x' * 5000}, checks=['relu'], remaining=[]))
print('status:', soumis.status, soumis.pending)
assert soumis.pending is True and soumis['status'] == 'done' and soumis.checks == ['relu'] and soumis.remaining == []
assert soumis.artifact['ok'] is True and len(soumis.artifact['texte']) == 5000
affichage = repr(soumis)
assert 'pending=True' in affichage and "status='done'" in affichage and len(affichage) < 400, affichage
assert 'pending' in type(soumis).__doc__ and 'batch' in type(soumis).__doc__`]));
});

test("une remise annulée par une erreur du lot en donne la raison", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "harness-facades-journal-"));
  const secret = "jeton-tres-prive-8191";
  const log = new SessionLog({ root, mode: "one-shot", model: selector, secrets: [secret] });
  try {
    await principal([`r = await task.run('mission enfant', name='enfant')
assert r.status == 'error', repr(r)
for fragment in ('task.finish', 'cell-2', 'Fuite'):
    assert fragment in r.error, (fragment, r.error)
assert '-'.join(['texte', 'prive']) not in r.error, r.error
assert r['error'] == r.get('error') == r.error and 'error' not in r and sorted(r) == ['artifact', 'checks', 'remaining', 'status']
affichage = repr(r)
assert 'error=' in affichage and 'task.finish' in affichage and 'Fuite' in affichage, affichage`], { onTrace: log.onTrace, onAgent: log.onAgent },
    model => reply(model, [`${FINISH}\nraise type('Fuite-${secret}', (Exception,), {})('-'.join(['texte', 'prive', 'de', 'l', 'exception']))`]));
    log.finish("finished");
    const raw = readFileSync(log.path, "utf8");
    const events = raw.trim().split("\n").map(line => JSON.parse(line));
    for (const fragment of [secret, "texte-prive"]) assert.ok(!raw.includes(fragment), fragment + " : " + raw.split("\n").find(line => line.includes(fragment)));
    const python = events.find(event => event.type === "python_error" && event.agentId === "child:1");
    assert.match(python?.data.errorType, /^Fuite-\[REDACTED\]$/);
    const settled = events.find(event => event.type === "agent_settled" && event.agentId === "child:1");
    assert.equal(settled?.data.status, "error");
    assert.match(settled?.data.error.text, /task\.finish.*cell-2.*Fuite-\[REDACTED\]/s);
  } finally {
    log.finish("finished");
    await rm(root, { recursive: true, force: true });
  }
});

test("une réponse libre se lit dans l'affichage de la remise", { timeout: 20_000 }, async () => {
  const report = "Rapport libre : " + "constat ".repeat(200);
  await principal([`r = await task.run('mission enfant', name='enfant')
assert r.status == 'unstructured' and r.answer_text == ${JSON.stringify(report)}
assert r['answer_text'] == r.get('answer_text') == r.answer_text and r.get('absent', 'défaut') == 'défaut'
affichage = repr(r)
assert "status='unstructured'" in affichage and "answer_text='Rapport libre : constat" in affichage, affichage
assert len(affichage) < 600 and str(len(r.answer_text)) in affichage and 'r.answer_text' in affichage, affichage
assert 'answer_text' not in repr(await task.run('mission enfant structurée', name='structure'))`], {},
    (model, request) => request.includes("structurée") ? reply(model, [FINISH]) : reply(model, [], report));
});

test("une attente longue de worker s'écrit sans délai plafonné", { timeout: 20_000 }, async () => {
  const prompts: string[] = [];
  await principal([`h = await task.spawn('mission enfant', name='enfant')
assert (await task.wait(h, timeout=45)).status == 'unstructured'
assert (await task.wait([h], timeout=3600))[0].status == 'unstructured'
evenement = await wait_any(h, timeout=120)
assert evenement.source is h and evenement.result.status == 'unstructured'
for valeur in (-1, float('nan'), float('inf'), True, '2'):
    try:
        await task.wait(h, timeout=valeur)
    except ValueError as erreur:
        assert 'With no timeout' in str(erreur), str(erreur)
    else:
        raise AssertionError(valeur)
assert '30' not in task.wait.__doc__ and 'With no timeout' in task.wait.__doc__
assert 'With no timeout' in wait_any.__doc__`], { onAgent: agent => prompts.push(agent.state.systemPrompt) }, model => reply(model, []));
  const main = prompts[0]!;
  assert.doesNotMatch(main, /0 to 30|wait_any\(\*sources, timeout=30\)/);
  assert.match(main, /e = await wait_any\(\*sources\) waits/);
  assert.match(main, /r = await task\.wait\(h\) waits indefinitely for the result/);
});

test("une écriture hors des espaces ouverts dit quoi écrire", { timeout: 20_000 }, async () => {
  await principal([`from harness_shared import SharedValueError
async with shared('demo_lot1') as env:
    env.demo_lot1 = {'objective': 'initial'}
async def refuse(espaces, ecrire, *fragments):
    try:
        async with shared(*espaces) as env:
            ecrire(env)
    except SharedValueError as erreur:
        for fragment in fragments:
            assert fragment in str(erreur), (fragment, str(erreur))
    else:
        raise AssertionError('écriture acceptée')
def objectif(env):
    env.objective = 'nouveau'
await refuse(['demo_lot1'], objectif, 'objective', "env.demo_lot1['objective'] = …", "shared('objective')")
await refuse(['vide'], objectif, "env.vide = {'objective': …}")
await refuse(['demo_lot1', 'vide'], objectif, 'opened demo_lot1, vide', "env.demo_lot1['objective'] = …")
async with shared('demo_lot1') as env:
    try:
        env.objective
    except AttributeError as erreur:
        assert "env.demo_lot1['objective']" in str(erreur), str(erreur)
    else:
        raise AssertionError('lecture acceptée')
    assert env.demo_lot1['objective'] == 'initial'
    env.demo_lot1['objective'] = 'nouveau'
async with shared('demo_lot1') as env:
    assert env.demo_lot1 == {'objective': 'nouveau'}`]);
});
