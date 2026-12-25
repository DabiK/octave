import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession, FORK_NOTICE } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import { ForkWorkspace } from "../src/fork-workspace.ts";
import { localKernel } from "../src/infra/local-kernel.ts";
import type { KernelLaunch, KernelProcess } from "../src/ports/kernel.ts";
import { PassThrough } from "node:stream";
import { childSandbox } from "../src/child-sandbox.ts";
import { FORK_API } from "../src/agent-instructions.ts";
import { SessionLog } from "../src/session-log.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop" = "toolUse") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}
/** The loop reports a throwing stream as a generic provider failure: keep the real assertion visible. */
const guarded = (stream: StreamFn): StreamFn => (...args) => { try { return stream(...args); } catch (error) { console.error(error); throw error; } };
const cell = (id: string, code: string): AssistantMessage["content"][number] => ({ type: "toolCall", id, name: "python_repl", arguments: { code } });
const lastUser = (messages: Message[]) => { const user = messages.findLast(m => m.role === "user");
  return typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join(""); };
const finish = (expression: string) => `await task.finish(dict(status='done', artifact={'value': ${expression}}, checks=[], remaining=[]))`;
const text = (message: Message | undefined) => JSON.stringify(message?.content);

test("fork : même préfixe que le parent, copie isolée des variables, trois remises dépilées", { timeout: 30000 }, async () => {
  const traces: Record<string, unknown>[] = [], sessions = new Map<string, Set<string | undefined>>();
  let parentCalls = 0, parentBeforeFork: Message[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    const request = lastUser(context.messages);
    (sessions.get(request) ?? sessions.set(request, new Set()).get(request)!).add(options?.sessionId);
    if (request === "demande") {
      parentCalls++;
      if (parentCalls === 1) return response(model, [cell("explore", "data = {'k': [1, 2, 3]}\nsecret = 41\ndef double(n):\n    return n * 2\nprint('exploration faite')")]);
      if (parentCalls === 2) {
        parentBeforeFork = structuredClone(context.messages);
        return response(model, [cell("forks", `handles = [await task.fork('tâche ' + letter, name=letter) for letter in 'abc']
assert all(h.kind == 'fork' and h.skipped == [] for h in handles)
rows = await task.wait(handles)
values = [row.artifact['value'] for row in rows]
assert secret == 41 and data == {'k': [1, 2, 3]}, 'les branches ne modifient pas le parent'
import glob, tempfile
assert glob.glob(tempfile.gettempdir() + '/harness-fork-*') == [], 'copies des branches supprimées après usage'
print(values)`)]);
      }
      assert.match(text(context.messages.at(-1)), /\[138, 139, 140\]/);
      return response(model, [cell("end", finish("values"))]);
    }
    // First and only model call of a branch.
    const letter = request.at(-1)!;
    assert.match(request, /^tâche [abc]$/);
    const n = parentBeforeFork.length;
    assert.deepEqual(context.messages.slice(0, n), parentBeforeFork, "préfixe identique au parent");
    assert.equal(context.messages.length, n + 3);
    assert.equal(context.messages[n]?.role, "assistant");
    assert.match(text(context.messages[n]), /task\.fork/);
    const result = context.messages[n + 1];
    assert.ok(result?.role === "toolResult" && result.toolCallId === "forks" && !result.isError);
    assert.equal(text(result), JSON.stringify([{ type: "text", text: FORK_NOTICE }]));
    return response(model, [cell(`work-${letter}`, `assert secret == 41 and data == {'k': [1, 2, 3]} and double(2) == 4
assert 'handles' not in globals(), 'état de la cellule en cours non copié à moitié'
page = await repl.read('cell-2', channel='stdout', offset=0, limit=100)
assert 'exploration faite' in str(page)
secret += ord(${JSON.stringify(letter)})
data['k'].clear()
try:
    from harness_task import Task
    await Task().fork('interdit')
    raise AssertionError('une branche ne délègue pas')
except Exception as error:
    assert 'Leaf agent' in str(error), error
${finish("secret")}`)]);
  } }, selector, undefined, { onTrace: event => traces.push(event) });
  try {
    assert.ok(session.agent.state.systemPrompt.includes(FORK_API));
    assert.deepEqual(JSON.parse(await session.runTurn("demande")).artifact.value, [138, 139, 140]);
    const admitted = traces.filter(e => e.type === "child_admitted");
    assert.deepEqual(admitted.map(e => [e.kind, e.base, e.name, e.access]), [["fork", "tip", "a", {}], ["fork", "tip", "b", {}], ["fork", "tip", "c", {}]]);
    // Default: branches reuse the parent's provider session.
    assert.deepEqual([...sessions.get("tâche a")!], [session.agent.sessionId]);
    // The branch continues the parent's cell numbering: bootstrap, explore, forks, then its own cell.
    const branchCells = traces.filter(e => e.type === "cell_start" && e.agentId === "child:1").map(e => e.cellId);
    assert.equal(branchCells.at(-1), "cell-4");
    assert.equal((await session.runtime.execute("assert secret == 41")).status, "ok");
  } finally { await session.close(); }
});

