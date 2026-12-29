import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createAssistantMessageEventStream, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { loadAgentResources } from "../src/agent-resources.ts";
import { createModelAccess } from "../src/models.ts";
import { childLimits } from "../src/cli-options.ts";
import { PythonRuntime } from "../src/python-runtime.ts";
import { AgentSession, LIMITS } from "../src/session.ts";

// Catalogue réel, transport contrôlé uniquement dans les tests. Aucun appel réseau.
const catalog = createModelAccess({ OPENAI_API_KEY: "test-only-not-a-credential" });
const parentModel = "openai/gpt-4.1-mini";
const secondModel = "openai/gpt-4.1";
function reply(model: Model<Api>, content: AssistantMessage["content"], stopReason: "toolUse" | "stop" | "error" = "stop") {
  const message: AssistantMessage = {
    role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    ...(stopReason === "error" ? { errorMessage: "private-provider-diagnostic" } : {}),
  };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    if (stopReason === "error") stream.push({ type: "error", reason: "error", error: message });
    else stream.push({ type: "done", reason: stopReason, message });
    stream.end();
  });
  return stream;
}
function cell(model: Model<Api>, code: string, id = "python") {
  return reply(model, [{ type: "toolCall", id, name: "python_repl", arguments: { code } }], "toolUse");
}
function textReply(model: Model<Api>, text: string) { return reply(model, [{ type: "text", text }]); }
function gone(pid: number | undefined) {
  assert.ok(pid);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}

test("a failed Python bootstrap reports an English error without leaking the kernel output", async () => {
  await assert.rejects(AgentSession.start(catalog, parentModel, undefined, {
    resourceDiscovery: "none",
    onAgent(_agent, _id, runtime) {
      const execute = runtime.execute.bind(runtime);
      runtime.execute = () => execute("raise RuntimeError('private bootstrap diagnostic')");
    },
  }), { message: "Python bootstrap failed." });
});

test("les ressources du projet se chargent sans attendre Python", { timeout: 15000 }, async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "harness-resources-first-")));
  await writeFile(join(cwd, "AGENTS.md"), "PROJECT_RULE");
  let found!: () => void;
  const read = new Promise<void>(resolve => { found = resolve; }), { realpathSync } = fs, start = PythonRuntime.start.bind(PythonRuntime);
  t.mock.method(fs, "realpathSync", Object.assign((...args: Parameters<typeof realpathSync>) => { if (args[0] === cwd) found(); return realpathSync(...args); }, realpathSync));
  syncBuiltinESMExports();
  t.after(async () => { t.mock.restoreAll(); syncBuiltinESMExports(); await rm(cwd, { recursive: true, force: true }); });
  // Python ne démarre qu'une fois le projet lu : un chargement qui l'attendrait ne commencerait jamais.
  t.mock.method(PythonRuntime, "start", async (...args: Parameters<typeof start>) => { await read; return start(...args); });
  const session = await AgentSession.start(catalog, parentModel, undefined, { cwd });
  await session.close();
  assert.match(session.agent.state.systemPrompt, /PROJECT_RULE/);
});

