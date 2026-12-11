import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { cityData, readSessionEvents } from "../src/city-data.ts";
import type { CityData } from "../src/city-types.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";
import { annexesFrom, cacheAt, contextAt, contextRatio, costAt, exampleFlags, floors, gardenAt, isLive, messagesAt, roadAgents, sessionAgents, spaceAt, spacesFrom, stateAt, windowOf } from "../web/src/city-model.ts";

const bytesOf = (id: string) => readFileSync(new URL(`../web/src/sessions/${id}.json`, import.meta.url), "utf8");
const journalOf = (id: string) => gunzipSync(readFileSync(new URL(`./fixtures/${id}.events.jsonl.gz`, import.meta.url))).toString("utf8");
const parse = (journal: string): SessionEvent[] => journal.trimEnd().split("\n").map(line => JSON.parse(line));
const legacy: CityData = JSON.parse(bytesOf("d98a684f"));
const team: CityData = JSON.parse(bytesOf("e9a22442"));
const events = parse(journalOf(team.session));
const agents = sessionAgents(team);
const [main, reader, sender, verif] = agents as [typeof agents[number], typeof agents[number], typeof agents[number], typeof agents[number]];
const ofType = (type: string) => events.filter(event => event.type === type);
const origin = Date.parse(ofType("turn_started")[0]!.at);
const time = (event: SessionEvent) => Date.parse(event.at) - origin;

test("l'adaptateur garde l'usage de chaque appel, les messages, les dépôts et les variables des workers", () => {
  const projection = cityData(events);
  const responses = ofType("assistant_message");
  assert.equal(projection.calls.length, 25);
  for (const call of projection.calls) {
    const reply = responses.find(event => event.agentId === call.a && event.data.callId === call.id);
    assert.ok(reply);
    assert.equal(call.e, time(reply));
    const { input, output, cacheRead, cacheWrite, cost } = reply.data.usage as NonNullable<typeof call.u>;
    assert.deepEqual(call.u, { input, output, cacheRead, cacheWrite, cost });
    assert.equal(call.u?.cost?.totalFromProvider, false);
  }
  assert.ok(projection.agents.every(a => a.usage?.cost?.totalFromProvider === false));

  const sent = ofType("team_message_sent")[0]!, delivered = ofType("team_message_delivered")[0]!;
  assert.deepEqual(projection.messages, [{ seq: sent.data.seq, t: time(sent), from: sender.id, to: reader.id,
    text: (sent.data.message as { text: string }).text, delivered: time(delivered) }]);
  assert.equal(cityData(events.filter(event => event !== delivered)).messages?.[0]?.delivered, null);
  const messages = projection.messages!;
  assert.deepEqual(messagesAt(messages, time(sent) - 1), []);
  assert.deepEqual(messagesAt(messages, time(sent), sender.id), messages);
  assert.deepEqual(messagesAt(messages, time(sent), reader.id), messages);
  assert.deepEqual(messagesAt(messages, time(sent), main.id), []);

  const commits = ofType("shared_commit");
  assert.equal(commits.length, 6);
  assert.deepEqual(projection.shared, commits.map(event => ({ t: time(event), agent: event.agentId,
    spaces: event.data.spaces, versions: event.data.versions, cell: event.data.cellId, bytes: event.data.bytes })));
  for (const worker of projection.agents.filter(a => a.parent)) {
    const launch = ofType("worker_created").find(event => event.agentId === worker.id)!;
    const variables = ofType("worker_variables").find(event => event.agentId === worker.id)!;
    const brief = launch.data.teamBrief as { text: string } | undefined;
    assert.equal(Object.hasOwn(worker, "teamBrief"), brief !== undefined);
    assert.equal(worker.teamBrief, brief?.text);
    assert.deepEqual(worker.variables, variables.data.names);
    assert.equal(Object.hasOwn(worker, "variablesUnavailable"), false);
  }
  const unavailable = events.map(event => event.type === "worker_variables" && event.agentId === verif.id
    ? { ...event, data: { unavailable: true } } : event);
  const branch = cityData(unavailable).agents.find(a => a.id === verif.id)!;
  assert.equal(branch.variablesUnavailable, true);
  assert.equal(Object.hasOwn(branch, "variables"), false);
  assert.equal(Object.hasOwn(projection, "window"), false);
  assert.equal(team.window, 272000);
  assert.equal(team.windowSource, "catalogue");
});