test("checkpoint : la branche repart du point figé, sans la suite du parent, et signale le non copiable", { timeout: 30000 }, async () => {
  let parentCalls = 0;
  const seen: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context, options) => {
    const request = lastUser(context.messages);
    if (request === "demande") {
      parentCalls++;
      if (parentCalls === 1) return response(model, [cell("base", "lock = (i for i in range(3))\nx = 1\ncp = await task.checkpoint('base')\nassert cp.name == 'base' and cp.skipped == ['lock'], cp")]);
      const previous = context.messages.at(-1);
      if (previous?.role === "toolResult") assert.equal(previous.isError, false, text(previous));
      if (parentCalls === 2) return response(model, [cell("later", "x = 2\nprint('SUITE-DU-PARENT')")]);
      if (parentCalls === 3) return response(model, [cell("branch", `try:
    await task.fork('rien', at='inconnu')
    raise AssertionError('checkpoint inconnu accepté')
except Exception as error:
    assert 'Unknown checkpoint' in str(error), error
h = await task.fork('depuis base', at=cp)
row = await task.wait(h)
again = await task.wait(await task.fork('depuis base', at='base', name='second'))
assert x == 2
${finish("[row.artifact['value'], again.artifact['value'], h.skipped]")}`)]);
      throw new Error("appel parent inattendu");
    }
    assert.equal(request, "depuis base");
    assert.notEqual(options?.sessionId, session.agent.sessionId, "forkSession fresh");
    // Only the appended user message carries a per-branch clock value.
    seen.push(JSON.stringify(context.messages, (key, value) => key === "timestamp" ? undefined : value));
    assert.doesNotMatch(seen.at(-1)!, /SUITE-DU-PARENT/);
    const result = context.messages.at(-2);
    assert.ok(result?.role === "toolResult" && result.toolCallId === "base");
    assert.match(text(result), /Variables not copied: lock\./);
    return response(model, [cell("work", `assert x == 1 and 'lock' not in globals()\n${finish("x")}`)]);
  }) }, selector, undefined, { forkSession: "fresh" });
  try {
    assert.deepEqual(JSON.parse(await session.runTurn("demande")).artifact.value, [1, 1, ["lock"]]);
    assert.equal(seen.length, 2);
    assert.equal(seen[0], seen[1], "deux branches du même checkpoint partagent exactement le même préfixe");
  } finally { await session.close(); }
});

test("fork depuis la deuxième cellule du lot : la sortie et la remise de la première sont conservées", { timeout: 30000 }, async () => {
  let parentCalls = 0, branches = 0;
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context) => {
    const request = lastUser(context.messages);
    if (request === "remise à copier") return response(model, [cell("worker", finish("'seed-' * 1000"))]);
    if (request === "demande") {
      if (++parentCalls === 1) return response(model, [cell("first", `found = 'MARQUEUR-1'
print(found)
seed = await task.run('remise à copier', name='seed')
assert 'seed-' in repr(seed) and len(repr(seed)) < 240
assert seed.artifact['value'] == 'seed-' * 1000`),
        cell("second", `row = await task.wait(await task.fork('branche'))\n${finish("row.artifact['value']")}`)]);
      throw new Error("appel parent inattendu");
    }
    branches++;
    const results = context.messages.filter(message => message.role === "toolResult");
    assert.deepEqual(results.map(message => message.toolCallId), ["first", "second"]);
    assert.match(text(results[0]), /MARQUEUR-1/);
    assert.ok(text(results[1]).includes("Fork: "));
    return response(model, [cell("work", `from harness_task import Remise
assert isinstance(seed, Remise) and seed.status == 'done' and seed.name == 'seed'
assert seed.artifact['value'] == 'seed-' * 1000
assert seed.duration_ms >= 0 and not hasattr(seed, 'unknown_attribute')
${finish("found")}`)]);
  }) }, selector);
  try {
    assert.equal(JSON.parse(await session.runTurn("demande")).artifact.value, "MARQUEUR-1");
    assert.equal(branches, 1);
  } finally { await session.close(); }
});

async function isolatedSession(t: TestContext, parent: string, branch: string, { onTrace, copiesKept = false }: Pick<SessionOptions, "onTrace"> & { copiesKept?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "octave-test-projet-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  mkdirSync(join(root, "src"));
  const file = join(root, "src", "base.txt");
  writeFileSync(file, "index");
  writeFileSync(join(root, ".gitignore"), "ignore.txt\n");
  writeFileSync(join(root, "supprimé"), "avant");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base");
  writeFileSync(file, "index modifié");
  git("add", ".");
  const index = git("ls-files", "--stage");
  writeFileSync(file, "local");
  unlinkSync(join(root, "supprimé"));
  writeFileSync(join(root, "libre.txt"), "libre");
  writeFileSync(join(root, "ignore.txt"), "privé");
  const copies: string[] = [];
  let turns = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const request = lastUser(context.messages);
    if (request === "parent") {
      if (++turns === 1) return response(model, [cell("parent", `from pathlib import Path
p = Path('base.txt')
${parent}
${finish("42")}`)]);
      return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    }
    if (context.messages.at(-1)?.role === "toolResult") return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    return response(model, [cell("work", `from pathlib import Path
assert Path('base.txt').read_text() == 'local'
assert Path('../libre.txt').read_text() == 'libre'
assert not Path('../ignore.txt').exists() and not Path('../supprimé').exists()
p = Path('base.txt')
${branch}
${finish("str(Path.cwd())")}`)]);
  } }, selector, undefined, { cwd: join(root, "src"), resourceDiscovery: "none", onTrace, onAgent(_agent, id, runtime) {
    if (id !== "main") copies.push(runtime.cwd);
  } });
  try {
    const answer = await session.runTurn("parent");
    assert.equal(session.result?.status, "done", answer);
    assert.equal(git("ls-files", "--stage"), index);
    assert.ok(copies.length > 0 && copies.every(path => existsSync(path) === copiesKept));
    assert.equal(new Set(copies).size, copies.length);
    return root;
  } finally { await session.close(); }
}