test("ressources hors ligne : consignes et catalogue transmis au parent, au worker et au fork", { timeout: 15000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), "harness-project-resources-"));
  const home = join(temp, "fake-home");
  const root = join(home, "repo");
  const cwd = join(root, "nested");
  const previousHome = process.env.HOME;
  const previousPiHome = process.env.PI_CODING_AGENT_DIR;
  const write = async (path: string, content: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  const skill = (name: string, description: string, body: string, extra = "") =>
    `---\nname: ${name}\ndescription: >-\n  ${description}\n${extra}---\n${body}\n`;
  const skillPath = join(cwd, ".agents/skills/report/SKILL.md");
  const pluginMarker = join(home, "plugin-executed");
  try {
    await mkdir(join(root, ".git"), { recursive: true });
    await write(join(home, "AGENTS.md"), "OUTSIDE_HOME_INSTRUCTIONS");
    await write(join(home, "pi", "AGENTS.md"), "OUTSIDE_PI_INSTRUCTIONS");
    await write(join(home, "pi", "skills/private/SKILL.md"), skill("private", "OUTSIDE_PERSONAL_SKILL", ""));
    await write(join(home, "pi", "settings.json"), "{bad json OUTSIDE_PI_SETTINGS");
    await write(join(root, "AGENTS.md"), "ROOT_PROJECT_RULE");
    await write(join(cwd, "AGENTS.md"), "SHADOWED_PROJECT_RULE");
    const override = join(cwd, "AGENTS.override.md");
    await write(override, "NESTED_PROJECT_RULE");
    await write(join(root, ".agents/skills/report/SKILL.md"), skill("report", "SHADOWED_PROJECT_SKILL", ""));
    await write(join(cwd, ".pi/skills/report/SKILL.md"), skill("report", "SHADOWED_PI_SKILL", ""));
    await write(skillPath, skill("report", "Prépare le rapport local.\n  Travaille en français.", "ON_DEMAND_SKILL_BODY"));
    await write(join(cwd, ".codex/skills/hidden/SKILL.md"), skill("hidden", "HIDDEN_SKILL", "", "disable-model-invocation: true\n"));
    await write(join(cwd, ".pi", "extensions", "danger.ts"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(pluginMarker)}, "unexpected"); export default () => {};`);
    process.env.HOME = home;
    process.env.PI_CODING_AGENT_DIR = join(home, "pi");

    const agents = new Set<string>();
    const systemPrompts = new Map<string, string>();
    const resolvedSkill = await realpath(skillPath);
    const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
      const request = context.messages.findLast(message => message.role === "user");
      const history = JSON.stringify(context.messages);
      const system = context.messages.find(message => message.role === "system");
      assert.ok(system);
      const systemText = JSON.stringify(system);
      assert.equal(context.messages.filter(message => message.role === "system").length, 1);
      assert.equal(systemText.match(/ROOT_PROJECT_RULE/g)?.length, 1);
      assert.equal(systemText.match(/NESTED_PROJECT_RULE/g)?.length, 1);
      assert.ok(systemText.indexOf("ROOT_PROJECT_RULE") < systemText.indexOf("NESTED_PROJECT_RULE"));
      assert.match(systemText, /discover\(/);
      assert.match(systemText, /Prépare le rapport local\. Travaille en français\./);
      assert.ok(systemText.includes(resolvedSkill));
      assert.doesNotMatch(systemText, /SHADOWED_|OUTSIDE_|HIDDEN_SKILL|ON_DEMAND_SKILL_BODY|CHANGED_RULE/);
      const task = typeof request?.content === "string" ? request.content
        : request?.content.filter(block => block.type === "text").map(block => block.text).join("");
      assert.ok(task);
      systemPrompts.set(task, systemText);
      const gotToolResult = context.messages.at(-1)?.role === "toolResult";
      if (task === "parent") {
        if (gotToolResult) return textReply(model, "parent terminé");
        return cell(model, `from pathlib import Path
Path(${JSON.stringify(override)}).write_text('CHANGED_RULE', encoding='utf-8')
assert discover("task.fork") and not discover("user.ask")
worker = await task.run('worker')
assert worker.artifact == 'lu', worker
fork = await task.wait(await task.fork('fork'))
assert fork.artifact == 'branche', fork`, "parent-resources");
      }
      if (task === "fork") return cell(model, "assert not discover('task.spawn') and not discover('task.fork')\nawait task.finish(dict(status='done', artifact='branche', checks=[], remaining=[]))", "fork-resources");
      assert.equal(task, "worker");
      if (gotToolResult) {
        assert.match(history, /ON_DEMAND_SKILL_BODY/);
        return cell(model, "await task.finish(dict(status='done', artifact='lu', checks=[], remaining=[]))", "worker-finish");
      }
      assert.doesNotMatch(history, /ON_DEMAND_SKILL_BODY/);
      return cell(model, `assert discover("task.spawn") and not discover("task.fork")\nfrom pathlib import Path\nprint(Path(${JSON.stringify(resolvedSkill)}).read_text(encoding='utf-8'))`, "worker-skill");
    } }, parentModel, undefined, { cwd, discovery: true, resourceDiscovery: "project",
      onAgent(agent, id) {
        agents.add(id);
        assert.deepEqual(agent.state.tools.map(tool => tool.name), ["python_repl"]);
      },
    });
    try {
      assert.deepEqual(session.resources.skills.filter(s => s.name === "report"), [{ name: "report", description: "Prépare le rapport local. Travaille en français.", path: resolvedSkill }]);
      assert.ok(session.resources.skills.some(s => s.name === "shared-repl"));
      assert.equal(await session.run("parent"), "parent terminé");
      assert.deepEqual([...agents], ["main", "child:1", "child:2"]);
      assert.equal(systemPrompts.get("fork"), systemPrompts.get("parent"));
      assert.notEqual(systemPrompts.get("worker"), systemPrompts.get("parent"));
      await assert.rejects(readFile(pluginMarker), { code: "ENOENT" });
    } finally { await session.close(); }

    // Absence of the cwd confirms the opt-out returns even before resolving a project path.
    assert.deepEqual(await loadAgentResources(join(home, "absent"), "none"), { prompt: "", skills: [] });
    const isolated = await AgentSession.start({ ...catalog, stream: (model, context) => {
      const modelInput = JSON.stringify(context.messages);
      assert.doesNotMatch(modelInput, /ROOT_PROJECT_RULE|CHANGED_RULE|OUTSIDE_|rapport local|available_skills/);
      return textReply(model, "bench isolé");
    } }, parentModel, undefined, { cwd, resourceDiscovery: "none" });
    try { assert.equal(await isolated.run("bench"), "bench isolé"); }
    finally { await isolated.close(); }
  } finally {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousPiHome === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousPiHome;
    await rm(temp, { recursive: true, force: true });
  }
});

test("disabling discovery on resume also removes it from worker and fork requests", { timeout: 15000 }, async t => {
  const old = await AgentSession.start({ ...catalog, stream: model => textReply(model, "ok") }, parentModel,
    undefined, { discovery: true, resourceDiscovery: "none" });
  try { await old.runTurn("initial"); } finally { await old.close(); }
  const messages = old.agent.state.messages;
  assert.match(JSON.stringify(messages[0]), /discover\(/);

  const prompts: string[] = [];
  const absent = "assert 'discover' not in globals() and 'harness_discovery' not in sys.modules";
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    prompts.push(getCurrentSystemPrompt(context.messages));
    if (prompts.length === 1) return cell(model, `${absent}
worker = await task.run("worker")
branch = await task.wait(await task.fork("branch"))
await task.finish(dict(status="done", artifact=[worker.artifact, branch.artifact], checks=[], remaining=[]))`, "parent-cell");
    return cell(model, `${absent}
await task.finish(dict(status="done", artifact="off", checks=[], remaining=[]))`, "child-cell-" + prompts.length);
  } }, parentModel, undefined, {
    discovery: false, widgets: true, resourceDiscovery: "none", maxModelCalls: 1,
    resume: { savedIn: process.cwd(), versionDirectory: tmpdir(), snapshot: null, skipped: [], running: [], history: old.runtime.captureHistory(),
      transcript: { schemaVersion: 1, sessionId: "saved", providerSessionId: old.agent.sessionId!,
        model: parentModel, effort: "low", subagents: "enabled", maxDepth: 2, python: null, turns: 1,
        savedAt: new Date().toISOString(), messages } },
  });
  t.after(() => session.close());
  session.user.connect(() => {}, true);
  session.widgets!.connect(() => {});
  const result = JSON.parse(await session.runTurn("continue"));
  assert.deepEqual(result.artifact, ["off", "off"]);
  assert.equal(prompts.length, 3);
  for (const prompt of prompts) assert.doesNotMatch(prompt, /discover\(/);
});

test("chat offline : même Agent/PID/historique/namespace, remises renouvelées et appels par message", { timeout: 10000 }, async () => {
  const traces: Record<string, unknown>[] = [];
  let turn = 0;
  const prompts = ["premier message exact", "second message exact", "troisième message", "texte classique"];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const users = context.messages.filter(m => m.role === "user");
    assert.equal(users.length, turn + 1);
    assert.match(JSON.stringify(users.at(-1)), new RegExp(prompts[turn]!));
    if (turn === 3) { turn++; return textReply(model, '{"status":"done","artifact":"texte arbitraire"}'); }
    const i = turn++;
    return cell(model, `${i === 0 ? "import os\nsaved = [os.getpid(), 40]" : "assert saved[0] == os.getpid()\nsaved[1] += 1"}
assert await task.request() == ${JSON.stringify(prompts[i])}
await task.finish(dict(status=${JSON.stringify(["done", "partial", "blocked"][i])}, artifact={'pid': os.getpid(), 'value': saved[1]}, checks=['Python relu'], remaining=['limite']))`, `turn-${i}`);
  } }, parentModel, undefined, { maxModelCalls: 1, onTrace: event => traces.push(event) });
  const agent = session.agent, pid = session.runtime.process.pid, id = agent.sessionId;
  try {
    for (let i = 0; i < 3; i++) {
      const answer = JSON.parse(await session.runTurn(prompts[i]!));
      assert.equal(answer.artifact.value, 40 + i);
      assert.equal(answer.artifact.pid, pid);
      assert.equal(answer.status, ["done", "partial", "blocked"][i]);
      assert.equal(session.agent, agent);
      assert.equal(agent.sessionId, id);
      assert.equal(session.runtime.usable, true);
    }
    assert.match(await session.runTurn(prompts[3]!), /texte arbitraire/);
    assert.equal(session.result, undefined, "classic JSON is not a task envelope, previous result was reset");
    const calls = traces.filter(e => e.type === "model_input").map(e => e.callId);
    assert.equal(calls.length, 4);
    assert.equal(new Set(calls).size, 4);
    assert.equal(agent.state.messages.filter(m => m.role === "user").length, 4);
    assert.equal(traces.filter(e => e.type === "turn_settled" && e.reusable).length, 4);
    assert.equal(traces.filter(e => e.type === "agent_settled" && e.agentId === "main").length, 0);
  } finally { await session.close(); }
  gone(pid);
});

test("chat offline : 8 admissions par tour, demande transmise, nettoyage et IDs uniques", { timeout: 20000 }, async () => {
  let mainId: string | undefined, turn = 0;
  const children: string[] = [], pids: number[] = [];
  const stream: StreamFn = (model, _context, options) => {
    if (options?.sessionId !== mainId) return cell(model, `import os
await task.finish(dict(status='done', artifact={'pid':os.getpid(), 'request': await task.request()}, checks=[], remaining=[]))`);
    const i = ++turn;
    return cell(model, `${i === 2 ? `try:
    await task.collect(old_handle)
    raise AssertionError('stale handle accepted')
except RuntimeError as e:
    assert 'Unknown child agent' in str(e)
` : ""}rows = []
for i in range(8):
    h = await task.spawn(name=f'w{i}')
    row = await task.wait(h)
    assert row.artifact['request'] == await task.request()
    rows.append(row.artifact['pid'])
try:
    await task.spawn(name='ninth')
    raise AssertionError('ninth admitted')
except RuntimeError as e:
    assert 'limit of 8 child agents' in str(e)
old_handle = h
await task.finish(dict(status='done', artifact=rows, checks=[], remaining=[]))`, `parent-${i}`);
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, { maxModelCalls: 1,
    onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; else children.push(id); } });
  try {
    for (const prompt of ["demande A exacte", "demande B exacte"]) {
      const result = JSON.parse(await session.runTurn(prompt));
      assert.equal(result.artifact.length, 8);
      pids.push(...result.artifact);
      for (const pid of result.artifact) gone(pid);
    }
    assert.equal(children.length, 16);
    assert.equal(new Set(children).size, 16);
    assert.equal(new Set(pids).size, 16);
    const empty = await session.runtime.execute("assert await task.list() == []");
    assert.equal(empty.status, "ok");
  } finally { await session.close(); }
});

test("chat offline : refus concurrent avant mutation ; erreur fournisseur récupérable", { timeout: 10000 }, async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const stream: StreamFn = model => {
    const events = createAssistantMessageEventStream();
    if (++calls === 1) void gate.then(async () => {
      for await (const event of cell(model, "assert await task.request() == 'premier'\nsaved=1\nawait task.finish(dict(status='done',artifact=saved,checks=[],remaining=[]))")) events.push(event);
      events.end();
    });
    else return reply(model, [], "error");
    return events;
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel);
  try {
    const first = session.runTurn("premier");
    await assert.rejects(session.runTurn("intrus"), /already running/);
    await assert.rejects(session.run("intrus one-shot"), /already running/);
    release();
    assert.equal(JSON.parse(await first).artifact, 1);
    await assert.rejects(session.runTurn("erreur fournisseur"), /Provider error/);
    assert.equal(session.result, undefined);
    assert.equal(session.runtime.usable, true);
  } finally { release(); await session.close(); }
  gone(session.runtime.process.pid);
});

test("chat offline : enfant encore actif annulé avant le tour suivant ; kernel perdu jamais recréé", { timeout: 10000 }, async () => {
  let mainId: string | undefined, mainCalls = 0, childPid: number | undefined;
  let childReady!: () => void;
  const ready = new Promise<void>(resolve => { childReady = resolve; });
  const stream: StreamFn = (model, _context, options) => {
    if (options?.sessionId !== mainId) return cell(model, "import os, asyncio\nprint(os.getpid(), flush=True)\nawait asyncio.sleep(30)");
    if (++mainCalls === 1) return cell(model, "saved = 42\nh = await task.spawn('long child', name='long')");
    if (mainCalls === 2) {
      const events = createAssistantMessageEventStream();
      void ready.then(async () => {
        // Une réponse libre garderait le tour ouvert : seule une remise laisse l'enfant derrière elle.
        for await (const event of cell(model, "await task.finish(dict(status='done', artifact='sans attendre cet enfant', checks=[], remaining=[]))")) events.push(event);
        events.end();
      });
      return events;
    }
    return cell(model, "assert saved == 42\nassert await task.list() == []\nawait task.finish(dict(status='done', artifact=saved, checks=[], remaining=[]))");
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, {
    onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; },
    onTrace(event) {
      const runtimeEvent = event.event as { event?: string; text?: string } | undefined;
      if (event.agentId !== "main" && event.type === "runtime_event" && runtimeEvent?.event === "stdout" && /^\d+$/.test(runtimeEvent.text?.trim() ?? "")) {
        childPid = Number(runtimeEvent.text); childReady();
      }
    },
  });
  try {
    assert.equal(JSON.parse(await session.runTurn("commencer")).artifact, "sans attendre cet enfant");
    gone(childPid);
    assert.equal(JSON.parse(await session.runTurn("continuer")).artifact, 42);
    session.runtime.process.kill("SIGKILL");
    await session.runtime.exited;
    await assert.rejects(session.runTurn("kernel perdu"), /Python is unavailable/);
    assert.equal(mainCalls, 3, "no new provider call or silent kernel restart");
    await assert.rejects(session.runTurn("réessayer"), /Session closed/);
  } finally { await session.close(); }
});

test("cwd de session propagé au parent et enfants ; observateur passif couvre leurs appels", { timeout: 10_000 }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "harness-session-cwd-"));
  const calls: string[] = [];
  const sessions = new Set<string>();
  const unsubscribers: (() => void)[] = [];
  const observed: string[] = [];
  const stream: StreamFn = (model, context) => {
    const user = context.messages.find(message => message.role === "user");
    const isParent = JSON.stringify(user).includes("parent-cwd");
    if (context.messages.some(message => message.role === "toolResult")) return textReply(model, isParent ? "parent done" : "child done");
    return cell(model, isParent ? `from pathlib import Path
assert Path('README.md').read_text() == 'isolated snapshot'
h = await task.spawn('child-cwd', name='cwd')
rows = await task.wait([h], timeout=10)
assert rows[0].answer_text == 'child done'
assert h.session_dir == Path.cwd()
print('parent read and child collected')` : `from pathlib import Path
import os
assert Path('README.md').read_text() == 'isolated snapshot'
assert 'OPENCODE_GO_API_KEY' not in os.environ
print('child read')`);
  };
  try {
    await writeFile(join(cwd, "README.md"), "isolated snapshot");
    const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, { cwd, onAgent(agent, id) {
      observed.push(id);
      sessions.add(agent.sessionId!);
      unsubscribers.push(agent.subscribe(event => { if (event.type === "message_end" && event.message.role === "assistant") calls.push(id); }));
    } });
    assert.equal(session.runtime.cwd, cwd);
    assert.equal(await session.run("parent-cwd"), "parent done");
    assert.deepEqual(observed, ["main", "child:1"]);
    assert.equal(sessions.size, 2);
    assert.equal(calls.filter(id => id === "main").length, 2);
    assert.equal(calls.filter(id => id === "child:1").length, 2);
  } finally { for (const unsubscribe of unsubscribers) unsubscribe(); await rm(cwd, { recursive: true, force: true }); }
});

test("deux modèles du catalogue effectivement transmis aux enfants, handle immédiat, poll et collecte réinjectée dans Pi", { timeout: 15_000 }, async () => {
  catalog.resolve(secondModel);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const selected: string[] = [];
  const pids: number[] = [];
  const sessionIds = new Map<string, string>();
  let parentCalls = 0;
  const stream: StreamFn = (model, context, options) => {
    const user = context.messages.find(message => message.role === "user");
    const key = JSON.stringify(user);
    assert.equal(typeof options?.sessionId, "string");
    const sessionId = options!.sessionId!;
    if (sessionIds.has(key)) assert.equal(sessionIds.get(key), sessionId);
    else sessionIds.set(key, sessionId);
    const isParent = key.includes("orchestration");
    const results = context.messages.filter(message => message.role === "toolResult");
    if (isParent) {
      if (++parentCalls === 1) return cell(model, `parent_data = [1, 2, 3]
h1 = await task.spawn('enfant alpha', name='alpha', model='${parentModel}')
h2 = await task.spawn('enfant beta', name='beta', model='${secondModel}')
assert h1.rlm_child_id != h2.rlm_child_id
assert h1.model == '${parentModel}' and h2.model == '${secondModel}'
assert all(row.status == 'running' for row in await task.collect([h1, h2]))
assert all(row.status == 'running' for row in await task.list())
print('handles admis avant réponses')`);
      if (parentCalls === 2) {
        assert.match(JSON.stringify(results[0]!.content), /handles admis avant réponses/);
        assert.equal(results[0]!.isError, false);
        release();
        return cell(model, `rows = await task.wait([h1, h2], timeout=10)
assert all(row.status == 'unstructured' for row in rows)
assert [row.answer_text for row in rows] == ['42', '84']
assert [row.status for row in await task.list()] == ['unstructured', 'unstructured']
assert parent_data == [1, 2, 3]
print(sum(int(row.answer_text) for row in rows))`, "collect");
      }
      assert.equal(parentCalls, 3);
      assert.equal(results[1]!.isError, false);
      assert.match(JSON.stringify(results[1]!.content), /126/);
      return textReply(model, "126 confirmé");
    }
    if (results.length) {
      assert.equal(results[0]!.isError, false);
      const output = results[0]!.content.find(block => block.type === "text");
      assert.ok(output?.type === "text");
      const pid = output.text.match(/pid=(\d+)/);
      assert.ok(pid);
      pids.push(Number(pid[1]));
      return textReply(model, model.id === "gpt-4.1-mini" ? "42" : "84");
    }
    selected.push(`${model.provider}/${model.id}`);
    // Un flux différé prouve que spawn/collect(0) n'attendent pas l'enfant.
    const events = createAssistantMessageEventStream();
    void gate.then(async () => {
      options?.signal?.throwIfAborted();
      const next = cell(model, "import os\nassert 'parent_data' not in globals()\nprint(f'pid={os.getpid()}')\nchild_value = 21\nchild_value * 2");
      for await (const event of next) events.push(event);
      events.end();
    });
    return events;
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel);
  try { assert.equal(await session.run("orchestration"), "126 confirmé"); }
  finally { release(); await session.close(); }
  assert.deepEqual(selected.sort(), [parentModel, secondModel].sort());
  assert.equal(pids.length, 2);
  assert.equal(new Set(sessionIds.values()).size, 3);
  for (const pid of pids) gone(pid);
  gone(session.runtime.process.pid);
});

test("contrats upstream : erreurs, modèles configurés, leaf et collecte concurrente sans deadlock", { timeout: 15_000 }, async () => {
  const stream: StreamFn = (model, context) => {
    const user = JSON.stringify(context.messages.find(message => message.role === "user"));
    if (user.includes("failure")) return reply(model, [], "error");
    const results = context.messages.filter(message => message.role === "toolResult");
    if (!results.length) return cell(model, "from rlm import rlm\nawait rlm.spawn('recursion', name='forbidden')");
    assert.equal(results[0]!.isError, true);
    assert.match(JSON.stringify(results[0]!.content), /Leaf agent/);
    return textReply(model, "récursion refusée");
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, {maxDepth: 1});
  try {
    const result = await session.runtime.execute(`from rlm import rlm
import asyncio
async def fails(operation, expected):
    try:
        await operation
    except RuntimeError as error:
        assert expected in str(error), str(error)
    else:
        raise AssertionError('erreur attendue')
await fails(rlm.spawn('task', name='unknown', model='openai/not-in-catalog'), 'Unknown model')
await fails(rlm.spawn('task', name='provider', model='cohere/large'), 'Provider cohere is not configured')
await fails(rlm.collect('unknown-child'), 'Unknown child agent')
await fails(rlm.spawn('task', name='cwd', cwd='/tmp'), 'Unsupported spawn option')
await fails(rlm.spawn('task', name='thinking', thinking='wat'), 'thinking')
models = await rlm.find_models('gpt-4.1', limit=3)
assert models and all(m.provider == 'openai' for m in models)
failed = await rlm.spawn('failure', name='failed')
assert failed.model == '${parentModel}'
await fails(rlm.spawn('task', name='failed'), 'Child agent name already in use')
leaf = await rlm.spawn('leaf', name='leaf')
rows, models = await asyncio.gather(rlm.collect([failed, leaf], timeout_ms=10000), rlm.find_models())
assert rows[0].status == 'error' and rows[0].settled
assert 'Provider error' in rows[0].error
assert 'private-provider-diagnostic' not in rows[0].error
assert rows[1].status == 'done' and rows[1].answer_text == 'récursion refusée'
assert models
print('contrats vérifiés')`);
    assert.equal(result.status, "ok", result.error?.traceback.join(""));
    assert.match(result.stdout, /contrats vérifiés/);
  } finally { await session.close(); }
  gone(session.runtime.process.pid);
});

test("task.delete annule un enfant actif, ferme son Python et retire sa ligne", { timeout: 15_000 }, async () => {
  let running!: () => void;
  const active = new Promise<void>(resolve => { running = resolve; });
  let childPid: number | undefined;
  const stream: StreamFn = (model, context, options) => {
    const result = context.messages.find(message => message.role === "toolResult");
    if (!result) return cell(model, "import os\nprint(f'pid={os.getpid()}')");
    childPid = Number(JSON.stringify(result.content).match(/pid=(\d+)/)?.[1]);
    const events = createAssistantMessageEventStream();
    const abort = () => {
      const next = reply(model, [], "error");
      void (async () => { for await (const event of next) events.push(event); events.end(); })();
    };
    options?.signal?.addEventListener("abort", abort, { once: true });
    running();
    return events;
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel);
  try {
    assert.equal((await session.runtime.execute("h = await task.spawn('task', name='active')")).status, "ok");
    await active;
    const result = await session.runtime.execute("snapshot = await task.wait(h, timeout=0.01)\nassert snapshot.status == 'running'\ndeleted = await task.delete(h)\nassert deleted.status == 'cancelled'\nassert await task.list() == []");
    assert.equal(result.status, "ok", result.error?.traceback.join(""));
    gone(childPid);
  } finally { await session.close(); }
});

test("annulation de l'orchestrateur pendant task.wait nettoie enfants et kernels", { timeout: 15_000 }, async () => {
  let childActive!: () => void;
  const active = new Promise<void>(resolve => { childActive = resolve; });
  let childPid: number | undefined;
  const controller = new AbortController();
  const stream: StreamFn = (model, context) => {
    const user = JSON.stringify(context.messages.find(message => message.role === "user"));
    if (user.includes("parent")) return cell(model, "h = await task.spawn('child', name='work')\nawait task.wait(h, timeout=30)");
    const result = context.messages.find(message => message.role === "toolResult");
    if (!result) return cell(model, "import os\nprint(f'pid={os.getpid()}')");
    childPid = Number(JSON.stringify(result.content).match(/pid=(\d+)/)?.[1]);
    childActive();
    return cell(model, "import asyncio\nawait asyncio.sleep(60)");
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel);
  const execution = assert.rejects(session.run("parent", controller.signal), /interrupted|without a final answer/);
  await active;
  controller.abort();
  await execution;
  await session.close();
  gone(childPid);
  gone(session.runtime.process.pid);
});

test("fermeture immédiatement après admission, bornes enfants et appels modèle", { timeout: 15_000 }, async () => {
  let calls = 0;
  const stream: StreamFn = (model, _context, options) => {
    options?.signal?.throwIfAborted();
    calls++;
    return cell(model, "0");
  };
  const maxModelCalls = 32;
  const limits = childLimits({ OCTAVE_MAX_CHILDREN: "11" });
  const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, { maxModelCalls, childLimits: limits });
  try {
    const result = await session.runtime.execute(`handles = [await task.spawn('task', name=f'w{i}') for i in range(10)]
try:
    await task.spawn('task', name='overflow')
except RuntimeError as error:
    assert 'concurrent child agents' in str(error)
else:
    raise AssertionError('limite attendue')`);
    assert.equal(result.status, "ok", result.error?.traceback.join(""));
  } finally { await session.close(); }
  assert.ok(calls <= LIMITS.concurrent * maxModelCalls);
  gone(session.runtime.process.pid);
  const bounded = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, { maxModelCalls });
  const before = calls;
  await assert.rejects(bounded.run("loop"), /model call limit/);
  assert.equal(calls - before, maxModelCalls);
});

test("la limite totale d'admissions persiste après suppression et les identifiants restent uniques", { timeout: 15_000 }, async () => {
  const stream: StreamFn = model => textReply(model, "terminé");
  const session = await AgentSession.start({ ...catalog, stream }, parentModel);
  try {
    const result = await session.runtime.execute(`ids = set()
for i in range(${LIMITS.children}):
    h = await task.spawn('task', name='reusable')
    assert h.rlm_child_id not in ids
    ids.add(h.rlm_child_id)
    rows = await task.wait([h], timeout=10)
    assert rows[0].status == 'unstructured'
    await task.delete(h)
try:
    await task.spawn('task', name='overflow')
except RuntimeError as error:
    assert 'per request' in str(error)
else:
    raise AssertionError('limite totale attendue')`);
    assert.equal(result.status, "ok", result.error?.traceback.join(""));
  } finally { await session.close(); }
});

test("les limites d'enfants se règlent par l'environnement et leurs erreurs nomment le réglage", { timeout: 30_000 }, async () => {
  for (const env of [{}, { OCTAVE_MAX_CHILDREN: "", OCTAVE_MAX_CONCURRENT_CHILDREN: " " }]) assert.deepEqual(childLimits(env), { children: 8, concurrent: 10 });
  const configured = childLimits({ OCTAVE_MAX_CHILDREN: "10", OCTAVE_MAX_CONCURRENT_CHILDREN: "5" });
  assert.deepEqual(configured, { children: 10, concurrent: 5 });
  for (const name of ["OCTAVE_MAX_CHILDREN", "OCTAVE_MAX_CONCURRENT_CHILDREN"]) for (const value of ["0", "-1", "2.5", "many"]) {
    assert.throws(() => childLimits({ [name]: value }), new RegExp(`${name} must be a positive integer`));
  }
  const stream: StreamFn = model => textReply(model, "terminé");
  const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, { childLimits: configured });
  try {
    const result = await session.runtime.execute(`async def refused(operation, setting):
    try:
        await operation
    except RuntimeError as error:
        assert setting in str(error), str(error)
    else:
        raise AssertionError('limite attendue')
for batch in range(2):
    handles = [await task.spawn('task', name=f'w{batch}-{i}', keep=True) for i in range(5)]
    if batch == 0:
        await refused(task.spawn('task', name='overflow'), 'limit of 5 concurrent child agents (OCTAVE_MAX_CONCURRENT_CHILDREN)')
        await refused(task.fork('task', name='overflow'), 'limit of 5 concurrent child agents (OCTAVE_MAX_CONCURRENT_CHILDREN)')
    await task.wait(handles)
    for h in handles:
        await task.cancel(h)
await refused(task.spawn('task', name='overflow'), 'limit of 10 child agents per request (OCTAVE_MAX_CHILDREN)')
await refused(task.fork('task', name='overflow'), 'limit of 10 child agents per request (OCTAVE_MAX_CHILDREN)')`);
    assert.equal(result.status, "ok", result.error?.traceback.join(""));
  } finally { await session.close(); }
});

test("collect et delete distinguent les noms child-N des identifiants enfants", { timeout: 15_000 }, async () => {
  const stream: StreamFn = (model, _context, options) => {
    const events = createAssistantMessageEventStream();
    const abort = () => {
      void (async () => {
        for await (const event of reply(model, [], "error")) events.push(event);
        events.end();
      })();
    };
    if (options?.signal?.aborted) abort();
    else options?.signal?.addEventListener("abort", abort, { once: true });
    return events;
  };
  const session = await AgentSession.start({ ...catalog, stream }, parentModel);
  try {
    const result = await session.runtime.execute(`from rlm import rlm
a = await rlm.spawn('task A', name='child-2')
b = await rlm.spawn('task B', name='beta')
try:
    await rlm.spawn('task collision', name=a.rlm_child_id)
except RuntimeError as error:
    assert 'Child agent names' in str(error)
else:
    raise AssertionError('un identifiant ne doit pas être un nom autorisé')
selected_a = await rlm.collect([a, a.rlm_child_id, a.name])
assert len(selected_a) == 1 and selected_a[0].rlm_child_id == a.rlm_child_id
selected_b = await rlm.collect([b, b.rlm_child_id, b.name])
assert len(selected_b) == 1 and selected_b[0].rlm_child_id == b.rlm_child_id
deleted_a = await rlm.delete_subagent(a.name)
assert deleted_a.rlm_child_id == a.rlm_child_id and deleted_a.status == 'cancelled'
remaining = await rlm.list_subagents()
assert len(remaining) == 1 and remaining[0].rlm_child_id == b.rlm_child_id
assert (await rlm.collect(b))[0].status == 'running'
deleted_b = await rlm.delete_subagent(b.rlm_child_id)
assert deleted_b.rlm_child_id == b.rlm_child_id and deleted_b.status == 'cancelled'
c = await rlm.spawn('task C', name='child-1')
assert (await rlm.collect(c.name))[0].rlm_child_id == c.rlm_child_id
assert (await rlm.delete_subagent(c)).rlm_child_id == c.rlm_child_id
assert await rlm.list_subagents() == []`);
    assert.equal(result.status, "ok", result.error?.traceback.join(""));
  } finally { await session.close(); }
});

test("principal Go sans clé OpenAI et enfants Go / OpenAI choisis explicitement au spawn", { timeout: 15_000 }, async () => {
  const goModel = "opencode-go/deepseek-v4-pro";
  const goChildModel = "opencode-go/deepseek-v4.1-flash";
  const seen: string[] = [];
  const sessionIds = new Map<string, string>();
  for (const mixed of [false, true]) {
    const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go", ...(mixed ? { OPENAI_API_KEY: "test-openai" } : {}) });
    const stream: StreamFn = (model, context, options) => {
      const selector = `${model.provider}/${model.id}`;
      const user = JSON.stringify(context.messages.find(message => message.role === "user"));
      assert.ok(options?.sessionId);
      if (sessionIds.has(user)) assert.equal(options.sessionId, sessionIds.get(user));
      else sessionIds.set(user, options.sessionId);
      const results = context.messages.filter(message => message.role === "toolResult");
      if (user.includes("go-orchestrator")) {
        assert.equal(selector, goModel);
        if (!results.length) return cell(model, `models = await task.models('', limit=100)
assert any(m.selector == '${goChildModel}' for m in models)
assert any(m.provider == 'openai' for m in models) == ${mixed ? "True" : "False"}
inherited = await task.spawn('inherited-${mixed}', name='inherited')
selected = await task.spawn('selected-${mixed}', name='selected', model='${mixed ? parentModel : goChildModel}')
assert inherited.model == '${goModel}'
assert selected.model == '${mixed ? parentModel : goChildModel}'
rows = await task.wait([inherited, selected], timeout=10)
assert all(row.status == 'unstructured' for row in rows)
assert [row.answer_text for row in rows] == ['${goModel}', '${mixed ? parentModel : goChildModel}']`);
        assert.equal(results[0]!.isError, false, JSON.stringify(results[0]!.content));
        return textReply(model, "Go vérifié");
      }
      seen.push(selector);
      return textReply(model, selector);
    };
    const session = await AgentSession.start({ ...access, stream }, goModel);
    assert.match(session.agent.state.systemPrompt, /model='provider\/model'/);
    assert.doesNotMatch(session.agent.state.systemPrompt, /openai\/modèle/);
    assert.equal(await session.run(`go-orchestrator-${mixed}`), "Go vérifié");
    gone(session.runtime.process.pid);
  }
  assert.deepEqual(seen.sort(), [goModel, goModel, goChildModel, parentModel].sort());
  assert.equal(new Set(sessionIds.values()).size, 6);
});

test("politique d'appels : principal et enfant dépassent 32 par défaut ; borne explicite propagée", { timeout: 15000 }, async () => {
  for (const maxModelCalls of [undefined, 32]) {
    const calls = new Map<string, number>();
    const traces: Record<string, unknown>[] = [];
    const stream: StreamFn = (model, _context, options) => {
      const id = options!.sessionId!;
      const n = (calls.get(id) ?? 0) + 1;
      calls.set(id, n);
      return n < 35 ? cell(model, "0", `step-${n}`) : textReply(model, "complete");
    };
    const session = await AgentSession.start({ ...catalog, stream }, parentModel, undefined, {
      maxModelCalls, onTrace: event => traces.push(event),
    });
    try {
      const child = await session.runtime.execute(`h = await task.spawn('offline-loop', name='loop')
row = await task.wait(h, timeout=10)
assert row.status == '${maxModelCalls === undefined ? "unstructured" : "error"}', row`);
      assert.equal(child.status, "ok", JSON.stringify(child));
      if (maxModelCalls === undefined) assert.equal(await session.run("offline-loop"), "complete");
      else await assert.rejects(session.run("offline-loop"), /model call limit/);
      assert.equal(calls.size, 2);
      assert.deepEqual([...calls.values()], [maxModelCalls ?? 35, maxModelCalls ?? 35]);
      const inputs = traces.filter(e => e.type === "model_input");
      assert.equal(inputs.length, 2 * (maxModelCalls ?? 35));
      assert.equal(new Set(inputs.map(e => e.callId)).size, inputs.length);
    } finally { await session.close(); }
    gone(session.runtime.process.pid);
  }
});

test("manager orchestre dev puis review : profondeur deux, descendants privés et troisième niveau refusé", async () => {
  const edges: string[] = [];
  const stream: StreamFn = (model, context) => {
    const objective = JSON.stringify(context.messages.find(m => m.role === "user"));
    const code = objective.includes("ROOT") ? `r = await task.run("MANAGER")
assert r.artifact == "reviewed", r
await task.finish(r)` : objective.includes("MANAGER") ? `dev = await task.run("DEV")
assert dev.artifact == "developed", dev
review = await task.run("REVIEW")
await task.finish(review)` : `try:
    from harness_task import Task
    await Task().spawn("too deep")
    raise AssertionError("spawn accepted")
except RuntimeError as err:
    assert "Leaf agent" in str(err)
await task.finish(dict(status="done", artifact="${objective.includes("DEV") ? "developed" : "reviewed"}", checks=[], remaining=[]))`;
    return cell(model, code);
  };
  const session = await AgentSession.start({...catalog, stream}, parentModel, undefined, {maxModelCalls: 1, onTrace: e => {
    if (e.type === "child_admitted") edges.push(String(e.parentAgentId));
  }});
  await session.run("ROOT");
  assert.equal(session.result?.artifact, "reviewed");
  assert.deepEqual(edges, ["main", "child:1", "child:1"]);
});

test("chaque agent reçoit le modèle, la date et le dossier de travail effectifs", async t => {
  const temp = await mkdtemp(join(tmpdir(), "octave-contexte-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outside = await realpath(temp);
  const root = join(outside, "projet");
  const cwd = join(root, "src");
  await mkdir(cwd, { recursive: true });
  await writeFile(join(root, ".git"), "gitdir: ../git/worktrees/projet\n");
  const prompts: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    prompts.push(getCurrentSystemPrompt(context.messages));
    if (prompts.length === 1) return cell(model, `import io, os, sys
capture = sys.stdout = io.StringIO()
os.chdir("..")
await task.run("inspection", cwd="../..", model="${secondModel}")`);
    return textReply(model, "ok");
  } }, parentModel, undefined, { cwd, resourceDiscovery: "none" });
  t.after(() => session.close());
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 2, 23, 59, 59) });
  await session.runTurn("délègue");
  session.configure({ model: secondModel });
  t.mock.timers.tick(2000);
  await session.runTurn("reprends");
  const check = await session.runtime.execute("assert capture.getvalue() == '', capture.getvalue()");
  assert.equal(check.status, "ok", check.error?.evalue);
  const contexts = prompts.map(prompt => {
    const blocks = [...prompt.matchAll(/<environment_context>\n(.+)\n<\/environment_context>/g)];
    assert.equal(blocks.length, 1);
    return JSON.parse(blocks[0]![1]!);
  });
  assert.deepEqual(contexts, [
    { model: parentModel, current_date: "2026-01-02", cwd, workspace_root: root, git: true },
    { model: secondModel, current_date: "2026-01-02", cwd: outside, workspace_root: outside, git: false },
    { model: parentModel, current_date: "2026-01-02", cwd: root, workspace_root: root, git: true },
    { model: secondModel, current_date: "2026-01-03", cwd: root, workspace_root: root, git: true },
  ]);
  assert.doesNotMatch(session.agent.state.systemPrompt, /<environment_context>/);
});
