import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], code: string, stopReason: "toolUse" | "stop" = "toolUse") {
  const content: AssistantMessage["content"] = stopReason === "toolUse"
    ? [{ type: "toolCall", id: "cell", name: "python_repl", arguments: { code } }] : [{ type: "text", text: code }];
  const message: AssistantMessage = { role: "assistant", content,
    api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}
const request = (messages: Message[]) => { const user = messages.findLast(m => m.role === "user"); return typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join(""); };
const guarded = (stream: StreamFn): StreamFn => (...args) => { try { return stream(...args); } catch (error) { console.error(error); throw error; } };
const finish = (value: string) => `await task.finish(dict(status='done', artifact=${value}, checks=[], remaining=[]))`;

for (const sameLot of [false, true]) test(`shared lots V2 : ${sameLot ? "une réservation, conflit détaillé et identité contrôlée par l’hôte" : "deux écritures indépendantes"}`, { timeout: 20000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-lots-"));
  const seen = new Set<string>();
  const gate = `import asyncio
from pathlib import Path
gate = Path(${JSON.stringify(directory)})
async def wait_for(name):
    async with asyncio.timeout(5):
        while not (gate / name).exists():
            await asyncio.sleep(.01)
`;
  const session = await AgentSession.start({ ...access, stream: guarded((model, context) => {
    const objective = request(context.messages);
    assert.ok(!seen.has(objective), JSON.stringify(context.messages.at(-1)));
    seen.add(objective);
    if (objective === "main") return response(model, `await shared.lots.create('tasks', {'T1': {'note': ''}, 'T2': {'note': ''}})
a = await task.spawn('A', name='A', access={'tasks':'write'})
b = await task.spawn('B', name='B', access={'tasks':'write'})
rows = await task.wait([a, b])
assert all(row.status == 'done' for row in rows), rows
async with shared.lots('tasks', 'T1', 'T2') as lots:
    metadata = {k: lots.metadata(k) for k in ('T1', 'T2')}
    notes = [lots['T1']['note'], lots['T2']['note']]
${finish("{'metadata': metadata, 'notes': notes, 'b': rows[1].artifact}")}`);
    if (objective === "A") return response(model, gate + `async with shared.lots('tasks', 'T1') as lots:
    lots['T1']['note'] = 'par A'
    ${sameLot ? "lots.reserve('T1')" : "assert lots.metadata('T1')['version'] == 1"}
    await wait_for('b-read')
(gate / 'a-committed').touch()
${finish("{}")}`);
    if (!sameLot) return response(model, gate + `async with shared.lots('tasks', 'T2') as lots:
    lots['T2']['note'] = 'par B'
    (gate / 'b-read').touch()
    await wait_for('a-committed')
${finish("{}")}`);
    return response(model, gate + `from harness_shared import bind_shared
from rlm import host_request
actor_b = shared.me
try:
    async with shared.lots('tasks', 'T1') as lots:
        lots.reserve('T1')
        stale = await host_request('shared.lots.begin', dict(space='tasks', ids=['T1']))
        (gate / 'b-read').touch()
        await wait_for('a-committed')
        bind_shared('child:1', {'tasks':'write'})
        forged = await host_request('shared.lots.commit', dict(
            transaction=stale['transaction'], values={'T1': {'note': 'forgée'}},
            actions={'T1':'reserve'}, actor='child:1', versions={'T1':9999}))
        assert not forged['ok'] and forged['error']['kind'] == 'value', forged
        await host_request('shared.abort', dict(transaction=stale['transaction']))
except SharedConflict as error:
    details = error.details
else:
    raise AssertionError('double réservation')
try:
    async with shared.lots('tasks', 'T1') as fresh:
        fresh['T1']['note'] = 'écrasée'
except SharedConflict as error:
    assert error.details[0]['reason'] == 'reserved'
else:
    raise AssertionError('l’autre agent a modifié un lot réservé')
${finish("{'actor': actor_b, 'details': details}")}`);
  }) }, selector);
  try {
    const result = JSON.parse(await session.runTurn("main")).artifact;
    assert.deepEqual(result.notes, sameLot ? ["par A", ""] : ["par A", "par B"]);
    assert.deepEqual(result.metadata, sameLot
      ? { T1: { id: "T1", version: 2, owner: "child:1", state: "reserved" }, T2: { id: "T2", version: 1, owner: null, state: "available" } }
      : { T1: { id: "T1", version: 2, owner: null, state: "available" }, T2: { id: "T2", version: 2, owner: null, state: "available" } });
    if (sameLot) assert.deepEqual(result.b, {
      actor: "child:2",
      details: [{ space: "tasks", id: "T1", reason: "reserved", expectedVersion: 1, currentVersion: 2,
        current: { id: "T1", version: 2, owner: "child:1", state: "reserved" } }],
    });
  } finally { await session.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("team : messages adressés, progression choisie et identité déduite du REPL", { timeout: 20000 }, async () => {
  const seen = new Set<string>();
  const session = await AgentSession.start({ ...access, stream: guarded((model, context) => {
    const objective = request(context.messages);
    assert.ok(!seen.has(objective), JSON.stringify(context.messages.at(-1)));
    seen.add(objective);
    if (objective === "main") return response(model, `await shared.lots.create('tasks', {'T1': {'note': ''}})
a = await task.spawn('A', name='A', team_brief='Analyser T1', access={'tasks':'write'})
b = await task.spawn('B', name='B', team_brief='Aider au diagnostic', access={'tasks':'read'})
c = await task.spawn('C', name='C')
rows = await task.wait([a, b, c])
assert all(row.status == 'done' for row in rows), rows
assert {m['name'] for m in await team.roster()} == {'A', 'B'}
assert await team.messages() == []
${finish("rows[0].artifact")}`);
    if (objective === "nouveau tour") return response(model, `assert await team.roster() == []
assert await team.messages() == []
${finish("{}")}`);
    if (objective === "A") return response(model, `import asyncio
async with shared.lots('tasks', 'T1') as lots:
    lots.reserve('T1')
await team.report('T1 en cours : je cherche les doublons')
async with asyncio.timeout(5):
    while not (messages := await team.messages()):
        await asyncio.sleep(.02)
assert len(messages) == 1
assert await team.messages(after=messages[0]['seq']) == []
${finish("messages[0]")}`);
    if (objective === "B") return response(model, `import asyncio
from rlm import host_request
async with asyncio.timeout(5):
    while True:
        lot = next(row for row in await shared.lots.list('tasks') if row['id'] == 'T1')
        a = next((m for m in await team.roster() if m['id'] == lot['owner'] and m['progress']), None)
        if a:
            break
        await asyncio.sleep(.02)
assert a['brief'] == 'Analyser T1' and a['status'] == 'running'
assert 'T1 en cours' in a['progress']
try:
    await host_request('team.send', {'to': a['id'], 'text': 'Usurpation', 'from': 'main'})
    raise AssertionError('expéditeur fourni par le client accepté')
except RuntimeError:
    pass
await team.send(a['id'], 'T1 : j’ai trouvé un fichier utile.')
${finish("{}")}`);
    return response(model, `assert await team.roster() == []
assert await team.messages() == []
try:
    await team.send('child:1', 'Message non autorisé')
    raise AssertionError('envoi hors équipe accepté')
except RuntimeError:
    pass
${finish("{}")}`);
  }) }, selector);
  try {
    const before = Date.now();
    const { receivedAt, ...message } = JSON.parse(await session.runTurn("main")).artifact;
    const arrived = Date.parse(receivedAt);
    assert.ok(arrived >= before && arrived <= Date.now(), receivedAt);
    assert.deepEqual(message,
      { seq: 1, from: "child:2", to: "child:1", text: "T1 : j’ai trouvé un fichier utile." });
    assert.deepEqual(JSON.parse(await session.runTurn("nouveau tour")).artifact, {});
  } finally { await session.close(); }
});

for (const ending of ["done", "blocked", "texte libre"]) test(`team : rappel espacé, dernier rappel (${ending}) puis silence après lecture`, { timeout: 20000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-team-reminder-"));
  const marker = JSON.stringify(join(directory, "sent"));
  const payload = "INDICE_BENCH_7495";
  const notices: { call: number; kind: unknown; pending: unknown }[] = [];
  let receiverCalls = 0, parentCalls = 0;
  let historyHadNotice = false;
  const session = await AgentSession.start({ ...access, stream: guarded((model, context) => {
    const objective = request(context.messages);
    const serialized = JSON.stringify(context);
    if (objective === "main") {
      assert.equal(++parentCalls, 1, serialized);
      return response(model, `import asyncio
from pathlib import Path
worker = await task.spawn('receiver', team_brief='Audit synthétique')
async with asyncio.timeout(5):
    while not any(m['progress'] for m in await team.roster()):
        await asyncio.sleep(.01)
await team.send(worker, ${JSON.stringify(payload)})
Path(${marker}).touch()
result = await task.wait(worker)
assert result.status == 'done', result
${finish("result.artifact")}`);
    }
    assert.ok(++receiverCalls <= 6, serialized);
    assert.ok(!serialized.includes(payload), "Le corps est resté dans Python");
    assert.equal(serialized.includes("[Team inbox]"), [2, 4, 5].includes(receiverCalls), `appel ${receiverCalls} : ${JSON.stringify(context.messages.at(-1))}`);
    if ([2, 4, 5].includes(receiverCalls)) assert.match(serialized, /Received at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    assert.equal(serialized.includes("Submission deferred once"), receiverCalls === 5);
    switch (receiverCalls) {
      case 1: return response(model, `import asyncio
from pathlib import Path
await team.report('En cours')
async with asyncio.timeout(5):
    while not Path(${marker}).exists():
        await asyncio.sleep(.01)`);
      case 2:
      case 3: return response(model, "checks = globals().get('checks', 0) + 1");
      case 4: return ending === "texte libre" ? response(model, "J’ai terminé mes vérifications.", "stop")
        : response(model, `await task.finish(dict(status='${ending}', artifact={'checks':checks,'read':False}, checks=[], remaining=[]))`);
      case 5: return response(model, "inbox = await team.messages(unread=True)\nassert len(inbox) == 1\nassert await team.messages(unread=True) == []");
      default: return response(model, finish("{'checks': checks, 'read': len(inbox) > 0}"));
    }
  }) }, selector, undefined, { teamReminderEvery: 2, maxModelCalls: 9, onTrace(event) {
    if (event.type === "team_notice") notices.push({ call: receiverCalls + 1, kind: event.kind, pending: event.pending });
  }, onWorkerClosing(agent) {
    historyHadNotice = JSON.stringify(agent.state.messages).includes("[Team inbox]");
    return Promise.resolve();
  } });
  try {
    assert.deepEqual(JSON.parse(await session.runTurn("main")).artifact, { checks: 2, read: true });
    assert.equal(historyHadNotice, false);
    assert.deepEqual(notices, [
      { call: 2, kind: "arrival", pending: 1 },
      { call: 4, kind: "reminder", pending: 1 },
      { call: 5, kind: "finish", pending: 1 },
    ]);
  } finally { await session.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("shared Python : syntaxe native, rollback, nested values, types et copies locales", async () => {
  const session = await AgentSession.start(access, selector);
  try {
    const result = await session.runtime.execute(`async with shared('tasks', 'infos') as env:
    env.tasks = [1]
    env.infos = {'nested': {'n': 1}}
async with shared('tasks', 'infos') as env:
    env.tasks += [2, 3]
    del env.tasks[0]
    env.infos['nested']['n'] += 1
saved = env.tasks
saved.append(99)
try:
    async with shared('tasks') as env:
        env.tasks.clear()
        raise ValueError('rollback')
except ValueError:
    pass
for invalid in [float('nan'), 2**60, object(), (i for i in range(2))]:
    try:
        async with shared('tasks') as env:
            env.tasks.append(invalid)
        raise AssertionError('type accepté')
    except SharedValueError:
        pass
async with shared('tasks', 'infos') as env:
    assert env.tasks == [2, 3] and env.infos['nested']['n'] == 2
print('ok')`);
    assert.equal(result.status, "ok", JSON.stringify(result.error));
    assert.equal(result.stdout, "ok\n");
    assert.ok(session.resources.skills.some(s => s.name === "shared-repl"));
  } finally { await session.close(); }
});

test("shared : fork historique, alias local, droits limités et worker sans accès implicite", { timeout: 30000 }, async () => {
  const seen = new Set<string>();
  const session = await AgentSession.start({ ...access, stream: guarded((model, context) => {
    const objective = request(context.messages);
    assert.ok(!seen.has(objective), `appel inattendu après erreur : ${objective}\n${JSON.stringify(context.messages.at(-1))}`);
    seen.add(objective);
    if (objective === "main") return response(model, `parent_value = 41
alias = shared
async with shared('brief', 'tasks', 'infos') as env:
    env.brief = 'ancien'
    env.tasks = []
    env.infos = {}
cp = await task.checkpoint('base')
async with shared('brief') as env:
    env.brief = 'courant'
h = await task.fork('branche', at=cp, access={'brief':'read', 'tasks':'write', 'infos':'append'})
r = await task.wait(h)
assert r.status == 'done', r
assert parent_value == 41
worker = await task.run('sans accès')
assert worker.status == 'done', worker
worker2 = await task.run('append', access={'infos':'append'})
assert worker2.status == 'done', worker2
async with shared('brief', 'tasks', 'infos') as env:
    assert env.brief == 'courant' and env.tasks == ['branche'] and env.infos == {'a':1, 'b':2}
${finish("{'ok':True}")}`);
    if (objective === "branche") return response(model, `assert parent_value == 41
parent_value = 99
assert alias.me == shared.me and shared.me != 'main'
async with alias('brief', 'tasks', 'infos') as env:
    assert env.brief == 'courant'
    env.tasks.append('branche')
    env.infos['a'] = 1
try:
    async with shared('brief','tasks') as env:
        env.brief = 'interdit'
        env.tasks.clear()
    raise AssertionError('écriture read autorisée')
except SharedPermissionError:
    pass
from harness_shared import bind_shared
bind_shared('main', {'brief':'write'})
try:
    async with shared('brief') as env:
        env.brief = 'identité falsifiée'
    raise AssertionError('identité Python utilisée comme autorité')
except SharedPermissionError:
    pass
try:
    from harness_task import Task
    await Task().fork('interdit')
    raise AssertionError('délégation leaf autorisée')
except Exception as error:
    assert 'Leaf agent' in str(error)
${finish("{'ok':True}")}`);
    if (objective === "sans accès") return response(model, `try:
    async with shared('infos') as env:
        pass
    raise AssertionError('accès implicite')
except SharedPermissionError:
    pass
${finish("{'ok':True}")}`);
    return response(model, `async with shared('infos') as env:
    env.infos['b'] = 2
try:
    async with shared('infos') as env:
        del env.infos['a']
    raise AssertionError('suppression append autorisée')
except SharedPermissionError:
    pass
${finish("{'ok':True}")}`);
  }) }, selector);
  try { assert.deepEqual(JSON.parse(await session.runTurn("main")).artifact, { ok: true }); }
  finally { await session.close(); }
});

for (const count of [2, 4]) test(`shared : ${count} Python en parallèle, conflit forcé et réexamen`, { timeout: 30000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'harness-shared-gate-'));
  const firstCalls = new Set<string>();
  const session = await AgentSession.start({ ...access, stream: guarded((model, context) => {
    const objective = request(context.messages);
    assert.ok(!firstCalls.has(objective), JSON.stringify(context.messages.at(-1)));
    firstCalls.add(objective);
    if (objective === "main") return response(model, `async with shared('counter') as env:
    env.counter = {'n':0}
handles = [await task.spawn('worker-' + str(i), access={'counter':'write'}) for i in range(${count})]
rows = await task.wait(handles)
assert all(r.status == 'done' for r in rows), rows
async with shared('counter') as env:
    assert env.counter['n'] == ${count}, env.counter
conflicts = sum(r.artifact['conflicts'] for r in rows)
assert conflicts >= ${count - 1}, conflicts
${finish("{'count':env.counter['n'], 'conflicts':conflicts}")}`);
    return response(model, `import asyncio, time
from pathlib import Path
gate = Path(${JSON.stringify(directory)})
conflicts = 0
for attempt in range(20):
    try:
        async with shared('counter') as env:
            env.counter['n'] += 1
            if attempt == 0:
                (gate / shared.me.replace(':','-')).touch()
                deadline = time.monotonic() + 10
                while len(list(gate.iterdir())) < ${count}:
                    assert time.monotonic() < deadline, 'barrière expirée'
                    await asyncio.sleep(.01)
        break
    except SharedConflict:
        conflicts += 1
        await asyncio.sleep(.01)
else:
    raise AssertionError('reprises épuisées')
${finish("{'conflicts':conflicts}")}`);
  }) }, selector);
  try { assert.equal(JSON.parse(await session.runTurn("main")).artifact.count, count); }
  finally { await session.close(); rmSync(directory, { recursive: true, force: true }); }
});