test("une branche isolée hérite des fichiers locaux et seule sa différence choisie revient au parent", async t => {
  const root = await isolatedSession(t, `cp = await task.checkpoint("depart")
a = await task.fork("a", at=cp, workspace="isolated")
b = await task.fork("b", workspace="isolated")
ra, rb = await task.wait([a,b])
assert ra.status == rb.status == "done", (ra, rb, ra.answer_text, rb.answer_text)
assert Path(a.session_dir).samefile(ra.artifact["value"])
assert a.session_dir != b.session_dir and p.read_text() == "local"
diff = await task.diff(a)
assert "+version a" in diff and "index modifié" not in diff and "ignore.txt" not in diff, diff
assert "+version b" in await task.diff(b)
await task.discard(b)
assert not Path(b.session_dir).exists() and p.read_text() == "local"
Path("autre").write_text("parent")
await task.merge(a)
assert not Path(a.session_dir).exists()
assert p.read_text() == "version a" and Path("autre").read_text() == "parent"
assert not Path("../libre.txt").exists()
assert Path("fichier spécial").read_bytes() == bytes([0,1,255])`, `p.write_text("version " + await task.request())
Path("../libre.txt").unlink()
Path("fichier spécial").write_bytes(bytes([0,1,255]))`);
  assert.equal(readFileSync(join(root, "src/base.txt"), "utf8"), "version a");
});

test("un conflit sur un fichier du parent empêche toute application de la branche", async t => {
  const root = await isolatedSession(t, `a = await task.fork("a", workspace="isolated")
assert (await task.wait(a)).status == "done"
p.write_text("autre travail")
try:
    await task.merge(a)
    raise AssertionError("fusion inattendue")
except Exception as exc:
    assert "conflict" in str(exc).lower(), exc
assert "branche" in await task.diff(a)
assert p.read_text() == "autre travail" and not Path("ajout").exists()`, `p.write_text("branche")
Path("ajout").write_text('addition')`);
  assert.equal(readFileSync(join(root, "src/base.txt"), "utf8"), "autre travail");
});

test("une branche isolée active refuse la fusion puis disparaît après annulation et suppression", async t => {
  await isolatedSession(t, `a = await task.fork("a", workspace="isolated")
try:
    await task.merge(a)
    raise AssertionError("fusion inattendue")
except Exception as exc:
    assert "task.wait" in str(exc), exc
import asyncio
for _i in range(300):
    if Path(a.session_dir, "prêt").exists(): break
    await asyncio.sleep(0.02)
assert Path(a.session_dir, "prêt").exists()
assert (await task.delete(a)).status == "cancelled"
assert not Path(a.session_dir).exists() and not Path("prêt").exists()
assert await task.list() == []`, `import asyncio
Path("prêt").touch()
await asyncio.sleep(60)`);
});

test("une copie isolée qui contient un dossier en lecture seule est fusionnée puis effacée", async t => {
  const root = await isolatedSession(t, `a = await task.fork("a", workspace="isolated")
b = await task.fork("b", workspace="isolated")
assert all(r.status == "done" for r in await task.wait([a, b]))
await task.merge(a)`, `p.write_text("version a")
Path("cache/mod").mkdir(parents=True)
Path("cache/mod/f").write_text("x")
Path("cache/mod").chmod(0o555)`);
  assert.equal(readFileSync(join(root, "src/base.txt"), "utf8"), "version a");
});

test("une copie isolée impossible à effacer ne change ni la fusion faite ni la réponse du tour", async t => {
  const traces: Record<string, unknown>[] = [];
  const dispose = ForkWorkspace.prototype.dispose;
  const kept: ForkWorkspace[] = [];
  t.mock.method(ForkWorkspace.prototype, "dispose", async function (this: ForkWorkspace) { kept.push(this); throw new Error("EBUSY"); });
  t.after(async () => { for (const workspace of kept) await dispose.call(workspace); });
  const root = await isolatedSession(t, `a = await task.fork("a", workspace="isolated")
b = await task.fork("b", workspace="isolated")
await task.wait([a, b])
await task.merge(a)`, `p.write_text("version a")`, { onTrace: event => traces.push(event), copiesKept: true });
  assert.equal(readFileSync(join(root, "src/base.txt"), "utf8"), "version a");
  assert.deepEqual(traces.filter(event => event.type === "branch_cleanup_failed").map(event => event.agentId), ["child:1", "child:2"]);
});

