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
function response(model: Parameters<StreamFn>[0], code: string) {
  const message: AssistantMessage = { role: "assistant", content: [{ type: "toolCall", id: "cell", name: "python_repl", arguments: { code } }],
    api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: "toolUse", message }); stream.end(); });
  return stream;
}
const request = (messages: Message[]) => { const user = messages.findLast(m => m.role === "user"); return typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join(""); };
const guarded = (stream: StreamFn): StreamFn => (...args) => { try { return stream(...args); } catch (error) { console.error(error); throw error; } };
const finish = (value: string) => `await task.finish(dict(status='done', artifact=${value}, checks=[], remaining=[]))`;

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
    await task.fork('interdit')
    raise AssertionError('délégation leaf autorisée')
except Exception as error:
    assert 'leaf' in str(error)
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
