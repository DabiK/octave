import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession } from "../src/session.ts";
import { loadAgentResources } from "../src/agent-resources.ts";
import type { SessionOptions } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import { parseSubagentsArgs } from "../src/cli-options.ts";
import { subagentPolicy } from "../src/subagents.ts";
import { agentInstructions, DELEGATION_API, PRINCIPAL_INSTRUCTIONS, SOLO_INSTRUCTIONS, WORKER_INSTRUCTIONS } from "../src/agent-instructions.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop" = "toolUse") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}
function cell(id: string, code: string): AssistantMessage["content"][number] {
  return { type: "toolCall", id, name: "python_repl", arguments: { code } };
}

test("les quatre rôles conservent les règles de travail et découvrent seulement les capacités actives", () => {
  for (const role of ["main", "solo", "manager", "leaf"] as const) {
    const withCompaction = role === "main" || role === "solo";
    const prompt = agentInstructions(role, { displayChars: 1234, completion: true, reminders: true,
      objective: withCompaction ? "Conserver le calcul" : undefined });
    for (const fragment of [
      "when displaying it to the model", "asyncio.gather", "conditional decisions sequential",
      "Before finishing, use your observations to check the deliverable", "reminder.every(", "reminder.on_change(",
      "1234 UTF-16 code units", "task.finish(",
    ]) assert.ok(prompt.includes(fragment), `${role} · ${fragment}`);
    assert.equal(prompt.includes("compaction.read_json("), withCompaction, role);
    assert.equal(prompt.includes("Conserver le calcul"), withCompaction, role);
    assert.equal(prompt.includes("task.spawn("), role === "main" || role === "manager", role);
    assert.equal(prompt.includes("task.fork("), role === "main", role);
    const minimal = agentInstructions(role, { displayChars: 1234, completion: false, reminders: false });
    assert.doesNotMatch(minimal, /reminder\.|compaction\.|task\.finish\(|shared-repl/, role);
  }
});

test("le principal et le manager examinent la remise avant de la transmettre", () => {
  for (const role of ["main", "manager", "leaf", "solo"] as const) {
    const prompt = agentInstructions(role, { displayChars: 4096, completion: true, reminders: false });
    const delegates = role === "main" || role === "manager";
    assert.doesNotMatch(prompt, /if r\.status[^\n]*:\s*await task\.finish\(r\)/, role);
    assert.equal(prompt.includes("await task.finish(r)"), delegates, role);
    if (delegates) {
      assert.match(prompt, /r\.artifact, r\.checks and r\.remaining[^\n]*criteria[^\n]*done/, role);
      assert.match(prompt, /partial or blocked[^\n]*gaps[^\n]*new cell[^\n]*await task\.finish\(r\)/, role);
    }
  }
});

test("politique unique : CLI, défaut et validation avant toute résolution/runtime", async () => {
  assert.deepEqual(parseSubagentsArgs(["--chat", "--subagents", "off", "--debug"]), { args: ["--chat", "--debug"], subagents: "disabled" });
  assert.deepEqual(parseSubagentsArgs(["--subagents", "on", "travail", "--subagents", "off"]), { args: ["travail", "--subagents", "off"], subagents: "enabled" });
  assert.equal(parseSubagentsArgs(["travail"]).subagents, "enabled");
  for (const args of [["--subagents"], ["--subagents", "disabled"], ["--subagents", "off", "--subagents", "on"]]) {
    assert.throws(() => parseSubagentsArgs(args), /--subagents on\|off/);
  }
  assert.throws(() => Reflect.apply(subagentPolicy, null, ["invalid"]), /enabled or disabled/);
  let resolved = 0;
  await assert.rejects(AgentSession.start({ ...catalog, resolve() { resolved++; throw new Error("must not resolve"); } }, selector, undefined,
    JSON.parse('{"subagents":"invalid"}')), /enabled or disabled/);
  assert.equal(resolved, 0);
});

test("solo : façade réduite et tous les imports/dispatchs refusés avant modèle/admission/runtime", { timeout: 10000 }, async () => {
  let resolved = 0, listed = 0, streamed = 0;
  const agents: string[] = [], traces: Record<string, unknown>[] = [];
  const options: SessionOptions = { subagents: "disabled", onAgent(_agent, id) { agents.push(id); }, onTrace(event) { traces.push(event); } };
  const session = await AgentSession.start({ ...catalog,
    resolve(value) { resolved++; return catalog.resolve(value); },
    list(options) { listed++; return catalog.list(options); },
    stream: model => { streamed++; return response(model, [{ type: "text", text: "fini" }], "stop"); },
  }, selector, undefined, options);
  options.subagents = "enabled"; // caller mutation cannot change a started session's policy
  try {
    assert.equal(session.subagents, "disabled");
    assert.ok(!session.resources.skills.some(skill => skill.name === "shared-repl"));
    const facade = await session.runtime.execute(`assert 'rlm' not in globals()
assert {n for n in dir(task) if not n.startswith('_')} == {'request', 'finish'}
assert callable(bash) and callable(environment) and callable(repl.read)
from rlm import host_request`);
    assert.equal(facade.status, "ok", facade.error?.evalue);
    for (const operation of ["rlm.run", "rlm.spawn", "rlm.collect", "rlm.list_subagents", "rlm.delete_subagent", "rlm.find_models",
      "rlm.create_session", "rlm.factory.run", "task.spawn", "task.advise", "task.run", "task.wait", "task.collect", "task.list", "task.models", "task.delete"]) {
      const denied = await session.runtime.execute(`await host_request(${JSON.stringify(operation)}, {'prompt': 'test', 'kwargs': {'name':'blocked', 'model':'invalid/model'}, 'targets':[], 'timeout_ms':0})`);
      assert.equal(denied.status, "error", operation);
      assert.match(denied.error?.evalue ?? "", /Subagents disabled \(subagents=disabled\)/);
      assert.equal(session.runtime.usable, true);
    }
    for (const code of [
      "import rlm as imported\nawait imported.spawn('test', name='imported')",
      "from rlm import rlm as bypass\nawait bypass.spawn('test', name='namespace')",
      "from harness_task import Task\nawait Task().run('test')",
      "from rlm.repl import host_request as raw_request\nreply = await raw_request({'type':'rlm.run'})\nassert reply['status']=='error' and 'Subagents disabled' in reply['error']",
    ]) {
      const result = await session.runtime.execute(code);
      if (code.includes("raw_request")) assert.equal(result.status, "ok", result.error?.evalue);
      else { assert.equal(result.status, "error"); assert.match(result.error?.evalue ?? "", /Subagents disabled/); }
    }
    assert.equal((await session.runtime.execute("saved=41\nassert saved+1==42")).status, "ok");
    assert.equal(resolved, 1); assert.equal(listed, 0); assert.equal(streamed, 0);
    assert.deepEqual(agents, ["main"]);
    assert.equal(traces.filter(e => e.type === "child_admitted").length, 0);
    assert.equal(traces.filter(e => e.type === "runtime_event" && (e.event as { event?: string })?.event === "ready").length, 1);
    assert.equal(await session.runTurn("terminer"), "fini");
  } finally { await session.close(); }
  assert.equal(session.runtime.process.exitCode, 0);
});

test("solo : paires outil intactes après refus, Python/disque/bash persistants et remise finale", { timeout: 10000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-solo-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  let calls = 0;
  const traces: Record<string, unknown>[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
    calls++;
    assert.equal(options?.reasoning, "high");
    const systems = context.messages.filter(m => m.role === "system");
    const system = systems.map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n");
    const tools = systems.flatMap(m => m.toolsAdded ?? []);
    assert.ok(system.includes(SOLO_INSTRUCTIONS));
    assert.doesNotMatch(system, /delegat|worker|leaf|children|task\.(run|spawn|wait|collect)|rlm\./i);
    assert.match(system, /Keep expensive reads, searches and results/);
    assert.match(system, /dir\(\).*help\(/);
    assert.match(system, /await task\.request\(\)/);
    assert.doesNotMatch(system, /shared-repl|team\.|team_brief|task\.(fork|checkpoint)/);
    assert.equal(tools.length, 1); assert.equal(tools[0]?.name, "python_repl");
    if (calls === 1) return response(model, [cell("denied", "saved=41\nfrom rlm import host_request\nawait host_request('rlm.run')"),
      cell("recovered", "from pathlib import Path\nPath('result.txt').write_text(str(saved+1))\nr=await bash('cat result.txt')\nassert r.exit_code==0 and r.output=='42'\nsaved+=1")]);
    const results = context.messages.filter(m => m.role === "toolResult");
    assert.deepEqual(results.slice(0, 2).map(m => [m.toolCallId, m.isError]), [["denied", true], ["recovered", false]]);
    assert.match(JSON.stringify(results[0]), /Subagents disabled/);
    const request = calls === 2 ? "premier" : "second";
    return response(model, [cell(`finish-${calls}`, `assert await task.request()==${JSON.stringify(request)}\nassert saved==42\nawait task.finish(dict(status='done',artifact={'value':saved},checks=['bash et état'],remaining=[]))`)]);
  } }, selector, undefined, { cwd, subagents: "disabled", onTrace: event => traces.push(event) });
  const pid = session.runtime.process.pid, agent = session.agent;
  try {
    assert.match(agent.state.systemPrompt, /Base your validation on available observations/);
    assert.equal(JSON.parse(await session.runTurn("premier")).artifact.value, 42);
    assert.equal(JSON.parse(await session.runTurn("second")).artifact.value, 42);
    assert.equal(readFileSync(join(cwd, "result.txt"), "utf8"), "42");
    assert.equal(session.runtime.process.pid, pid); assert.equal(session.agent, agent);
    assert.equal(traces.filter(e => e.type === "agent_created" && e.subagents === "disabled").length, 1);
    assert.equal(traces.filter(e => e.type === "child_admitted").length, 0);
  } finally { await session.close(); }
  assert.throws(() => process.kill(pid!, 0), { code: "ESRCH" });
});