test("un arrêt pendant la copie d’une branche isolée n’attend pas la fin de Git", { timeout: 15_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-test-copie-")), bin = join(root, "bin"), project = join(root, "projet"), marker = join(root, "copie");
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; rmSync(root, { recursive: true, force: true }); });
  mkdirSync(bin);
  execFileSync("git", ["init", "-q", project]);
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *checkout-index*) printf %s "$GIT_WORK_TREE" > "${marker}.tmp"; mv "${marker}.tmp" "${marker}"; exec sleep 60;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  const session = await AgentSession.start({ ...catalog, stream: model => response(model, [cell("travail", "a = await task.fork('branche', workspace='isolated')")]) },
    selector, undefined, { cwd: project, resourceDiscovery: "none" });
  try {
    const turn = session.runTurn("parent").catch(error => error as Error);
    while (!existsSync(marker)) await delay(10);
    session.interrupt();
    assert.match(String(await turn), /Turn interrupted/);
    assert.ok(!existsSync(join(readFileSync(marker, "utf8"), "..")), "copie partielle effacée");
    assert.equal(session.closed, false);
  } finally { await session.close(); }
});

test("la fermeture de session attend le nettoyage de la branche isolée en cours", { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-test-fermeture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  let started!: (cwd: string) => void;
  const ready = new Promise<string>(resolve => { started = resolve; });
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const code = lastUser(context.messages) === "parent"
      ? "a = await task.fork('branche', workspace='isolated')\nawait task.wait(a)"
      : "import asyncio\nawait asyncio.sleep(60)";
    return response(model, [cell("travail", code)]);
  } }, selector, undefined, { cwd: root, resourceDiscovery: "none", onAgent(_agent, id, runtime) {
    if (id !== "main") started(runtime.cwd);
  } });
  try {
    const turn = session.runTurn("parent").catch(error => error);
    const directory = await ready;
    assert.ok(existsSync(directory));
    await session.close();
    assert.ok(!existsSync(directory));
    assert.ok(await turn instanceof Error);
  } finally { await session.close(); }
});

test("Gondolin : un worker lance son propre enfant par défaut, le troisième niveau reste interdit", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-profondeur-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "module"));
  writeFileSync(join(root, "module", "AGENTS.md"), "ORIGINAL_MODULE_RULE");
  const prompts = new Map<string, string>();
  const launcher = (await childSandbox("gondolin"))!;
  const real = process.env.OCTAVE_TEST_GONDOLIN === "1";
  const launches: KernelLaunch[] = [];
  const edges: unknown[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const mission = lastUser(context.messages);
    prompts.set(mission, JSON.stringify(context.messages[0]));
    const code = mission === "principal" ? `
h = await task.spawn("manager", cwd="module")
r = await task.wait(h)
assert r.status == "done", r
${finish("r.artifact['value']")}` : mission === "manager" ? `
assert 'spawn' in dir(task)
from pathlib import Path
Path('AGENTS.md').write_text('CHANGED_MODULE_RULE')
${real ? "Path('/tmp/manager-only').touch()" : ""}
for options in [dict(cwd='..'), dict(authorize=lambda action: True)]:
    try:
        await task.spawn("refus", **options)
    except RuntimeError:
        pass
    else:
        raise AssertionError("droits étendus")
h = await task.spawn("exécutant")
assert str(h.session_dir) == "/tmp/workspace", h
r = await task.wait(h)
assert r.status == "done", r
${finish("r.artifact['value']")}` : `
assert 'spawn' not in dir(task)
${real ? "from pathlib import Path; assert Path.cwd() == Path('/tmp/workspace') and not Path('/tmp/manager-only').exists()" : ""}
from harness_task import Task
try:
    await Task().spawn("interdit")
except RuntimeError as error:
    assert "Leaf agent" in str(error)
else:
    raise AssertionError("troisième niveau accepté")
${finish("42")}`;
    return response(model, [cell(mission, code)]);
  } }, selector, undefined, { cwd: root, resourceDiscovery: "project", maxModelCalls: 1,
    onTrace(event) {
      if (event.type === "child_admitted") edges.push([event.parentAgentId, event.agentId, event.depth]);
    },
    childKernel: { ...launcher, async start(launch) {
      launches.push(launch);
      if (real) return launcher.start(launch);
      return Object.assign(await localKernel.start(launch), { guestCwd: "/tmp/workspace", guestRoot: "/tmp/workspace" });
    } },
  });
  try {
    const answer = await session.runTurn("principal");
    assert.deepEqual(edges, [["main", "child:1", 1], ["child:1", "child:2", 2]]);
    assert.deepEqual(launches.map(k => [k.agentId, k.kind]), [["child:1", "spawn"], ["child:2", "spawn"]]);
    assert.equal(launches[0]!.cwd, launches[1]!.cwd);
    assert.equal(JSON.parse(answer).artifact.value, 42);
    for (const mission of ["manager", "exécutant"]) {
      assert.ok(prompts.get(mission)?.includes("ORIGINAL_MODULE_RULE"), mission);
      assert.ok(!prompts.get(mission)?.includes("CHANGED_MODULE_RULE"), mission);
    }
  } finally { await session.close(); }
});