test("la fenêtre du modèle est journalisée avec sa configuration", { timeout: 20000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-fenetre-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const modelName = "openai/gpt-6.2-sol";
  const log = new SessionLog({ root, mode: "one-shot", model: modelName });
  const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
  const stream: StreamFn = model => {
    const reply = createAssistantMessageEventStream();
    queueMicrotask(() => {
      reply.push({ type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "Terminé." }],
        api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
      reply.end();
    });
    return reply;
  };
  try {
    const session = await AgentSession.start({ ...access, stream }, modelName, undefined, { onAgent: log.onAgent, onTrace: log.onTrace });
    try {
      session.configure({ effort: "low" });
      assert.equal(await session.run("demande"), "Terminé.");
    } finally { await session.close(); }
  } finally { log.finish("finished"); }
  const journal = await readSessionEvents(log.directory);
  const configured = journal.find(e => e.type === "agent_configured" && e.agentId === "main");
  assert.equal(configured?.data.contextWindow, 272000);
  const data = cityData(journal);
  assert.equal(data.window, 272000);
  assert.equal(data.windowSource, "journal");
});

test("les données embarquées dans la ville correspondent aux journaux de référence", t => {
  const root = mkdtempSync(join(tmpdir(), "octave-archives-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, "ville.json");
  for (const expected of [legacy, team]) {
    const journal = journalOf(expected.session);
    const { window, windowSource, ...fromJournal } = expected;
    assert.deepEqual(cityData(parse(journal)), fromJournal);
    writeFileSync(join(root, "events.jsonl"), journal);
    execFileSync(process.execPath, ["scripts/city-data.ts", root, output]);
    const raw = readFileSync(output, "utf8"), data: CityData = JSON.parse(raw);
    assert.equal(raw, bytesOf(expected.session));
    assert.equal(data.window, window);
    assert.equal(data.windowSource, windowSource);
  }
});

test("les étages et le niveau de cache viennent du dernier appel de l'agent", () => {
  assert.deepEqual(contextAt(main, 1), { tokens: 3962, estimated: false });
  assert.equal(cacheAt(main, 1, true)?.share, 0);
  assert.deepEqual(contextAt(main, 132471), { tokens: 9443, estimated: false });
  assert.equal(floors(9443), 9443 / 3000);
  assert.equal(floors(20000), 6);
  assert.deepEqual(cacheAt(main, 132471, false), { total: 9443, cached: 9216, share: 9216 / 9443, calls: 5, sample: false });
  const next = { ...main, calls: [...main.calls, { a: main.id, s: team.end, e: team.end + 1, id: "suivant", stop: null,
    u: { input: 1000, output: 900, cacheRead: 2000, cacheWrite: 3000 } }] };
  assert.deepEqual(contextAt(next, team.end), { tokens: 6000, estimated: false });
  assert.equal(cacheAt(next, team.end, false)?.share, 1 / 3);
  assert.equal(contextAt(main, team.end).tokens, 11078);
  assert.equal(contextRatio(11078, team), 11078 / 272000);
  const old = sessionAgents(legacy)[0]!;
  assert.deepEqual(contextAt(old, 0), { tokens: old.objLen! / 4, estimated: true });
  assert.equal(cacheAt(old, 600000, true)?.sample, true);
  assert.equal(cacheAt(old, 600000, false), undefined);
  assert.equal(windowOf(legacy), 1000000);
});

test("le coût d'un agent est une estimation tant que le fournisseur ne le facture pas", () => {
  assert.equal(costAt(main, 12760), undefined);
  assert.deepEqual(costAt(main, 12761), { total: 0.010684, totalFromProvider: false });
  assert.deepEqual(costAt(main, team.end), { total: 0.0816612, totalFromProvider: false });
  const call = main.calls[0]!, u = call.u!;
  const invoiced = { ...main, calls: [{ ...call, u: { ...u, cost: { total: 0, totalFromProvider: true } } }] };
  assert.deepEqual(costAt(invoiced, call.e), { total: 0, totalFromProvider: true });
  assert.equal(costAt({ ...invoiced, calls: [...invoiced.calls, main.calls[1]!] }, team.end)?.totalFromProvider, false);
  assert.equal(costAt(sessionAgents(legacy)[0]!, legacy.end), undefined);
});

test("un fork du journal devient une annexe reliée au repère d'où il part", () => {
  assert.deepEqual(roadAgents(agents).map(a => a.name), ["reader", "sender"]);
  const annexes = annexesFrom(team, agents);
  assert.deepEqual(annexes, [{ id: verif.id, name: "verif", parent: main.id, start: verif.start, end: verif.end,
    at: "apres-equipe", baseTime: 278258, inherited: 9443, sample: false }]);
  assert.equal(floors(annexes[0]!.inherited), floors(contextAt(main, 278258).tokens));
  assert.equal(annexesFrom({ ...team, checkpoints: [] }, agents)[0]?.baseTime, verif.start);
  assert.equal(stateAt(verif, 305000, agents).k, "think");
  assert.deepEqual(stateAt(main, 190000, agents).awaited?.map(a => a.name), ["reader"]);
  assert.equal(stateAt(reader, 190000, agents).k, "think");
  assert.equal(stateAt(sender, 190000, agents).k, "done");
  assert.ok([reader, sender, verif].every(a => stateAt(a, team.end, agents).k === "done"));
});

test("la halle se construit à partir des droits et des dépôts du journal", () => {
  const spaces = spacesFrom(team);
  assert.deepEqual(spaces.map(sp => sp.name), ["suivi"]);
  const suivi = spaces[0]!;
  assert.deepEqual({ ...suivi.rights }, { [reader.id]: "write", [sender.id]: "write", [verif.id]: "write" });
  const rightsAt = (t: number) => agents.filter(a => suivi.rights[a.id] && isLive(a.start, a.end, t)).map(a => a.name);
  assert.deepEqual(rightsAt(reader.start - 1), []);
  assert.deepEqual(rightsAt(sender.start), ["reader", "sender"]);
  assert.deepEqual(rightsAt(sender.end!), ["reader"]);
  assert.deepEqual(rightsAt(verif.start), ["verif"]);
  assert.deepEqual(rightsAt(verif.end!), []);
  assert.equal(spaceAt(suivi, 0).bytes, 0);
  assert.equal(spaceAt(suivi, 126483).bytes, 91);
  assert.equal(spaceAt(suivi, team.end).bytes, 468);
  assert.equal(spaceAt(suivi, team.end).version, 6);
  assert.equal(spaceAt(suivi, team.end).last?.cell, "cell-7");
  assert.deepEqual(spacesFrom({ ...team, shared: [] }).map(sp => sp.name), ["suivi"]);
  assert.deepEqual(spacesFrom({ ...team, agents: [], shared: [{ t: 1, agent: "main", spaces: ["seul"], versions: { seul: 1 } }] }).map(sp => sp.name), ["seul"]);
});

test("le jardin d'un worker garde les noms que ses cellules ont définis et qui existaient à sa fin", () => {
  const garden = gardenAt(reader, team.end);
  assert.equal(garden.names.length, 25);
  assert.equal(garden.other, 20);
  assert.ok(garden.names.every(({ n }) => reader.variables?.includes(n) && reader.cells.some(c => c.status === "ok" && c.vars.some(([name]) => name === n))));
  const last = reader.cells.at(-1)!;
  const withRemovedName = { ...reader, cells: [...reader.cells, { ...last, vars: [["transitoire", "v"] satisfies typeof last.vars[number]] }] };
  const liveGarden = gardenAt(withRemovedName, reader.end! - 1);
  assert.equal(liveGarden.names.length, garden.names.length + 1);
  assert.equal(liveGarden.other, 0);
  assert.deepEqual(gardenAt(withRemovedName, team.end), garden);
  const { variables: _variables, ...withoutSnapshot } = withRemovedName;
  assert.deepEqual(gardenAt(withoutSnapshot, team.end), liveGarden);
  assert.deepEqual(gardenAt({ ...reader, variables: [] }, team.end), { names: [], other: 0 });
});

test("un élément reste violet tant que le journal de la session ne le fournit pas", () => {
  const flags = (data: CityData) => Object.entries(exampleFlags(data)).filter(([, enabled]) => enabled).map(([name]) => name);
  assert.deepEqual(flags(team), ["diff"]);
  assert.deepEqual(flags(legacy), ["messages", "notes", "forks", "checkpoints", "spaces", "cache", "diff"]);
  const empty = { ...legacy, messages: [], shared: [], checkpoints: [] };
  assert.deepEqual(flags(empty), ["cache", "diff"]);
  assert.deepEqual(messagesAt(empty.messages, team.end), []);
  assert.deepEqual(spacesFrom(empty), []);
  assert.deepEqual(annexesFrom(empty), []);
});
