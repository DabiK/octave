import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import type { ReplObserver } from "../src/repl-tool.ts";
import { AgentSession } from "../src/session.ts";
import { inspectSession, SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

const modelName = "opencode-go/deepseek-v4.1-flash";
const secret = "CLE_JOURNAL_D4_synthetique_4791";
const sharedValue = `été ${secret}`;
const variableValue = "VALEUR-PYTHON-PRIVEE-D4";
const alpha = "child:1", beta = "child:2";
const brief = `Publier les tâches, clé ${secret}`;
const longMessage = "M" + "é".repeat(1023);
const usage = { input: 101, output: 22, cacheRead: 7, cacheWrite: 3, totalTokens: 133,
  cost: { input: 0.1, output: 0.15, cacheRead: 0, cacheWrite: 0, total: 0.25, totalFromProvider: true } };
const loggedUsage = { input: 101, output: 22, cacheRead: 7, cacheWrite: 3, totalTokens: 133, cost: { total: 0.25, totalFromProvider: true } };
const excerpt = (text: string) => ({ text, truncated: false, redactedChars: text.length });
const finish = "await task.finish(dict(status='done', artifact='ok', checks=[], remaining=[]))";
const traceTypes = ["team_message_sent", "team_message_delivered", "team_notice", "shared_commit", "compaction_usage", "compaction_finished",
  "compaction_refused", "worker_variables", "agent_settled", "child_admitted"];
const messageText = (message?: Message) => typeof message?.content === "string" ? message.content
  : (message?.content ?? []).flatMap(block => block.type === "text" ? [block.text] : []).join("");

function response(model: Parameters<StreamFn>[0], text: string, id?: string) {
  const stopReason = id ? "toolUse" : "stop";
  const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason,
    timestamp: Date.now(), usage: structuredClone(usage),
    content: id ? [{ type: "toolCall", id, name: "python_repl", arguments: { code: text } }] : [{ type: "text", text }] };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}

