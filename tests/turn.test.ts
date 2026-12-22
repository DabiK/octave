import assert from "node:assert/strict";
import test from "node:test";
import { TeamMailbox } from "../src/team-mailbox.ts";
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
  turn.admissions++;
  turn.budget.used++;
  assert.equal(turn.checkpointDue(2), false);
  turn.correct("précision");
  assert.equal(turn.request, "demande\n\nUser correction: précision");
  assert.equal(turn.admissions, 0);
  assert.equal(turn.budget.used, 1);
  assert.equal(turn.checkpointDue(2), true);
});