test("Gondolin : maxDepth 1 bloque le second lancement même par import direct", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-profondeur-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launcher = (await childSandbox("gondolin"))!;
  const launches: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const mission = lastUser(context.messages);
    return response(model, [cell(mission, mission === "parent" ? `
r = await task.run("worker")
await task.finish(r)` : `
assert "spawn" not in dir(task)
from harness_task import Task
try:
    await Task().spawn("interdit")
except RuntimeError as error:
    assert "Leaf agent" in str(error), error
else:
    raise AssertionError("deuxième niveau accepté")
${finish("1")}`)]);
  } }, selector, undefined, { cwd: root, maxDepth: 1, maxModelCalls: 1, resourceDiscovery: "none",
    childKernel: { ...launcher, async start(launch) {
      launches.push(launch.agentId);
      return (process.env.OCTAVE_TEST_GONDOLIN === "1" ? launcher : localKernel).start(launch);
    } },
  });
  try {
    const answer = await session.runTurn("parent");
    assert.deepEqual(launches, ["child:1"]);
    assert.equal(JSON.parse(answer).artifact.value, 1);
  } finally { await session.close(); }
});

test("Le lanceur enfant reçoit run et fork, sans délégation secondaire ni repli local", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-enfants-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prompts = new Map<string, string>();
  const launches: KernelLaunch[] = [];
  let main = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const request = lastUser(context.messages);
    prompts.set(request, JSON.stringify(context.messages[0]));
    if (request === "parent" && ++main === 1) return response(model, [cell("parent", `
try:
    await task.spawn('hors du projet', cwd='..')
except Exception as error:
    assert 'project' in str(error), error
else:
    raise AssertionError('sortie du projet')
seed = 41
a = await task.run('worker')
b = await task.wait(await task.fork('branche'))
c = await task.run('indisponible')
assert c.status == 'error', c
${finish("[a.artifact['value'], b.artifact['value']]")}`)]);
    if (request === "parent" || context.messages.at(-1)?.role === "toolResult") {
      return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    }
    return response(model, [cell("child", `
try:
    from harness_task import Task
    await Task().spawn('autre')
except Exception as error:
    assert 'Leaf agent' in str(error), error
else:
    raise AssertionError('délégation depuis un invité')
${finish(request === "branche" ? "seed + 1" : "1")}`)]);
  } }, selector, undefined, { cwd: root, resourceDiscovery: "none", childKernel: {
    async start(launch) {
      launches.push(launch);
      if (launches.length >= 3) throw new Error("indisponible");
      return localKernel.start(launch);
    },
  } });
  try {
    const answer = await session.runTurn("parent");
    assert.equal(session.result?.status, "done", answer);
    assert.deepEqual(JSON.parse(answer).artifact.value, [1, 42]);
    for (const actor of ["parent", "worker", "branche"]) {
      assert.match(prompts.get(actor)!, /can only see their own directory in the project/, actor);
      assert.doesNotMatch(prompts.get(actor)!, /the same access to the local filesystem/);
      assert.doesNotMatch(prompts.get(actor)!, /authorize=function/);
      if (actor !== "parent") assert.match(prompts.get(actor)!, /repl.image is unavailable/);
    }
    assert.deepEqual(launches.map(k => [k.agentId, k.kind, !!k.snapshot]),
      [["child:1", "spawn", false], ["child:2", "fork", true], ["child:3", "spawn", false]]);
    assert.ok(!existsSync(launches[1]!.snapshot!));
  } finally { await session.close(); }
});

test("Une configuration inconnue ne relance pas les enfants sans isolation", async () => {
  assert.equal(await childSandbox(undefined), undefined);
  assert.equal(await childSandbox("local"), undefined);
  assert.equal(await childSandbox(""), undefined, "variable vide : comme absente");
  await assert.rejects(childSandbox("gondlin"), /OCTAVE_CHILD_SANDBOX/);
});

test("Le Git d’une copie destinée à un invité n’a pas besoin de la référence hôte", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-git-invite-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/base"), "avant");
  const workspace = await ForkWorkspace.create(join(root, "src"), true);
  t.after(() => workspace.dispose());
  const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace.cwd, encoding: "utf8" });
  assert.ok(!existsSync(join(workspace.root, ".git/objects/info/alternates")));
  git("rev-parse", "--verify", "HEAD^{commit}");
  writeFileSync(join(workspace.cwd, "base"), "après");
  assert.match(git("diff", "HEAD"), /\+après/);
});