async function runTeam(t: TestContext, options: { unread?: boolean; compaction?: boolean; manyNames?: boolean; lots?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "harness-journal-equipe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = new SessionLog({ root: directory, mode: "chat", model: modelName, environment: { OPENCODE_GO_API_KEY: secret } });
  const calls = new Map<string, number>();
  const traces: Parameters<ReplObserver>[0][] = [];
  let summaryCalls = 0, scriptError: unknown;
  const gate = `import asyncio
from pathlib import Path
gate = Path(${JSON.stringify(directory)})
async def wait_for(name):
    async with asyncio.timeout(5):
        while not (gate / name).exists():
            await asyncio.sleep(.01)
`;
  const team = `${options.lots ? "await shared.lots.create('lots', {'T1': {'n': 0}, 'T2': {'n': 9}})\n" : ""}a = await task.spawn('alpha', name='alpha', team_brief=${JSON.stringify(brief)}, access={'tasks': 'write', 'infos': 'write', 'lots': 'write'})
b = await task.spawn('beta', name='beta', team_brief='Relire les tâches')
rows = await task.wait([a, b])
assert [row.status for row in rows] == ['done', 'done'], rows
${finish}`;
  const alphaCode = gate + `await wait_for('beta-prêt')
receiver = next(row['id'] for row in await team.roster() if row['name'] == 'beta')
try:
    await team.send('absent', 'MESSAGE-REFUSE-D4')
except RuntimeError:
    pass
else:
    raise AssertionError('destinataire absent accepté')
assert await team.send(receiver, ${JSON.stringify(`Clé ${secret}`)}) == {'seq': 1}
assert await team.send(receiver, 'M' + 'é' * 1023) == {'seq': 2}
${options.unread ? "assert await team.send(receiver, 'Dernier message') == {'seq': 3}\n" : ""}(gate / 'envoyés').touch()
z = ''.join(['VALEUR-PYTHON-', 'PRIVEE-D4'])
visible = ${JSON.stringify(secret)}
globals()[visible] = z
${options.manyNames ? "for _i in range(205): globals()['v%03d' % _i] = None\n" : ""}async with shared('tasks', 'infos') as env:
    env.tasks = ['été ' + visible]
    env.infos = {'n': 2}
${options.lots ? `release = asyncio.Event()
async def publish_lots():
    await release.wait()
    async with shared.lots('lots', 'T1') as lots:
        lots['T1']['n'] = 1
pending = asyncio.create_task(publish_lots())
` : finish}`;
  const read = `inbox = await team.messages(unread=True${options.unread ? ", after=1" : ""})
assert [row['seq'] for row in inbox] == ${options.unread ? "[2, 3]" : "[1, 2]"}
assert await team.messages(unread=True${options.unread ? ", after=1" : ""}) == []
${options.manyNames ? `import harness_python_state as _state, time as _time
_state.emit = lambda *_: _time.sleep(3)
` : ""}${finish}`;
  let session: AgentSession | undefined;
  try {
    session = await AgentSession.start({ ...createModelAccess({ OPENCODE_GO_API_KEY: secret }), stream(model, context, request) {
      try {
        if (request?.sessionId?.endsWith(":compaction")) {
          ++summaryCalls;
          assert.ok(summaryCalls <= 2);
          return response(model, summaryCalls === 1 ? "La session doit encore réunir les résultats." : "x".repeat(513));
        }
        const actor = messageText(context.messages.find(message => message.role === "user"));
        const call = (calls.get(actor) ?? 0) + 1;
        calls.set(actor, call);
        const code = ({
          principal: options.compaction ? [
            "print('x' * 20000)",
            "assert (await compaction.compact())['status'] == 'pending'",
            "assert (await compaction.status())['status'] == 'published'\nawait compaction.compact()",
            "assert (await compaction.status())['reason'] == 'summary_size_refused'\n" + team,
          ] : [team],
          alpha: options.lots ? [alphaCode, "release.set()\nawait pending\n" + finish] : [alphaCode],
          beta: [gate + "(gate / 'beta-prêt').touch()\nawait wait_for('envoyés')",
            ...(options.unread ? [] : ["rappel = 1", "rappel += 1", finish]), read],
        } as Record<string, string[]>)[actor]?.[call - 1];
        assert.ok(code, `Appel inattendu de ${actor} (${call})`);
        return response(model, code, `${actor}-${call}`);
      } catch (error) { scriptError = error; throw error; }
    } }, modelName, undefined, { cwd: directory, discovery: !!options.manyNames, resourceDiscovery: "none", teamReminderEvery: options.unread ? 0 : 2,
      maxModelCalls: 9, replDisplayChars: 24_576,
      ...(options.compaction ? { compaction: { directory: join(directory, "compaction"), objective: "Réunir les résultats",
        contextWindow: 64_000, reserveTokens: 4000, keepRecentTokens: 1, maxSummaryChars: 512, summaryTokens: 500 } } : {}),
      onTrace(event) {
        log.onTrace(event);
        if (traceTypes.includes(event.type) || event.type === "cell_start"
          || event.type === "runtime_event" && (event.event as { id?: string }).id === "shutdown") traces.push(event);
      }, onAgent: log.onAgent,
    });
    try { assert.equal(JSON.parse(await session.runTurn("principal")).artifact, "ok"); }
    catch (error) { throw scriptError ?? error; }
    await session.close();
    log.finish("finished");
    const raw = readFileSync(log.path, "utf8");
    const events = raw.trimEnd().split("\n").map(line => JSON.parse(line) as SessionEvent);
    return { directory, log, raw, events, traces, of: (type: string, agentId?: string) => events.filter(event =>
      event.type === type && (!agentId || event.agentId === agentId)).map(event => event.data) };
  } finally { try { await session?.close(); } finally { log.finish("error"); } }
}

test("chaque message d'équipe est journalisé à l'envoi", { timeout: 20_000 }, async t => {
  const { of, raw } = await runTeam(t);
  assert.deepEqual(of("team_message_sent", alpha), [
    { seq: 1, from: alpha, to: beta, message: excerpt("Clé [REDACTED]") },
    { seq: 2, from: alpha, to: beta, message: excerpt(longMessage) },
  ]);
  assert.equal(raw.includes(secret), false);
});

test("chaque message d'équipe est journalisé à la livraison", { timeout: 20_000 }, async t => {
  const { of } = await runTeam(t, { unread: true });
  assert.deepEqual(of("team_message_sent").map(data => data.seq), [1, 2, 3]);
  assert.deepEqual(of("team_message_delivered"), [{ seq: 2, to: beta }, { seq: 3, to: beta }]);
});

test("le team_brief et les avis d'équipe sont journalisés", { timeout: 20_000 }, async t => {
  const { of } = await runTeam(t);
  assert.deepEqual(of("worker_created", alpha)[0]?.teamBrief, excerpt("Publier les tâches, clé [REDACTED]"));
  assert.deepEqual(of("worker_created", beta)[0]?.teamBrief, excerpt("Relire les tâches"));
  const calls = of("model_started", beta);
  assert.equal(calls.length, 5);
  assert.deepEqual(of("team_notice", beta), [
    { kind: "arrival", pending: 2, callId: calls[1]!.callId },
    { kind: "reminder", pending: 2, callId: calls[3]!.callId },
    { kind: "finish", pending: 2, callId: calls[4]!.callId },
  ]);
});

test("un dépôt dans un espace partagé donne sa cellule et la taille de chaque espace", { timeout: 20_000 }, async t => {
  const { of, traces, raw } = await runTeam(t, { lots: true });
  const cellId = traces.find(event => event.type === "cell_start" && event.agentId === alpha
    && typeof event.code === "string" && event.code.includes("env.tasks ="))?.cellId;
  assert.equal(typeof cellId, "string");
  const laterCellId = traces.find(event => event.type === "cell_start" && event.agentId === alpha
    && typeof event.code === "string" && event.code.startsWith("release.set()"))?.cellId;
  assert.equal(typeof laterCellId, "string");
  assert.notEqual(laterCellId, cellId);
  const [commit, lots] = of("shared_commit", alpha);
  assert.equal(of("shared_commit").length, 2);
  assert.equal(typeof commit?.transaction, "string");
  assert.equal(typeof lots?.transaction, "string");
  assert.deepEqual(commit, { transaction: commit!.transaction, sequence: 1, cellId, spaces: ["tasks", "infos"], versions: { tasks: 1, infos: 1 },
    bytes: { tasks: Buffer.byteLength(JSON.stringify([sharedValue])), infos: Buffer.byteLength('{"n":2}') } });
  assert.deepEqual(lots, { transaction: lots!.transaction, sequence: 2, cellId, spaces: ["lots"],
    bytes: { lots: Buffer.byteLength(JSON.stringify([["T1", { version: 2, owner: null, data: { n: 1 } }], ["T2", { version: 1, owner: null, data: { n: 9 } }]])) } });
  assert.equal(raw.includes(sharedValue), false);
  assert.equal(raw.includes(secret), false);
});

test("la compaction journalise son usage ou son refus", { timeout: 20_000 }, async t => {
  const { of, traces } = await runTeam(t, { compaction: true });
  const measured = traces.filter(event => event.type === "compaction_usage");
  assert.equal(measured.length, 2);
  for (const event of measured) assert.ok(Number.isSafeInteger(event.durationMs) && Number(event.durationMs) >= 0);
  const [published] = of("compaction_finished", "main");
  assert.equal(of("compaction_finished", "main").length, 1);
  assert.equal(published?.durationMs, measured[0]?.durationMs);
  assert.deepEqual(published?.usage, loggedUsage);
  assert.equal(published?.requestedOutputTokens, 500);
  assert.equal(published?.trigger, "agent");
  assert.equal(published?.instructions, false);
  assert.deepEqual(of("compaction_refused", "main"), [{ reason: excerpt("summary_size_refused"), trigger: "agent",
    durationMs: measured[1]?.durationMs, requestedOutputTokens: 500, usage: loggedUsage }]);
});

test("un worker qui se termine laisse les noms de ses variables", { timeout: 20_000 }, async t => {
  const { of, traces, raw } = await runTeam(t, { manyNames: true });
  const names = ["Path", "SharedConflict", "SharedPermissionError", "SharedValueError", "[REDACTED]", "advise", "asyncio",
    "bash", "bind_shared", "decide", "discover", "env", "environment", "gate", "observe", "process", "receiver", "reminder", "repl", "shared", "sys", "task", "team",
    ...Array.from({ length: 205 }, (_, i) => `v${String(i).padStart(3, "0")}`), "visible", "wait_any", "wait_for", "web", "z"];
  assert.deepEqual(of("worker_variables", alpha), [{ names: names.slice(0, 200).sort(), count: names.length, truncated: true }]);
  assert.deepEqual(of("worker_variables", beta), [{ unavailable: true }]);
  for (const agent of [alpha, beta]) {
    const timeline = traces.filter(event => event.agentId === agent).map(event => event.type);
    const snapshot = timeline.indexOf("worker_variables"), shutdown = timeline.indexOf("runtime_event");
    assert.ok(snapshot >= 0 && snapshot < shutdown && shutdown < timeline.indexOf("agent_settled"));
  }
  for (const value of [variableValue, sharedValue, secret]) assert.equal(raw.includes(value), false);
});

test("une session d'équipe complète a cent pour cent de ses événements au journal", { timeout: 20_000 }, async t => {
  const { directory, log, events, traces } = await runTeam(t, { compaction: true });
  for (const [traceType, logType, count, keys] of [
    ["team_message_sent", "team_message_sent", 2, ["seq", "from", "to"]],
    ["team_message_delivered", "team_message_delivered", 2, ["seq", "to"]],
    ["team_notice", "team_notice", 3, ["kind", "pending", "callId"]],
    ["shared_commit", "shared_commit", 1, ["transaction", "sequence", "cellId", "bytes"]],
    ["compaction_finished", "compaction_finished", 1, ["durationMs", "trigger", "before", "after", "instructions"]],
    ["compaction_refused", "compaction_refused", 1, ["durationMs", "trigger"]],
    ["child_admitted", "worker_created", 2, ["name"]],
    ["worker_variables", "worker_variables", 2, ["count", "truncated"]],
    ["agent_settled", "agent_settled", 2, ["status"]],
  ] as const) {
    const observed = traces.filter(event => event.type === traceType);
    assert.equal(observed.length, count, traceType);
    const recorded = events.filter(event => event.type === logType);
    assert.deepEqual(recorded.map(event => [event.agentId, ...keys.map(key => event.data[key])]),
      observed.map(event => [event.agentId, ...keys.map(key => event[key])]), logType);
  }
  const inspection = await inspectSession(directory, log.identity.sessionId, { tail: 1000 });
  assert.equal(inspection.status, "finished");
  assert.equal(inspection.identity.schemaVersion, 1);
  assert.equal(inspection.incompleteTail, false);
  assert.equal(inspection.loggingError, false);
  assert.deepEqual(inspection.events, events);
  const known = events.filter(e => e.agentId === "main" && e.data.usage && ["assistant_message", "compaction_finished", "compaction_refused"].includes(e.type));
  assert.equal((inspection.workers.main?.usage as { responses: number }).responses, known.length);
  assert.equal(inspection.workers[alpha]?.status, "done");
  assert.equal(inspection.workers[beta]?.status, "done");
});
