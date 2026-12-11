import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { cityData } from "../src/city-data.ts";
import type { SessionEvent } from "../src/session-log.ts";

// Journal réel du lot D5 (gpt-6.2-sol) ; protocole dans docs/research/2026-12-11-session-equipe-reelle.md.
const journal = gunzipSync(readFileSync(new URL("./fixtures/e9a22442.events.jsonl.gz", import.meta.url))).toString("utf8");
const events: SessionEvent[] = journal.trimEnd().split("\n").map(line => JSON.parse(line));
const ofType = (type: string) => events.filter(event => event.type === type);
const data = (event: SessionEvent | undefined): Record<string, any> => { assert.ok(event); return event.data as Record<string, any>; };

test("la vraie session d'équipe est journalisée en entier", () => {
  const workers: Record<string, any>[] = ofType("worker_created").map(event => ({ id: event.agentId, ...data(event) }));
  assert.deepStrictEqual(workers.map(worker => [worker.name, worker.kind, worker.base ?? null]),
    [["reader", "spawn", null], ["sender", "spawn", null], ["verif", "fork", "apres-equipe"]]);
  for (const worker of workers) assert.deepStrictEqual(worker.access, { suivi: "write" });
  assert.deepStrictEqual(ofType("checkpoint_created").map(event => data(event).name), ["apres-equipe"]);

  const commits = ofType("shared_commit");
  assert.equal(commits.length, 6);
  for (const commit of commits) {
    assert.match(data(commit).cellId, /^cell-\d+$/);
    assert.deepStrictEqual(Object.keys(data(commit).bytes), ["suivi"]);
    assert.ok(Number.isSafeInteger(data(commit).bytes.suivi));
    assert.equal("values" in data(commit), false);
  }

  const [sent] = ofType("team_message_sent");
  const [delivered] = ofType("team_message_delivered");
  assert.ok(sent && delivered);
  const name = (id: unknown) => workers.find(worker => worker.id === id)?.name;
  assert.deepStrictEqual([name(data(sent).from), name(data(sent).to)], ["sender", "reader"]);
  assert.equal(data(delivered).seq, data(sent).seq);
  assert.equal(data(delivered).to, data(sent).to);
  assert.ok(sent.seq < delivered.seq);

  const replies = ofType("assistant_message");
  assert.equal(replies.length, 25);
  for (const reply of replies) assert.equal(typeof data(reply).usage?.cost?.total, "number");

  const variables = ofType("worker_variables");
  assert.deepStrictEqual(variables.map(event => event.agentId).sort(), workers.map(worker => worker.id).sort());
  for (const event of variables) {
    assert.ok(data(event).names.length > 0);
    assert.equal(data(event).count, data(event).names.length);
  }
});

test("la session d'équipe s'ouvre dans la ville", () => {
  const city = cityData(events) as Record<string, any>;
  assert.deepStrictEqual(city.agents.map((agent: any) => [agent.name, agent.kind ?? null, agent.base ?? null]),
    [["principal", null, null], ["reader", "spawn", null], ["sender", "spawn", null], ["verif", "fork", "apres-equipe"]]);
  for (const agent of city.agents) {
    assert.ok(agent.usage.cost.total > 0);
    assert.ok(agent.calls > 0);
  }
  assert.deepStrictEqual(city.checkpoints.map((checkpoint: any) => checkpoint.name), ["apres-equipe"]);
  assert.equal(city.shared.length, 6);
});
