import test from "node:test";
import assert from "node:assert/strict";
import { endsOnCut, makePlan, MODELS, replay, TASKS, TOOLS, verdict } from "../tools/bench-rapide/plan.ts";

test("le plan court compte 48 essais, par blocs des trois outils, et ressort identique à chaque reprise", () => {
  const plan = makePlan();
  assert.equal(plan.flat().length, 48);
  assert.equal(new Set(plan.flat().map(trial => `${trial.task}/${trial.model}/${trial.tool}`)).size, 48);
  for (const block of plan) {
    assert.equal(new Set(block.map(trial => `${trial.task}/${trial.model}`)).size, 1);
    assert.deepEqual(block.map(trial => trial.tool).sort(), [...TOOLS].sort());
  }
  assert.deepEqual(makePlan(), plan);
  assert.deepEqual([...new Set(plan.map(block => block[0]!.model))], [...MODELS]);
  // L'ordre est tiré au sort : aucun outil ne passe toujours en premier.
  assert.equal(new Set(plan.map(block => block[0]!.tool)).size, TOOLS.length);
  assert.equal(TASKS.length, 8);
});

test("une première tentative compte, même ratée ; un refus de quota ou un départ manqué se rejoue", () => {
  const calls = { statuses: [200], cap: false, cut: false };
  assert.equal(verdict(calls, true), "valid");
  assert.equal(verdict(calls, false), "ungraded");
  assert.equal(verdict({ ...calls, statuses: [200, 429] }, true), "quota");
  assert.equal(verdict({ ...calls, cap: true }, true), "quota");
  assert.equal(verdict({ ...calls, statuses: [] }, true), "no-call");
  assert.equal(verdict({ ...calls, statuses: [502] }, true), "no-call");
  assert.equal(verdict({ ...calls, cut: true }, true), "cut");
});

test("un essai fini sur une coupure se rejoue ; s'il a repris seul ou fermé l'appel lui-même, il compte", () => {
  const ok = { status: 200, end: "completed" }, cut = { status: 0, end: "relay_failure" };
  for (const last of [cut, { status: 503 }, { status: 200 }, { status: 200, end: "failed:server_error" }, { status: 200, end: "error:" }]) assert.equal(endsOnCut([ok, last]), true, JSON.stringify(last));
  for (const calls of [[], [ok], [cut, ok], [ok, { status: 0, end: "client_closed" }], [ok, { status: 400 }], [ok, { status: 200, end: "failed:context_length_exceeded" }], [ok, { status: 200, end: "incomplete" }]]) assert.equal(endsOnCut(calls), false, JSON.stringify(calls));
  assert.deepEqual((["valid", "ungraded", "no-call", "quota", "cut"] as const).map(result => replay(result, 1, 1)), ["no", "no", "now", "later", "later"]);
  assert.equal(replay("no-call", 2, 2), "no");
  assert.deepEqual([replay("cut", 3, 0), replay("cut", 4, 0), replay("quota", 4, 0)], ["later", "no", "no"]);
});
