import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { cityData, readSessionEvents } from "../src/city-data.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

const modelName = "openai/gpt-4.1-mini";
const usageKeys = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;
function reply(model: Parameters<StreamFn>[0], content: AssistantMessage["content"][number], input: number, cost?: number, fromProvider = true) {
  const stopReason = content.type === "toolCall" ? "toolUse" : "stop";
  const tokens = { input, output: 2, cacheRead: 3, cacheWrite: 5, totalTokens: input + 10 };
  const usage = { ...tokens, ...(cost === undefined ? {} : { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
    total: cost, totalFromProvider: fromProvider } }) } as AssistantMessage["usage"];
  const message: AssistantMessage = { role: "assistant", content: [content], stopReason, api: model.api, provider: model.provider,
    model: model.id, timestamp: Date.now(), usage };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}
const cell = (id: string, code: string) => ({ type: "toolCall" as const, id, name: "python_repl", arguments: { code } });
const finish = "await task.finish(dict(status='done', artifact={}, checks=[], remaining=[]))";

test("l'ancienne session d98a684f se redessine à l'identique", () => {
  const journal = gunzipSync(readFileSync(new URL("./fixtures/d98a684f.events.jsonl.gz", import.meta.url))).toString("utf8");
  const events: SessionEvent[] = journal.trimEnd().split("\n").map(line => JSON.parse(line));
  const expected = JSON.parse(readFileSync(new URL("../web/src/sessions/d98a684f.json", import.meta.url), "utf8"));
  assert.deepStrictEqual(cityData(events), expected);
});

test("une session au nouveau format s'ouvre dans la ville", { timeout: 20000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "harness-city-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = "SECRET_TEST_VILLE";
  const log = new SessionLog({ root, mode: "one-shot", model: modelName, secrets: [secret] });
  const calls = new Map<string, number>();
  const stream: StreamFn = (model, context) => {
    const request = context.messages.findLast(message => message.role === "user")?.content;
    const objective = typeof request === "string" ? request : request?.map(block => block.type === "text" ? block.text : "").join("") ?? "";
    const n = (calls.get(objective) ?? 0) + 1;
    calls.set(objective, n);
    if (objective === "demande" && n === 1) return reply(model, cell("deleguer", `etat = 41
async with shared('notes') as env:
    env.notes = []
ouvrier = await task.spawn('éclaireur', name='eclaireur', access={'notes':'read'})
assert (await task.wait(ouvrier)).status == 'done'
repere = await task.checkpoint('base')
etat = 42
branche = await task.fork('branche', name='branche', at=repere, access={'notes':'append'})
assert (await task.wait(branche)).status == 'done'`), 11, 0.125);
    if (objective === "demande" && n === 2) {
      const result = context.messages.at(-1);
      assert.ok(result?.role === "toolResult" && !result.isError, JSON.stringify(result));
      return reply(model, { type: "text", text: "Session terminée." }, 17, 0.5, false);
    }
    if (objective === "éclaireur" && n === 1) return reply(model, cell("observer", `async with shared('notes') as env:
    assert env.notes == []
print('${secret}')`), 23);
    if (objective === "éclaireur" && n === 2) return reply(model, cell("remettre", finish), 29, 0.25);
    if (objective === "branche" && n === 1) return reply(model, cell("deposer", `assert etat == 41
valeur = '_'.join(('VALEUR', 'PRIVEE', 'VILLE'))
async with shared('notes') as env:
    env.notes.append(valeur)
print(valeur)
${finish}`), 31, 1);
    assert.fail(`Appel scripté inattendu pour ${objective} (${n}).`);
  };
  try {
    const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
    const session = await AgentSession.start({ ...access, stream }, modelName, undefined, { onAgent: log.onAgent, onTrace: log.onTrace });
    try { assert.equal(await session.run("demande"), "Session terminée."); }
    finally { await session.close(); }
  } finally { log.finish("finished"); }

  const events = await readSessionEvents(log.directory);
  const city = cityData(events);
  const start = Date.parse(events.find(event => event.type === "turn_started")!.at);
  const time = (event: SessionEvent) => Date.parse(event.at) - start;
  assert.deepStrictEqual(city.agents.map(agent => [agent.id, agent.parent]), [["main", null], ["child:1", "main"], ["child:2", "main"]]);
  const workers = events.filter(event => event.type === "worker_created");
  assert.deepStrictEqual(workers.map(({ data }) => [data.kind, data.base, data.access, data.depth]),
    [["spawn", undefined, { notes: "read" }, 1], ["fork", "base", { notes: "append" }, 1]]);
  assert.deepStrictEqual(city.agents.slice(1).map(({ id, kind, base, access, depth }) => [id, kind, base, access, depth]),
    workers.map(({ agentId, data }) => [agentId, data.kind, data.base, data.access, data.depth]));
  assert.deepStrictEqual(city.agents.map(agent => agent.calls), [2, 2, 1]);
  for (const agent of city.agents) {
    const answers = events.filter(event => event.type === "assistant_message" && event.agentId === agent.id);
    const usages = answers.map(event => event.data.usage as Record<string, number>);
    for (const key of usageKeys) assert.equal(agent.usage?.[key], usages.reduce((sum, usage) => sum + usage[key]!, 0));
    const starts = events.filter(event => event.type === "model_started" && event.agentId === agent.id);
    assert.equal(agent.calls, starts.length);
    assert.deepStrictEqual(city.calls.filter(call => call.a === agent.id), starts.map(event => {
      const answer = answers.find(answer => answer.data.callId === event.data.callId)!;
      // Lot D6 : chaque appel porte l'usage de la réponse qui le clôt, coût compris quand il est journalisé.
      const { input, output, cacheRead, cacheWrite, cost } = answer.data.usage as Record<string, any>;
      return { a: agent.id, s: time(event), e: time(answer), id: event.data.callId, stop: answer.data.stopReason,
        u: { input, output, cacheRead, cacheWrite, ...(cost ? { cost: { total: cost.total, totalFromProvider: cost.totalFromProvider } } : {}) } };
    }));
  }
  assert.deepStrictEqual(city.agents.map(agent => agent.usage?.cost), [
    { total: 0.625, totalFromProvider: false }, undefined, { total: 1, totalFromProvider: true },
  ]);
  assert.equal(Object.hasOwn(city.agents[1]!.usage!, "cost"), false);
  assert.equal(city.cancelAt, null);
  assert.equal(city.agents[0]!.status, "done");
  assert.deepStrictEqual(city.checkpoints?.map(({ agent, name }) => [agent, name]), [["main", "base"]]);
  assert.deepStrictEqual(city.checkpoints, events.filter(event => event.type === "checkpoint_created")
    .map(event => ({ t: time(event), agent: event.agentId, name: event.data.name })));
  assert.deepStrictEqual(city.shared?.map(({ agent, versions }) => [agent, versions]), [["main", { notes: 1 }], ["child:2", { notes: 2 }]]);
  assert.deepStrictEqual(city.shared, events.filter(event => event.type === "shared_commit")
    .map(event => ({ t: time(event), agent: event.agentId, spaces: event.data.spaces, versions: event.data.versions,
      ...(event.data.cellId !== undefined ? { cell: event.data.cellId } : {}), ...(event.data.bytes !== undefined ? { bytes: event.data.bytes } : {}) })));
  assert.doesNotMatch(JSON.stringify(city), /VALEUR_PRIVEE_VILLE|SECRET_TEST_VILLE/);
});

