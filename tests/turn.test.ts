import assert from "node:assert/strict";
import test from "node:test";
import { TeamMailbox } from "../src/team-mailbox.ts";
import { createModelAccess } from "../src/models.ts";
import { Worker } from "../src/worker.ts";
import { Turn } from "../src/turn.ts";

test("la clôture interrompt les admissions du tour sans toucher à la demande suivante", async () => {
  const first = new Turn(new TeamMailbox());
  first.begin("première");
  first.budget.used++;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const late = first.launch(new AbortController().signal, async signal => {
    await gate;
    return signal.aborted;
  });
  assert.ok(first.launching);
  first.settle();
  assert.ok(first.active);
  assert.equal(first.accepting, false);
  first.releaseTeam();
  first.close();
  const second = new Turn(new TeamMailbox());
  second.begin("seconde");
  release();
  assert.equal(await late, true);
  assert.equal(first.launching, false);
  assert.ok(second.accepting);
  assert.equal(second.budget.used, 0);
  assert.notEqual(first.completion, second.completion);
});

test("une correction rouvre les admissions sans réinitialiser les appels ni les checkpoints", () => {
  const turn = new Turn(new TeamMailbox());
  turn.begin("demande");
  const limits = { children: 1, concurrent: 2 };
  turn.workers.add(worker());
  assert.throws(() => turn.workers.check("next", "main", limits), /per request/);
  turn.budget.used++;
  assert.equal(turn.checkpointDue(2), false);
  turn.correct("précision");
  assert.equal(turn.request, "demande\n\nUser correction: précision");
  assert.equal(turn.workers.check("next", "main", limits), "next");
  assert.equal(turn.budget.used, 1);
  assert.equal(turn.checkpointDue(2), true);
});

function worker() {
  const model = createModelAccess({ OPENAI_API_KEY: "test-only" }).resolve("openai/gpt-4.1-mini");
  return new Worker({ id: "child:1", name: "analyst", parentId: "main", depth: 1, cwd: ".", model, effort: "low", advisor: "off" }, { keep: true });
}

test("une lecture tardive ou par un autre parent ne masque pas la nouvelle remise", async () => {
  const { workers } = new Turn(new TeamMailbox());
  const child = worker();
  workers.add(child);
  assert.throws(() => workers.target(child.id, "child:2"), /Unknown child/);
  assert.equal(workers.target(child.name, "main"), child);
  function peek() {
    const result = child.collect(true, true);
    assert.ok("handoffId" in result && typeof result.handoffId === "string");
    return result.handoffId;
  }
  const first = child.answer("un");
  const old = peek();
  assert.equal(peek(), old);
  child.followUp("suite");
  assert.equal(await first, "suite");
  assert.equal(child.snapshot().answer_text, null);
  const second = child.answer("deux");
  const current = peek();
  assert.notEqual(current, old);
  workers.acknowledge("main", { [child.id]: old });
  workers.acknowledge("child:2", { [child.id]: current });
  assert.ok(child.unread);
  workers.acknowledge("main", { [child.id]: current });
  assert.equal(child.unread, false);
  const limits = { children: 2, concurrent: 1 };
  assert.throws(() => workers.check("next", "main", limits), /concurrent/);
  assert.equal(child.cancel(), false);
  assert.equal(await second, undefined);
  assert.equal(child.snapshot().answer_text, "deux");
  assert.equal(workers.check("next", "main", limits), "next");
});