test("solo : le projet peut fournir son propre guide shared-repl", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-local-skill-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, ".agents/skills/shared-repl");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: shared-repl\ndescription: Guide du projet\n---\nContenu à la demande");
  const { prompt } = await loadAgentResources(cwd, "project", false);
  assert.match(prompt, /Guide du projet/);
  assert.doesNotMatch(prompt, /Contenu à la demande/);
});

test("mode par défaut conservé : prompt principal/API, façade normale et politique observée", async () => {
  const traces: Record<string, unknown>[] = [];
  const session = await AgentSession.start({ ...catalog, stream: model => response(model, [{ type: "text", text: "ok" }], "stop") }, selector,
    undefined, { onTrace: event => traces.push(event) });
  try {
    assert.equal(session.subagents, "enabled");
    for (const text of [PRINCIPAL_INSTRUCTIONS, DELEGATION_API]) assert.ok(session.agent.state.systemPrompt.includes(text));
    assert.ok(!session.agent.state.systemPrompt.includes(WORKER_INSTRUCTIONS));
    assert.ok(!session.agent.state.systemPrompt.includes(SOLO_INSTRUCTIONS));
    const prompt = session.agent.state.systemPrompt;
    assert.match(prompt, /convey the request and its criteria faithfully/);
    assert.match(prompt, /independent perspective or a task unrelated to this context/);
    assert.match(prompt, /help\(task\.spawn\)/);
    assert.match(prompt, /team_brief=/);
    assert.match(prompt, /access=/);
    assert.ok(prompt.includes("team.send(peer['id']"));
    const result = await session.runtime.execute(`assert all(callable(getattr(task,n)) for n in ['run','spawn','wait','collect','request','finish'])
assert 'rlm' not in globals() and await task.list()==[]
help(task.spawn)
help(task.wait)`);
    assert.equal(result.status, "ok", result.error?.evalue);
    assert.match(result.stdout, /team_brief.*visible/s);
    assert.match(result.stdout, /r\.answer_text/);
    assert.equal(traces.find(e => e.type === "agent_created")?.subagents, "enabled");
  } finally { await session.close(); }
});

