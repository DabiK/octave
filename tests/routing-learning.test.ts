import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RoutingHistory, rankWorkers } from "../src/routing/learning.ts";

const candidates = [
  { selector: "a/cheap", level: "max", cost: 0.005, scores: { coding: 65, tools: 50 } },
  { selector: "a/other", level: "max", cost: 0.006, scores: { coding: 65, tools: 50 } },
];
test("le coût par succès peut inverser le classement même si le prix par jeton reste plus bas", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "routing-learning-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const history = new RoutingHistory(dir);
  const pick = () => rankWorkers(candidates, "coding", new RoutingHistory(dir).read("coding"), 0, 0)[0]!;
  assert.equal(pick().selector, "a/cheap");
  for (let i = 0; i < 5; i++) {
    history.write({
      id: history.id(),
      skill: "coding",
      selector: "a/cheap",
      level: "max",
      usd: 0.05,
      reference: 0.005,
      verdict: "rejected",
    });
    history.write({
      id: history.id(),
      skill: "coding",
      selector: "a/other",
      level: "max",
      usd: 0.04,
      reference: 0.006,
      verdict: "accepted",
    });
  }
  assert.equal(pick().selector, "a/other");
  assert.equal(pick().ratings, 5);
  assert.equal(history.read("review").length, 0);
});

test("les échecs et reprises dégradent la réussite, une remise sans note ne compte que pour le coût", () => {
  const now = Date.now();
  const row = { id: now + "-a", selector: "a/cheap", level: "max", reference: 0.005, skill: "coding", usd: 0.1 };
  const pick = (rows: import("../src/routing/learning.ts").Observation[]) =>
    rankWorkers(candidates.slice(0, 1), "coding", rows, 0.003, 0, Math.random, now)[0]!;
  const cold = pick([]);
  assert.equal(pick([row]).success, cold.success);
  assert.ok(pick([row]).attempt > cold.attempt);
  assert.equal(pick([{ ...row, level: "low", verdict: "accepted" }]).ratings, 0);
  assert.equal(pick([{ ...row, skill: "review", verdict: "accepted" }]).ratings, 0);
  for (const verdict of ["failed", "rejected", "rework"] as const) {
    const fresh = pick([{ ...row, verdict }]);
    const older = pick([{ ...row, verdict, id: now - 30 * 86400000 + "-a" }]);
    assert.ok(fresh.success < older.success && older.success < cold.success);
    assert.equal(fresh.perSuccess, fresh.attempt / fresh.success);
    assert.deepEqual(pick([{ ...row, verdict, id: now - 181 * 86400000 + "-a" }]), cold);
  }
});
test("l'exploration reste bornée aux modèles moins évalués et proches du meilleur coût par succès", () => {
  const rated = {
    id: Date.now() + "-a",
    selector: "a/cheap",
    level: "max",
    reference: 0.005,
    skill: "coding",
    usd: 0.03,
    verdict: "accepted" as const,
  };
  const run = (price: number, probability: number) =>
    rankWorkers([candidates[0]!, { ...candidates[1]!, cost: price }], "coding", [rated], 0, probability, () => 0)[0]!;
  assert.equal(run(0.0051, 1).selector, "a/other");
  assert.equal(run(0.0051, 1).exploring, true);
  assert.equal(run(0.0051, 0).selector, "a/cheap");
  assert.equal(run(0.02, 1).selector, "a/cheap");
});
test("une annulation ne pénalise pas le worker, une erreur technique compte une seule fois", async () => {
  const { WorkerAttempt } = await import("../src/routing/learning.ts");
  const history = new RoutingHistory();
  const attempt = () => new WorkerAttempt(history, "a/cheap", "coding", "max", 0.005);
  attempt().settle("cancelled");
  assert.equal(history.read("coding").length, 0);
  const worker = attempt();
  worker.add(0.02);
  worker.add(0.01);
  worker.settle("error");
  worker.settle("done");
  assert.equal(worker.token, undefined);
  assert.deepEqual(
    history.read("coding").map((r) => [r.usd, r.verdict]),
    [[0.03, "failed"]],
  );
});
