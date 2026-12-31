import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { reconcile, RollbackFailed, snapshot } from "../src/move/reconcile.ts";

async function retour(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "octave-transaction-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "local"), staged = join(dir, "incoming");
  for (const folder of [root, staged]) mkdirSync(folder);
  for (const path of ["replace", "remove"]) writeFileSync(join(root, path), "local");
  await snapshot(root, dir, { root, inside: "", files: ["replace", "remove"], left: [], replaced: [], bytes: 0, notes: [] });
  writeFileSync(join(staged, "replace"), "remote");
  writeFileSync(join(staged, "add"), "new");
  const review = await reconcile(root, dir, staged);
  const state = () => [readFileSync(join(root, "replace"), "utf8"), existsSync(join(root, "remove")), existsSync(join(root, "add"))];
  return { root, review, state };
}

test("les journaux sont réservés avant les fichiers et libérés seulement après leur restauration", async t => {
  const { review, state } = await retour(t);
  const before = ["local", true, false], seen: unknown[] = [];
  await assert.rejects(review.apply(false, false, undefined, async () => {
    seen.push(state());
    return { publish() { seen.push(state()); throw new Error("disk full"); }, async close() { seen.push(state()); } };
  }), /disk full/);
  assert.deepEqual(seen, [before, ["remote", false, true], before]);
  assert.deepEqual(state(), before);
});

test("l’échec du journal ne supprime jamais une édition concurrente et conserve la sauvegarde", async t => {
  const { root, review, state } = await retour(t);
  await assert.rejects(review.apply(false, false, undefined, async () => ({
    publish() { writeFileSync(join(root, "replace"), "concurrent"); throw new Error("disk full"); }, async close() {},
  })), (error: unknown) => {
    assert.ok(error instanceof RollbackFailed);
    const folder = /Original files are in (.+)\.$/.exec(error.message)?.[1];
    assert.ok(folder);
    const paths = JSON.parse(readFileSync(join(folder, "paths.json"), "utf8")) as string[];
    assert.equal(readFileSync(join(folder, `${paths.indexOf("replace")}.old`), "utf8"), "local");
    return true;
  });
  assert.deepEqual(state(), ["concurrent", true, false]);
});
