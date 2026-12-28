import test from "node:test";
import assert from "node:assert/strict";
import { makePlan, MODELS, TASKS, TOOLS, verdict } from "../tools/bench-rapide/plan.ts";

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
  const calls = { calls: 1, refused: [], statuses: [200], unmetered: 0, cap: false };
  assert.equal(verdict(calls, true), "valid");
  assert.equal(verdict(calls, false), "ungraded");
  assert.equal(verdict({ ...calls, statuses: [200, 429] }, true), "quota");
  assert.equal(verdict({ ...calls, cap: true }, true), "quota");
  assert.equal(verdict({ ...calls, statuses: [] }, true), "no-call");
  assert.equal(verdict({ ...calls, statuses: [502] }, true), "no-call");
});
