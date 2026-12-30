// Faux SSH de la fixture, vraie reprise et système de fichiers. Les pannes ne touchent que le client.
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { moveSession, Uncertain } from "../bin/move.ts";
import type { MoveSteps } from "../bin/move.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import { readMoved } from "../src/move/mark.ts";
import { moveFrom } from "../src/move/mobility.ts";
import { limit, reply, saved, server, sessions, start } from "./fixtures/serveur.ts";

const options = { ...limit, timeout: 120_000 };
function steps(cwd: string, home: string): MoveSteps {
  return { managed: true, cwd, environment: {}, service: join(home, "service"),
    say() {}, close: async () => true, review: async () => true };
}
function fault(t: TestContext, before: (from: string, to: string) => void) {
  const original = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    before(String(from), String(to)); original(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test("collision, verrou puis panne en pleine publication : les fichiers et toute la lignée reviennent ensemble", options, async t => {
  const { project, home, steps: calls } = server(t);
  mkdirSync(project);
  const file = join(project, "note"), removed = join(project, "deleted");
  writeFileSync(file, "local"); writeFileSync(removed, "kept");
  const id = await saved(project), there = await moveSession({ session: id, host: "serveur", with: [] }, steps(project, home));
  assert.ok(there);
  const remote = await start(there.folder, model => reply(model, "remote"), { id, here: true });
  try { await remote.session.runTurn("Suite"); } finally { await remote.close(); }
  writeFileSync(join(there.folder, "note"), "remote"); rmSync(join(there.folder, "deleted"));
  const pull = () => moveFrom("serveur", "", remote.id, steps(there.folder, home));
  const local = join(sessions(project), id), next = join(sessions(project), remote.id);
  function intact() {
    assert.equal(readFileSync(file, "utf8"), "local");
    assert.equal(readFileSync(removed, "utf8"), "kept");
    assert.equal(readMoved(local)?.host, "serveur");
    assert.equal(readMoved(remote.directory), undefined);
  }
  mkdirSync(next, { mode: 0o700 });
  await assert.rejects(pull(), /already exists/); intact();
  rmSync(next, { recursive: true });
  const lock = await ExecutionStore.open(local);
  try { await assert.rejects(pull(), /already in use/); lock.guard(); intact(); }
  finally { await lock.close(); }
  let failed = false, interruptRollback = false;
  fault(t, (from, to) => {
    if (to === next) { failed = true; throw new Error("disk full"); }
    if (interruptRollback && from === local && to.includes(".octave-return-") && !to.includes("/backup/")) throw new Error("disk full");
  });
  await assert.rejects(pull(), /disk full/);
  assert.ok(failed); intact();
  assert.ok(!existsSync(next));
  assert.ok(!existsSync(join(local, "requests/owner.json")));
  interruptRollback = true;
  const previous = calls().length;
  await assert.rejects(pull(), Uncertain);
  assert.ok(!calls().slice(previous).includes("revoke"));
  assert.equal(readMoved(remote.directory)?.host, "");
  assert.equal(readFileSync(file, "utf8"), "local");
  assert.equal(readFileSync(removed, "utf8"), "kept");
});

test("si le nouveau projet ne peut être renommé, aucun journal externe ne reste publié avant la reprise", options, async t => {
  const { home, remote } = server(t), folder = join(remote, "projet"), destination = join(home, "chosen"), logs = join(home, "logs");
  mkdirSync(folder);
  const id = await saved(folder), target = join(logs, id), local = steps(folder, home);
  local.environment = { HARNESS_SESSION_LOG_DIR: logs };
  local.review = async (_plan, _include, choice) => { choice!.to = destination; return true; };
  let fail = true;
  fault(t, (_from, to) => {
    if (fail && to === destination) { fail = false; throw new Error("rename failed"); }
  });
  const pull = () => moveFrom("serveur", "", id, local);
  await assert.rejects(pull(), /rename failed/);
  assert.ok(!existsSync(target)); assert.ok(!existsSync(destination));
  assert.equal(readMoved(join(sessions(folder), id)), undefined);
  assert.equal((await pull())?.folder, destination);
  assert.ok(existsSync(join(target, "session.json")));
  assert.ok(!existsSync(join(target, "requests/owner.json")));
});