test("authorize : spawn, run et fork évaluent le filtre pendant l’attente du parent", { timeout: 30_000 }, async () => {
  const decisions = new Map<string, boolean[]>();
  const traced: unknown[] = [];
  let turns = 0;
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context) => {
    const request = lastUser(context.messages);
    if (request === "parent" && ++turns === 1) {
      assert.match(JSON.stringify(context.messages[0]), /authorize=function/);
      return response(model, [cell("parent", `
assert 'authorize' in task.spawn.__doc__ and 'authorize' in task.fork.__doc__
def authorize(action):
    if action.type == "http":
        return False

    if action.type == "filesystem":
        if action.path.name.startswith(".env"):
            return False

        return action.operation in {
            "read",
            "stat",
            "list",
        }

    return False
marker = 37
classify = decide
h = await task.spawn("Analyse le projet", authorize=authorize)
a = await task.wait(h)
b = await task.run('autre', authorize=lambda action: False)
c = await task.wait(await task.fork('branche', authorize=authorize))
assert a.status == b.status == c.status == 'done', (a, b, c)
${finish("c.artifact['value']")}`)]);
    }
    if (request === "parent" || context.messages.at(-1)?.role === "toolResult") {
      return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    }
    assert.doesNotMatch(JSON.stringify(context.messages[0]), /await decide|task.spawn\(|await repl.image/);
    return response(model, [cell("child", `
assert 'decide' not in globals()
if 'marker' in globals():
    assert 'unavailable' in repr(classify)
assert 'spawn' not in dir(task)
from harness_task import Task
try:
    await Task().spawn('interdit')
except RuntimeError as error:
    assert 'Leaf agent' in str(error), error
else:
    raise AssertionError('délégation filtrée acceptée')
from harness_decide import decide as imported
for operation in (lambda: imported.models(), lambda: repl.image('x.png')):
    try:
        await operation()
    except RuntimeError as error:
        assert 'unavailable' in str(error), error
    else:
        raise AssertionError('appel interdit accepté')
${finish(request === "branche" ? "marker" : "1")}`)]);
  }) }, selector, undefined, { resourceDiscovery: "none", onTrace(event) {
    if (event.type !== "runtime_event") return;
    const request = event.event as { event: string; data?: { authorize?: unknown } };
    if (request.event === "host_request" && request.data?.authorize !== undefined) traced.push(request.data.authorize);
  }, childKernel: {
    delegation: "same-workspace",
    async start() { throw new Error("Lancement sans filtre"); },
    async startAuthorized(launch, authorize) {
      const check = (operation: string, name: string) => authorize(launch, { type: "filesystem", operation, path: `/tmp/workspace/${name}` });
      decisions.set(launch.agentId, await Promise.all([
        check("read", "f"), check("read", "a/.env.local"), check("list", "src"), check("stat", "f"), check("write", "f"),
        authorize(launch, { type: "http", method: "GET", origin: "https://example.invalid", pathname: "/" }),
      ]));
      return localKernel.start(launch);
    },
  } });
  try {
    const answer = await session.runTurn("parent");
    assert.equal(session.result?.status, "done", answer);
    assert.equal(JSON.parse(answer).artifact.value, 37);
    const expected = [true, false, true, true, false, false];
    assert.deepEqual([...decisions.values()], [expected, expected.map(() => false), expected]);
    assert.deepEqual(traced, [true, true, true], "les fermetures Python ne sortent pas sur la trace");
  } finally { await session.close(); }
});

/** Kernel qui ne dit jamais ready ; il écrit sur stderr, dont seule la taille doit sortir. */
function silentKernel(readyTimeoutMs: number): KernelProcess {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  let done!: () => void;
  const closed = new Promise<void>(resolve => { done = resolve; });
  stderr.write("erreur-privée");
  return { stdin, stdout, stderr, closed, exitCode: null, signalCode: null, readyTimeoutMs,
    kill() { stdout.end(); stderr.end(); done(); return true; } };
}

test("démarrage enfant : la vraie cause remonte au parent et au journal, avec l’étape et les durées de lancement", { timeout: 30_000 }, async t => {
  const traces: Record<string, unknown>[] = [];
  const root = mkdtempSync(join(tmpdir(), "harness-fork-log-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = new SessionLog({ root, mode: "one-shot", model: selector });
  let turns = 0;
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context) => {
    const request = lastUser(context.messages);
    if (request === "parent" && ++turns === 1) return response(model, [cell("parent", `
a = await task.run('muet')
b = await task.run('normal')
${finish("[a.status, a.error, b.status]")}`)]);
    if (request === "parent" || context.messages.at(-1)?.role === "toolResult") {
      return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    }
    return response(model, [cell("child", finish("1"))]);
  }) }, selector, undefined, { resourceDiscovery: "none", onAgent: log.onAgent, onTrace: event => { traces.push(event); log.onTrace(event); }, childKernel: {
    sandbox: "essai",
    async start(launch) { return launch.agentId === "child:1" ? silentKernel(100) : localKernel.start(launch); },
  } });
  try {
    const answer = await session.runTurn("parent");
    const [status, error, other] = JSON.parse(answer).artifact.value;
    assert.deepEqual([status, other], ["error", "done"], answer);
    assert.match(error, /^Child Python runtime unavailable: Python: not ready after 0\.1 s, including sandbox startup\.$/);
    const settled = traces.find(t => t.type === "agent_settled" && t.agentId === "child:1")!;
    assert.equal(settled.phase, "kernel");
    assert.deepEqual(settled.cause, { name: "PythonStartError", stage: "ready", elapsedMs: 100, stderrChars: "erreur-privée".length,
      message: "Python: not ready after 0.1 s, including sandbox startup.", stack: (settled.cause as { stack: string }).stack });
    assert.match((settled.cause as { stack: string }).stack, /python-runtime\.ts/);
    assert.doesNotMatch(JSON.stringify(traces), /erreur-privée/);
    assert.equal(traces.some(t => t.type === "kernel_started" && t.agentId === "child:1"), false);
    const started = traces.find(t => t.type === "kernel_started" && t.agentId === "child:2")!;
    assert.equal(started.sandbox, "essai");
    assert.ok(Number.isSafeInteger(started.launchMs) && Number.isSafeInteger(started.readyMs), JSON.stringify(started));
    assert.equal(traces.find(t => t.type === "agent_settled" && t.agentId === "child:2")!.phase, undefined, "pas d’étape sans échec");
    assert.ok(Number(settled.durationMs) < 4000, `échec rendu sans attendre le délai local de 5 s : ${String(settled.durationMs)} ms`);
    await session.close();
    log.finish("finished");
    const journal = readFileSync(log.path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    const logged = journal.find(event => event.type === "agent_settled" && event.agentId === "child:1")!.data as Record<string, unknown>;
    assert.equal(logged.phase, "kernel");
    assert.match(JSON.stringify(logged.cause), /not ready after 0\.1 s/);
    assert.ok(journal.some(event => event.type === "kernel_started" && event.agentId === "child:2"));
    assert.doesNotMatch(JSON.stringify(journal), /erreur-privée/);
  } finally { await session.close(); }
});

