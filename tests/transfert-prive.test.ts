import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { copyPrivate, Intake, PART, streamFiles } from "../src/move/parcels.ts";

function box(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-intake-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const intake = new Intake(root, async () => assert.fail("Unexpected Git bundle"));
  t.after(() => intake.close());
  for (const part of ["project", "sessions", "source"]) mkdirSync(join(root, part));
  return { root, intake };
}

test("le staging reconstitue les fichiers binaires sans traverser leurs noms", async t => {
  const { root, intake } = box(t), source = join(root, "source"), data = Buffer.alloc(256 * 1024, 251);
  mkdirSync(join(source, "vide"));
  writeFileSync(join(source, "é\n.txt"), data);
  const pipe = new PassThrough();
  const received = (async () => {
    for await (const line of createInterface({ input: pipe })) await intake.accept(JSON.parse(line.slice(PART.length)));
    intake.finish();
  })();
  await streamFiles(pipe, source, ["vide/", "é\n.txt"], "project");
  pipe.end();
  await received;
  assert.deepEqual(readFileSync(join(root, "project/é\n.txt")), data);
  assert.ok(existsSync(join(root, "project/vide")));
});

test("une source ne peut imposer ni chemin de sortie, ni moteur, ni marque, ni cible Git", async t => {
  const { root, intake } = box(t);
  const file = { section: "project", kind: "file", mode: 0o600 } as const;
  symlinkSync(join(root, "source"), join(root, "project/lien"));
  for (const path of ["../source/x", "lien/x", "/etc/hosts", ".git/config", ".harness-state/sessions/x"]) {
    await assert.rejects(intake.accept({ ...file, path }), /Unsafe/);
    assert.equal(existsSync(join(root, "source/x")), false);
  }
  for (const path of ["id/engine.json", "id/moved.json", "id/requests/owner.json"])
    await assert.rejects(intake.accept({ ...file, section: "sessions", path }), /machine-local/);
  await intake.accept({ ...file, path: "x" });
  assert.throws(() => intake.finish(), /Incomplete/);
  await intake.accept({ end: true });
  await assert.rejects(intake.accept({ ...file, path: "x" }), /EEXIST/);
});

test("la copie locale garde les journaux et chaque génération de reprise privés", t => {
  const { root } = box(t), source = join(root, "source"), target = join(root, "sessions/id");
  mkdirSync(join(source, "resume/1"), { mode: 0o755, recursive: true });
  writeFileSync(join(source, "resume/1/state.bin"), "test", { mode: 0o644 });
  copyPrivate(source, target);
  for (const part of ["", "resume", "resume/1"]) assert.equal(statSync(join(target, part)).mode & 0o777, 0o700);
  assert.equal(statSync(join(target, "resume/1/state.bin")).mode & 0o777, 0o600);
  symlinkSync(source, join(source, "link"));
  assert.throws(() => copyPrivate(source, join(root, "sessions/other")), /Unexpected link/);
});