test("CLI/factory : payload fournisseur réel intercepté et journaux one-shot/chat cohérents", { timeout: 15000 }, t => {
  const directory = mkdtempSync(join(tmpdir(), "harness-solo-cli-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cliPath = resolve("src/cli.ts");
  const cwd = join(directory, "repo");
  const skillDir = join(cwd, ".agents/skills/report");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(cwd, "AGENTS.md"), "CLI_PROJECT_RULE");
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: report\ndescription: CLI_PROJECT_SKILL\n---\nCLI_SKILL_BODY");
  const fixture = join(directory, "fetch.mjs"), payload = join(directory, "payload.json");
  writeFileSync(fixture, `import {writeFileSync} from 'node:fs';
globalThis.fetch=async (_url,options)=>{writeFileSync(${JSON.stringify(payload)},options.body);return new Response(JSON.stringify({error:{message:'offline-test',type:'test'}}),{status:400,headers:{'content-type':'application/json'}})};`);
  for (const policy of ["off", "on"]) {
    const logs = join(directory, policy);
    const env = { ...process.env, HARNESS_AUTH_DIR: directory, HARNESS_SESSION_LOG_DIR: logs, PI_MODEL: selector, OPENCODE_GO_API_KEY: "test-only", OPENCODE_API_KEY: "", OPENAI_API_KEY: "" };
    const result = spawnSync(process.execPath, ["--import", fixture, cliPath, "--subagents", policy, "effectuer le travail"], { cwd, encoding: "utf8", env, timeout: 5000 });
    assert.ifError(result.error); assert.equal(result.status, 1, result.stderr);
    const sent = JSON.parse(readFileSync(payload, "utf8"));
    const system = JSON.stringify(sent.messages.filter((m: { role: string }) => ["system", "developer"].includes(m.role)));
    assert.match(system, /CLI_PROJECT_RULE/);
    assert.match(system, /CLI_PROJECT_SKILL/);
    assert.match(system, /playwright-cli/);
    assert.doesNotMatch(system, /playwright-cli snapshot/);
    assert.doesNotMatch(system, /CLI_SKILL_BODY/);
    assert.equal(sent.tools.length, 1); assert.equal(sent.tools[0].function.name, "python_repl");
    if (policy === "off") assert.doesNotMatch(system, /delegat|worker|leaf|children|task\.(run|spawn|wait|collect)|rlm\./i);
    else assert.match(system, /task\.run/);
    const identity = JSON.parse(readFileSync(join(logs, readdirSync(logs)[0]!, "session.json"), "utf8"));
    assert.equal(identity.subagents, policy === "off" ? "disabled" : "enabled");
    const events = readFileSync(join(logs, readdirSync(logs)[0]!, "events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(events.find(e => e.type === "agent_created").data.subagents, identity.subagents);
    assert.equal(events.filter(e => e.type === "worker_created").length, 0);
  }
  const logs = join(directory, "chat");
  const result = spawnSync(process.execPath, ["--import", fixture, cliPath, "--chat", "--subagents", "off"], { cwd, input: "/skills\n/new\n/skills\n/exit\n", encoding: "utf8", timeout: 5000,
    env: { ...process.env, HARNESS_AUTH_DIR: directory, HARNESS_SESSION_LOG_DIR: logs, PI_MODEL: selector, OPENCODE_GO_API_KEY: "test-only" } });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/CLI_PROJECT_SKILL/g)?.length, 2);
  const identities = readdirSync(logs).map(id => JSON.parse(readFileSync(join(logs, id, "session.json"), "utf8")));
  assert.equal(identities.length, 2); assert.ok(identities.every(i => i.mode === "chat" && i.subagents === "disabled"));
});

test("solo : annulation cellule/run ferme le kernel sans créer d'enfant", { timeout: 10000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const agents: string[] = [];
  const session = await AgentSession.start({ ...catalog, stream: model => {
    calls++;
    return response(model, [cell("sleep", "import asyncio\nprint('solo-active',flush=True)\nawait asyncio.sleep(30)")]);
  } }, selector, controller.signal, { subagents: "disabled", onAgent(_agent, id) { agents.push(id); }, onTrace(event) {
    const runtime = event.event as { event?: string; text?: string } | undefined;
    if (runtime?.event === "stdout" && runtime.text === "solo-active") controller.abort();
  } });
  const pid = session.runtime.process.pid;
  try { await assert.rejects(session.run("attendre", controller.signal)); }
  finally { await session.close(); }
  assert.equal(calls, 1); assert.deepEqual(agents, ["main"]);
  assert.throws(() => process.kill(pid!, 0), { code: "ESRCH" });
});
