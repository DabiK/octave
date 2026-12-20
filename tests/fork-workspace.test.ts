import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { ForkWorkspace } from "../src/fork-workspace.ts";

const signal = new AbortController().signal;

function project(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-projet-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  execFileSync("git", ["init", "-q", root]);
  return root;
}

test("la fusion détecte une création concurrente, une suppression et un changement de mode puis accepte une nouvelle tentative", async t => {
  const root = project(t);
  const file = join(root, "f");
  const other = join(root, "g");
  writeFileSync(file, "départ");
  const copy = await ForkWorkspace.create(root);
  t.after(() => copy.dispose());
  writeFileSync(join(copy.cwd, "f"), "modifié");
  writeFileSync(join(copy.cwd, "g"), "ajout");
  writeFileSync(other, "parent");
  await assert.rejects(copy.changes(true, signal), /Merge conflict/);
  assert.equal(readFileSync(other, "utf8"), "parent");
  assert.equal(readFileSync(file, "utf8"), "départ");
  unlinkSync(other);
  unlinkSync(file);
  await assert.rejects(copy.changes(true, signal), /Merge conflict/);
  assert.ok(!existsSync(file));
  writeFileSync(file, "départ", { mode: 0o755 });
  await assert.rejects(copy.changes(true, signal), /Merge conflict/);
  chmodSync(file, 0o644);
  await copy.changes(true, signal);
  assert.equal(readFileSync(file, "utf8"), "modifié");
  assert.equal(readFileSync(other, "utf8"), "ajout");
});

test("le diff inclut un commit local à la branche et préserve les fins de ligne, les droits et les liens internes", async t => {
  const root = project(t);
  writeFileSync(join(root, ".gitattributes"), "*.txt text eol=lf\n");
  writeFileSync(join(root, "f.txt"), "un\r\n");
  symlinkSync("f.txt", join(root, "interne"));
  const copy = await ForkWorkspace.create(root);
  t.after(() => copy.dispose());
  assert.equal(readFileSync(join(copy.cwd, "interne"), "utf8"), "un\r\n");
  assert.equal(await copy.changes(false, signal), "");
  writeFileSync(join(copy.cwd, "interne"), "deux\r\n");
  chmodSync(join(copy.cwd, "f.txt"), 0o755);
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qam", "essai"], { cwd: copy.cwd });
  assert.match(String(await copy.changes(false, signal)), /\+deux/);
  await copy.changes(true, signal);
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "deux\r\n");
  assert.ok(statSync(join(root, "f.txt")).mode & 0o100);
});

test("un lien extérieur est refusé au départ et à la fusion, sans affecter la cible", async t => {
  const root = project(t);
  const outside = join(project(t), "témoin");
  writeFileSync(outside, "parent");
  const copy = await ForkWorkspace.create(root);
  t.after(() => copy.dispose());
  symlinkSync(outside, join(root, "lien"));
  await assert.rejects(ForkWorkspace.create(root), /symbolic link/);
  unlinkSync(join(root, "lien"));
  symlinkSync(outside, join(copy.cwd, "lien"));
  await assert.rejects(copy.changes(true, signal), /symbolic link/);
  assert.equal(readFileSync(outside, "utf8"), "parent");
  assert.ok(!existsSync(join(root, "lien")));
});

test("les chemins du patch restent ceux du projet malgré la configuration Git de la branche", async t => {
  const root = project(t);
  const file = join(root, "f");
  const nested = join(root, "src", "f");
  mkdirSync(join(root, "src"));
  writeFileSync(file, "avant");
  writeFileSync(nested, "avant");
  const copy = await ForkWorkspace.create(root);
  t.after(() => copy.dispose());
  execFileSync("git", ["config", "diff.noprefix", "true"], { cwd: copy.cwd });
  writeFileSync(join(copy.cwd, "src", "f"), "après");
  await copy.changes(true, signal);
  assert.equal(readFileSync(file, "utf8"), "avant");
  assert.equal(readFileSync(nested, "utf8"), "après");
});

test("les remontées ambiguës après un lien symbolique sont refusées même pour une cible absente", async t => {
  const root = project(t);
  const copy = await ForkWorkspace.create(root);
  t.after(() => copy.dispose());
  mkdirSync(join(copy.cwd, "a"));
  symlinkSync("..", join(copy.cwd, "a", "retour"));
  symlinkSync("a/retour/../absent", join(copy.cwd, "sortie"));
  await assert.rejects(copy.changes(true, signal), /symbolic link/);
  assert.ok(!existsSync(join(root, "a")));
});