const event = (type: string, ms: number, data: SessionEvent["data"] = {}): SessionEvent => ({
  schemaVersion: 1, sessionId: "12345678-fixture", seq: 1, at: new Date(ms).toISOString(), turnId: "1", type, agentId: "main", data,
});
const simpleSession = [
  event("session_started", 100, { model: modelName }), event("agent_created", 105, { model: modelName }),
  event("turn_started", 120), event("user_message", 122, { excerpt: { text: "demande" } }),
  event("turn_settled", 135), event("session_finished", 140, { status: "finished" }),
];

test("un événement inconnu est ignoré sans erreur", () => {
  const before = event("team_message", 0, { text: "MESSAGE-PRIVE" });
  const after = event("worker_variables", 999, { values: { x: "VALEUR-PRIVEE" } });
  assert.deepStrictEqual(cityData([before, ...simpleSession, after]), cityData(simpleSession));
});

test("la commande city écrit les données d'une session", async t => {
  const root = mkdtempSync(join(tmpdir(), "harness-city-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const journal = join(root, "events.jsonl"), output = join(root, "ville.json");
  writeFileSync(journal, simpleSession.map(event => JSON.stringify(event)).join("\n") + "\n");
  const run = (input: string) => spawnSync(process.execPath, ["scripts/city-data.ts", input, output], { encoding: "utf8", timeout: 5000 });
  for (const input of [root, journal]) {
    const result = run(input);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^[^\n]+\n$/);
    assert.deepStrictEqual(JSON.parse(readFileSync(output, "utf8")), cityData(simpleSession));
  }
  assert.deepStrictEqual(await readSessionEvents(journal), simpleSession);
  const missing = run(join(root, "session-absente"));
  assert.ifError(missing.error);
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /session-absente/);
});

test("journal en cours : une dernière ligne partielle est ignorée, une ligne invalide au milieu est refusée", async t => {
  const directory = mkdtempSync(join(tmpdir(), "city-partial-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lines = gunzipSync(readFileSync(new URL("./fixtures/d98a684f.events.jsonl.gz", import.meta.url))).toString("utf8").trimEnd().split("\n");
  const path = join(directory, "events.jsonl");
  writeFileSync(path, lines.join("\n") + "\n" + lines.at(-1)!.slice(0, 40));
  assert.equal((await readSessionEvents(path)).length, lines.length);
  writeFileSync(path, [lines[0], "{pas du json", ...lines.slice(1)].join("\n") + "\n");
  await assert.rejects(readSessionEvents(path), /Ligne 2 du journal invalide/);
});