/**
 * Kernel prêt qui casse dès la première cellule, avec un message qui ne doit pas atteindre le journal :
 * son entrée se ferme en erreur, ou la VM meurt et sa fermeture relance la même panne.
 */
function brokenKernel(mode: "stdin" | "exit" = "stdin"): KernelProcess {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  let done!: () => void, lost!: (error: Error) => void;
  const closed = new Promise<void>((resolve, reject) => { done = resolve; lost = reject; });
  stdout.write(JSON.stringify({ event: "ready", protocol: 3, python: "test" }) + "\n");
  stdin.once("data", () => {
    const error = new Error("contenu-privé de la cellule");
    if (mode === "stdin") stdin.destroy(error);
    else { stdout.end(); stderr.end(); lost(error); }
  });
  return { stdin, stdout, stderr, closed, exitCode: null, signalCode: null,
    kill() { stdout.end(); stderr.end(); done(); return true; } };
}

for (const mode of ["stdin", "exit"] as const) test(`échec enfant après le démarrage (${mode}) : étape et pile au journal, jamais le message, même si la fermeture échoue`, { timeout: 30_000 }, async t => {
  const traces: Record<string, unknown>[] = [];
  const root = mkdtempSync(join(tmpdir(), "harness-fork-log-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = new SessionLog({ root, mode: "one-shot", model: selector });
  let turns = 0;
  const session = await AgentSession.start({ ...catalog, stream: guarded((model, context) => {
    const request = lastUser(context.messages);
    if (request === "parent" && ++turns === 1) return response(model, [cell("parent", `
a = await task.run('casse')
${finish("[a.status, a.error]")}`)]);
    return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
  }) }, selector, undefined, { resourceDiscovery: "none", onAgent: log.onAgent, onTrace: event => { traces.push(event); log.onTrace(event); }, childKernel: {
    sandbox: "essai", async start() { return brokenKernel(mode); },
  } });
  try {
    const answer = await session.runTurn("parent");
    assert.deepEqual(JSON.parse(answer).artifact.value, ["error", "Child agent or Python runtime failed."]);
    const settled = traces.find(t => t.type === "agent_settled" && t.agentId === "child:1")!;
    assert.equal(settled.phase, "bootstrap");
    const cause = settled.cause as Record<string, unknown>;
    assert.deepEqual(Object.keys(cause).sort(), ["name", "stack"]);
    assert.equal(cause.name, "Error");
    assert.match(String(cause.stack), /^\s+at /, "la pile commence par un cadre, pas par le message");
    assert.doesNotMatch(JSON.stringify(settled), /contenu-privé/);
    await session.close();
    log.finish("finished");
    const journal = readFileSync(log.path, "utf8");
    assert.match(journal, /"type":"agent_settled".*"phase":"bootstrap"/);
    assert.doesNotMatch(journal, /contenu-privé/);
  } finally { await session.close(); }
});

test("authorize : refus avant admission en local et depuis un enfant", async () => {
  let turns = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const parent = lastUser(context.messages) === "parent";
    if (parent && ++turns === 1) return response(model, [cell("parent", `
for launch in (task.spawn, task.run, task.fork):
    try:
        await launch('refus', authorize=lambda action: True)
    except RuntimeError as err:
        assert 'sandbox' in str(err), err
    else:
        raise AssertionError('lancement sans filtre')
assert not await task.list()
r = await task.run('manager')
assert r.status == 'done', r
${finish("1")}`)]);
    if (parent || context.messages.at(-1)?.role === "toolResult") {
      return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    }
    return response(model, [cell("manager", `
try:
    await task.spawn('refus', authorize=lambda action: True)
except RuntimeError as err:
    assert 'main agent' in str(err), err
else:
    raise AssertionError('désérialisation depuis un enfant')
${finish("1")}`)]);
  } }, selector, undefined, { resourceDiscovery: "none" });
  try {
    const answer = await session.runTurn("parent");
    assert.equal(session.result?.status, "done", answer);
  } finally { await session.close(); }
});

