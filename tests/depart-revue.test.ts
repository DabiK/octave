import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { moveSession } from "../bin/move.ts";
import { limit, sessions, simple } from "./fixtures/serveur.ts";

test("un fichier suivi propre enregistré pendant la revue invalide le départ avant le moindre envoi", limit, async t => {
  const box = await simple(t), file = join(box.project, "a.txt");
  await assert.rejects(moveSession({ host: "serveur", with: [], session: box.id }, {
    cwd: box.project, managed: true, environment: {}, service: join(box.home, ".harness/service"),
    say() {}, close: async () => true,
    review: async () => { writeFileSync(file, "local\n"); return true; },
  }), /source changed.*Review/);
  assert.equal(box.closed(), true);
  assert.deepEqual(box.steps(), ["hello"]);
  assert.deepEqual(box.received(), []);
  assert.equal(readFileSync(file, "utf8"), "local\n");
  assert.ok(!existsSync(join(sessions(box.project), box.id, "moved.json")));
});

test("un nouveau fichier pendant l’envoi invalide la réservation, annule la réception et garde la session locale", limit, async t => {
  const box = await simple(t);
  await assert.rejects(moveSession({ host: "serveur", with: [], session: box.id }, {
    cwd: box.project, managed: true, environment: {}, service: join(box.home, ".harness/service"),
    say(line) { if (line.startsWith("Sending the session")) writeFileSync(join(box.project, "new"), "local"); },
    close: async () => true, review: async () => true,
  }), /source changed.*Review/);
  assert.deepEqual(box.steps(), ["hello", "open", "code", "session", "abort"]);
  assert.deepEqual(box.received(), []);
  assert.ok(!existsSync(join(sessions(box.project), box.id, "moved.json")));
});

test("les noms sensibles du commit et de l’index restent tous signalés à part même hors du résumé des changements", limit, async t => {
  const box = await simple(t), paths = Array.from({ length: 14 }, (_, i) => `test-${i}.pem`);
  for (const name of paths) writeFileSync(join(box.project, name), "test");
  box.git(box.project, "add", ...paths);
  box.git(box.project, "commit", "-qm", "Test");
  await moveSession({ host: "serveur", with: [], session: box.id }, {
    cwd: box.project, environment: {}, service: join(box.home, ".harness/service"), say() {}, close: async () => true,
    review: async plan => {
      const notice = plan.notices.find(line => line.includes("sensitive files"));
      for (const path of paths) assert.ok(notice?.includes(path));
      return false;
    },
  });
  assert.deepEqual(box.steps(), ["hello"]);
});
