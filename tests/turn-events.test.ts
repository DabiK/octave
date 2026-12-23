import assert from "node:assert/strict";
import test from "node:test";
import { createModelAccess } from "../src/models.ts";
import { TeamMailbox } from "../src/team-mailbox.ts";
import { Turn } from "../src/turn.ts";
import { holdTurn } from "../src/turn-end.ts";
import { Worker } from "../src/worker.ts";

function setup() {
  const turn = new Turn(new TeamMailbox());
  turn.begin("question");
  const model = createModelAccess({ OPENAI_API_KEY: "test-only" }).resolve("openai/gpt-4.1-mini");
  const worker = new Worker({ id: "child:1", name: "review", parentId: "main", depth: 1, cwd: ".", model, effort: "low", advisor: "off" });
  worker.done = new Promise<void>(() => {});
  turn.workers.add(worker);
  const controller = new AbortController();
  const host = {
    runtime: { usable: true, processNotices: [] as string[] },
    agent: { abort: () => controller.abort(), hasQueuedMessages: () => false },
  };
  return { turn, host, worker, controller, signal: controller.signal };
}

test("un message réveille le principal sans interrompre la cellule d'un autre agent", async () => {
  const { turn, host, worker, signal } = setup();
  let corrected = false;
  const cell = turn.events.wait(signal, undefined, { selected: [worker], corrected: () => corrected });
  const held = holdTurn(turn, host, signal);
  assert.equal(turn.events.size, 2);
  turn.events.wake();
  await Promise.resolve();
  assert.equal(turn.events.size, 2);
  host.agent.hasQueuedMessages = () => true;
  turn.events.wake();
  assert.equal(await held, true);
  assert.equal(turn.events.size, 1);
  corrected = true;
  turn.events.wake();
  await assert.rejects(cell, /Workers still running: review/);
  assert.equal(worker.status, "running");
  assert.equal(turn.events.size, 0);
});

test("une annulation libère les deux attentes avec leurs résultats respectifs", async () => {
  const { turn, host, worker, signal, controller } = setup();
  const cell = turn.events.wait(signal, 10000, { selected: [worker], corrected: () => false });
  const held = holdTurn(turn, host, signal);
  controller.abort();
  await assert.rejects(cell, /Interrupted while waiting/);
  assert.equal(await held, false);
  assert.equal(turn.events.size, 0);
});

test("un noyau perdu pendant le checkpoint arrête le principal avant tout rappel", async () => {
  const { turn, host, worker, signal } = setup();
  const held = holdTurn(turn, host, signal, async () => {
    worker.finish();
    host.runtime.usable = false;
  });
  assert.equal(await held, false);
  assert.ok(signal.aborted);
  assert.deepEqual(host.runtime.processNotices, []);
  assert.equal(turn.events.size, 0);
});