test("capacités GUI au checkpoint, chez le manager, sa feuille et la branche", { timeout: 30_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "octave-profils-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const inputs = new Map<string, string>();
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    const actor = lastUser(context.messages);
    if (inputs.has(actor)) return response(model, [{ type: "text", text: text(context.messages.at(-1)) }], "stop");
    inputs.set(actor, JSON.stringify(context.messages[0]));
    if (actor === "principal") return response(model, [cell(actor, `
assert await compaction.status()
assert await ui.show('<p>test</p>')
await user.notify('en cours')
alias, archives, page, channel = task, compaction, ui, user
marker = 17
await task.checkpoint('etat')
marker = 23
a = await task.run('manager', access={'source':'read'})
b = await task.wait(await task.fork('branche', at='etat', team_brief='copie'))
assert a.status == b.status == 'done', (a,b)
${finish("[a.artifact['value'], b.artifact['value'], marker]")}`)]);
    if (actor === "branche") inputs.set("avis", text(context.messages.at(-2)));
    return response(model, [cell(actor, `
assert not {'user', 'ui', 'compaction'} & globals().keys()
from rlm import host_request
async def denied(op):
    try: await host_request(op)
    except RuntimeError: return
    raise AssertionError(op)
for op in ('compaction.status', 'ui.list', 'user.notify', 'task.checkpoint'):
    await denied(op)
assert 'fork' not in dir(task) and 'task.fork' not in repr(task)
assert 'create(' not in repr(shared.lots)
assert await task.request() == '${actor}'
${actor === "manager" ? `
assert 'spawn' in dir(task) and 'task.spawn' in repr(task)
assert 'unavailable' in task.spawn.__doc__ and 'authorize=callback' not in repr(task)
assert shared.permissions == {'source':'read'}
assert 'read-only access' in repr(shared)
r = await task.run('feuille')
assert r.status == 'done', r
${finish("r.artifact['value']")}` : `
assert 'spawn' not in dir(task) and 'task.spawn' not in repr(task)
await denied('task.models')
assert not shared.permissions and 'no authorized spaces' in repr(shared)
assert 'reminder.on_change(' not in repr(reminder)
${actor === "branche" ? `assert alias is task
assert all('unavailable' in repr(f) for f in (archives, page, channel))
await team.report('en cours')` : "await denied('team.report')"}
${finish(actor === "branche" ? "marker" : "42")}`}`)]);
  } }, selector, undefined, { resourceDiscovery: "none", widgets: true, compaction: { directory, objective: "Test GUI" } });
  session.user.connect(() => {}, true);
  session.widgets!.connect(() => {}, () => {});
  try {
    const answer = await session.runTurn("principal");
    assert.equal(session.result?.status, "done", answer);
    assert.deepEqual(JSON.parse(answer).artifact.value, [42, 17, 23]);
    assert.match(inputs.get("principal")!, /user.ask.*ui.show.*compaction.status/);
    assert.match(inputs.get("avis")!, /user.*ui.*compaction.*shared.permissions/);
    assert.match(inputs.get("branche")!, /Principal only.*ui.show.*compaction.status.*End of principal block/i);
    assert.doesNotMatch(inputs.get("feuille")!, /task.spawn\(|task.fork\(|user.ask|ui.show|compaction.status|reminder.on_change\(/);
    assert.match(inputs.get("manager")!, /shared.permissions.*task.spawn\(/);
  } finally { await session.close(); }
});

test("une branche sans appel d’outil ouvert reçoit son rôle et refuse les poignées du parent", { timeout: 15_000 }, async t => {
  let branch = "";
  const session = await AgentSession.start({ ...catalog, stream: async (model, context) => {
    const actor = lastUser(context.messages);
    if (actor === "principal") {
      const result = await session.runtime.execute(`h = await task.spawn('premier')
await task.wait(h)
r = await task.wait(await task.fork('détachée'))
print(r.artifact)`);
      return response(model, [{ type: "text", text: result.stdout.trim() || result.error?.evalue || "erreur" }], "stop");
    }
    if (actor === "premier" || context.messages.at(-1)?.role === "toolResult") {
      return response(model, [{ type: "text", text: "fin" }], "stop");
    }
    branch = JSON.stringify(context.messages.at(-2));
    return response(model, [cell("branche", `try:
    await wait_any(h)
except RuntimeError as err:
    assert 'unavailable' in str(err)
else:
    raise AssertionError('poignée héritée acceptée')
await task.finish(dict(status='done', artifact=42, checks=[], remaining=[]))`)]);
  } }, selector, undefined, { resourceDiscovery: "none" });
  t.after(() => session.close());
  assert.equal(await session.runTurn("principal"), "42");
  assert.match(branch, /Fork.*user, ui and compaction.*unavailable/);
});
