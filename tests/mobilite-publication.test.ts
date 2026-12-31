import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { readMoved } from "../src/move/mark.ts";
import { receive } from "../src/move/receive.ts";
import { SessionLog } from "../src/session-log.ts";
import { writeResume } from "../src/session-resume.ts";

function workspace(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-publication-")));
  const previous = process.env.HARNESS_SESSION_LOG_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.HARNESS_SESSION_LOG_DIR;
    else process.env.HARNESS_SESSION_LOG_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const target = join(root, "journaux"), stage = join(root, ".octave-move-test"), folder = join(root, "destination");
  process.env.HARNESS_SESSION_LOG_DIR = target;
  mkdirSync(join(stage, "project"), { recursive: true, mode: 0o700 });
  return { target, stage, folder };
}

function interrupted(t: TestContext) {
  const { target, stage, folder } = workspace(t);
  const tip = randomUUID(), parent = randomUUID(), first = randomUUID(), ids = [tip, parent, first];
  const request = { session: tip, folder, inside: "src" }, cwd = join(folder, request.inside);
  const pending = (id: string) => join(target, id, "pending-move");
  const write = (file: string, value: object) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const finishing = join(stage, "finishing.2147483647"), manifest = join(stage, "publishing.json");
  mkdirSync(join(stage, "project", request.inside), { recursive: true, mode: 0o700 });
  write(finishing, request);
  write(manifest, { target, ids });
  for (const [index, sessionId] of ids.entries()) {
    const directory = join(target, sessionId);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    write(join(directory, "session.json"), { schemaVersion: 1, sessionId, cwd, resumedFrom: ids[index + 1] });
    write(join(directory, "attachment.json"), { schemaVersion: 1, folder: cwd, tip });
    writeFileSync(pending(sessionId), basename(stage), { mode: 0o600 });
  }
  renameSync(join(stage, "project"), folder);
  const abort = () => receive(["abort", stage], Readable.from([Buffer.from(JSON.stringify(request))]));
  return { abort, stage, target, manifest, pending, ids, tip, parent, first, write };
}

test("après le renommage du projet, la reprise de la publication externe termine toute la lignée une seule fois", async t => {
  const { abort, stage, target, pending, ids, tip, manifest, write } = interrupted(t);
  const previous = process.env.HARNESS_AUTH_DIR, settings = join(target, "test-settings");
  process.env.HARNESS_AUTH_DIR = settings;
  t.after(() => { if (previous === undefined) delete process.env.HARNESS_AUTH_DIR; else process.env.HARNESS_AUTH_DIR = previous; });
  write(manifest, { target, ids, managed: true });
  rmSync(pending(tip)); // Coupure au milieu de la levée des réservations.
  assert.deepEqual(await abort(), { state: "moved" });
  for (const id of ids) assert.equal(existsSync(pending(id)), false);
  assert.equal(readMoved(join(target, tip), true), undefined);
  assert.equal(existsSync(stage), false);
  assert.equal(JSON.parse(readFileSync(join(settings, "dossiers.json"), "utf8"))[0].path, join(stage, "..", "destination", "src"));
  assert.deepEqual(await abort(), { state: "moved" });
});

test("une réservation étrangère chez un ancêtre conserve les preuves et toutes les réservations", async t => {
  const { abort, stage, pending, manifest, first, tip } = interrupted(t);
  writeFileSync(pending(first), "autre-transfert");
  await assert.rejects(abort(), /publication/);
  assert.ok(existsSync(manifest));
  assert.equal(readFileSync(pending(tip), "utf8"), basename(stage));
  assert.equal(readFileSync(pending(first), "utf8"), "autre-transfert");
});

test("un manifeste tronqué après renommage ne permet pas de déclarer la lignée publiée", async t => {
  const { abort, pending, manifest, target, write, tip, parent } = interrupted(t);
  write(manifest, { target, ids: [tip, parent] });
  await assert.rejects(abort(), /publication/);
  assert.ok(existsSync(manifest));
  assert.ok(existsSync(pending(tip)));
});

test("sans manifeste, même une seule réservation restante interdit de conclure au succès", async t => {
  const { abort, stage, pending, manifest, tip, parent, first } = interrupted(t);
  for (const file of [manifest, pending(tip), pending(first)]) rmSync(file);
  await assert.rejects(abort(), /publication/);
  assert.equal(readFileSync(pending(parent), "utf8"), basename(stage));
  assert.ok(existsSync(stage));
});

test("un échec de retrait n’est pas un simple reste de staging : finish et abort refusent le succès", async t => {
  const { stage, folder, target } = workspace(t), model = "openai/test";
  const log = new SessionLog({ cwd: folder, root: join(stage, "sessions"), model, mode: "chat", environment: {} });
  const id = log.identity.sessionId, pending = join(target, id, "pending-move");
  log.finish("finished");
  await writeResume(log.directory, { schemaVersion: 1, sessionId: id, providerSessionId: id, model, effort: "high", subagents: "enabled", maxDepth: 2,
    turns: 1, messages: [{ role: "user", timestamp: Date.now(), content: "test" }] },
    { history: { sequence: 0, outputs: [] }, snapshot: async () => { throw new Error("No Python in this fixture"); } });
  const request = { session: id, folder, inside: "", version: "1", python: false, replaced: [] };
  writeFileSync(join(stage, "move.json"), JSON.stringify(request), { mode: 0o600 });
  const abort = () => receive(["abort", stage], Readable.from([Buffer.from(JSON.stringify(request))]));
  const remove = fs.rmSync;
  t.mock.method(fs, "rmSync", (...args: Parameters<typeof remove>) => {
    if (args[0] === pending) throw new Error("Cannot remove pending-move");
    return remove(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(receive(["finish", stage], Readable.from([])));
    assert.ok(existsSync(folder));
    await assert.rejects(abort());
    assert.ok(existsSync(join(stage, "publishing.json")));
    assert.ok(existsSync(pending));
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.deepEqual(await abort(), { state: "moved" });
  assert.equal(existsSync(pending), false);
});

test("après renommage avec les journaux du projet, retrouver l’import géré sans première ouverture", async t => {
  const { stage, folder } = workspace(t);
  delete process.env.HARNESS_SESSION_LOG_DIR;
  const settings = join(stage, "..", "test-settings"), previous = process.env.HARNESS_AUTH_DIR;
  process.env.HARNESS_AUTH_DIR = settings;
  t.after(() => { if (previous === undefined) delete process.env.HARNESS_AUTH_DIR; else process.env.HARNESS_AUTH_DIR = previous; });
  const request = { session: randomUUID(), folder, inside: "", managed: true };
  writeFileSync(join(stage, "finishing.2147483647"), JSON.stringify(request), { mode: 0o600 });
  const root = join(stage, "project", ".harness-state", "sessions", request.session);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(join(root, "session.json"), JSON.stringify({ schemaVersion: 1, sessionId: request.session, cwd: folder }), { mode: 0o600 });
  writeFileSync(join(root, "attachment.json"), JSON.stringify({ schemaVersion: 1, folder, tip: request.session }), { mode: 0o600 });
  renameSync(join(stage, "project"), folder);
  const { managed: _local, ...abort } = request;
  assert.deepEqual(await receive(["abort", stage], Readable.from([Buffer.from(JSON.stringify(abort))])), { state: "moved" });
  assert.equal(JSON.parse(readFileSync(join(settings, "dossiers.json"), "utf8"))[0].path, folder);
});
