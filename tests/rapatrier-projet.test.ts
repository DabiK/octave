import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { git } from "../src/move/git.ts";
import { readProject } from "../src/move/project.ts";
import { reconcile, snapshot } from "../src/move/reconcile.ts";

function project(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "octave-return-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "local"), metadata = join(dir, "base"), staged = join(dir, "incoming");
  for (const folder of [root, metadata, staged]) mkdirSync(folder);
  const capture = (files: string[]) => snapshot(root, metadata, { root, files, left: [], inside: "", replaced: [], bytes: 0, notes: [] });
  const review = (left: string[] = []) => reconcile(root, metadata, staged, left);
  const write = (path: string, data: string) => writeFileSync(join(root, path), data);
  const receive = (path: string, data: string) => writeFileSync(join(staged, path), data);
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  return { dir, root, metadata, staged, capture, review, write, receive, read };
}

test("le retour compare les trois versions, sans toucher aux fichiers privés, omis ou seulement modifiés en local", async t => {
  const { root, metadata, staged, capture, review, write, receive, read } = project(t);
  const files = ["deleted", "both", "local", "remote", "ignored", "mode"];
  for (const file of files) write(file, "before");
  // Pas « private » : base.json garde le chemin du projet, et le dossier temporaire de macOS est sous /private.
  write(".env", "secret-value");
  await capture(files);
  assert.doesNotMatch(readFileSync(join(metadata, "base.json"), "utf8"), /secret-value|before/);
  write("local", "local edit"); write("both", "same edit");
  receive("local", "before"); receive("both", "same edit"); receive("remote", "remote edit");
  receive("mode", "before"); chmodSync(join(staged, "mode"), 0o755);
  receive(".env", "not for this machine");
  for (const dir of [".harness-state", ".git", "src"]) mkdirSync(join(staged, dir));
  receive(".harness-state/session", "never"); receive(".git/config", "never"); receive("src/new", "new");
  const plan = await review(["ignored"]);
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.changes, ["deleted", "mode", "remote", "src/new"]);
  assert.deepEqual(plan.details.map(item => item.kind), ["delete", "modify", "modify", "add"]);
  assert.equal(plan.worktree, undefined);
  assert.equal(read("remote"), "before");
  await assert.rejects(plan.apply(true), /worktree/i);
  assert.equal(await plan.apply(false), root);
  assert.equal(read("remote"), "remote edit"); assert.equal(read("src/new"), "new");
  assert.equal(read(".env"), "secret-value"); assert.equal(read("ignored"), "before");
  assert.equal(read("local"), "local edit"); assert.equal(read("both"), "same edit");
  assert.equal(statSync(join(root, "mode")).mode & 0o777, 0o755);
  for (const file of ["deleted", ".git", ".harness-state/session"]) assert.ok(!existsSync(join(root, file)));
});

test("un conflit d’ajout, modification ou suppression empêche toute application sans accord explicite", async t => {
  const { root, capture, review, write, receive, read } = project(t);
  for (const name of ["b", "c", "d"]) write(name, "before");
  await capture(["b", "c", "d"]);
  write("a", "local"); write("b", "local"); write("c", "local"); unlinkSync(join(root, "d"));
  for (const name of ["a", "b", "d", "e"]) receive(name, "remote");
  const plan = await review();
  assert.deepEqual(plan.conflicts, ["a", "b", "c", "d"]);
  await assert.rejects(plan.apply(false), /conflict/i);
  assert.equal(read("a"), "local"); assert.ok(!existsSync(join(root, "e")));
  await plan.apply(false, true);
  for (const name of ["a", "b", "d", "e"]) assert.equal(read(name), "remote");
  assert.ok(!existsSync(join(root, "c")));
});

test("l’annulation et toute modification après la revue arrêtent le retour, même après accord", async t => {
  const { root, capture, review, write, receive, read } = project(t);
  await capture([]);
  receive("a", "incoming"); receive("b", "incoming");
  const plan = await review();
  await assert.rejects(plan.apply(false, false, AbortSignal.abort()), { name: "AbortError" });
  write("b", "local");
  await assert.rejects(plan.apply(false, true), /review/i);
  assert.equal(read("b"), "local");
  const next = await review();
  receive("b", "changed");
  await assert.rejects(next.apply(false, true), /review/i);
  assert.equal(read("b"), "local"); assert.ok(!existsSync(join(root, "a")));
});

test("un lien ne permet ni de traverser un parent ni de sortir du projet en écrivant", async t => {
  const { root, dir, staged, capture, review, receive } = project(t);
  await capture([]);
  mkdirSync(join(root, "sub")); mkdirSync(join(staged, "sub")); receive("sub/a", "incoming");
  const plan = await review();
  renameSync(join(root, "sub"), join(root, "old")); symlinkSync(dir, join(root, "sub"));
  await assert.rejects(plan.apply(false, true));
  await assert.rejects((await review()).apply(false, true));
  assert.ok(!existsSync(join(dir, "a")));
  unlinkSync(join(root, "sub")); symlinkSync("../base", join(staged, "z"));
  await assert.rejects((await review()).apply(false, true));
  assert.ok(!existsSync(join(root, "sub/a")));
});

test("même une version convergente doit rester identique jusqu’à la confirmation", async t => {
  const { capture, review, write, receive, read } = project(t);
  await capture([]);
  receive("same", "edit"); write("same", "edit");
  const plan = await review();
  assert.deepEqual(plan.changes, []);
  write("same", "new local edit");
  await assert.rejects(plan.apply(false), /review/i);
  assert.equal(read("same"), "new local edit");
});

test("si un lien indirect sort du projet, les originaux déjà remplacés sont rétablis", async t => {
  const { root, dir, staged, capture, review, write, receive, read } = project(t);
  write("a", "local"); await capture(["a"]);
  receive("a", "remote");
  symlinkSync(join(dir, "base"), join(root, "jump"));
  symlinkSync("jump/../outside", join(staged, "z"));
  await assert.rejects((await review()).apply(false), /link/i);
  assert.equal(read("a"), "local");
});

test("le worktree Git séparé restitue les fichiers suivis, modifiés, supprimés et nouveaux sans changer l’index d’origine", async t => {
  const { root, metadata, review, write, receive, read } = project(t);
  const run = (...args: string[]) => git(root, args);
  await run("init", "-q", "--template=", "-b", "main");
  write("a", "commit"); write("b", "commit"); write("c", "unchanged");
  write(".env", "fixture");
  await run("add", "-f", "a", "b", "c", ".env");
  await run("-c", "user.name=Octave", "-c", "user.email=octave@localhost", "-c", "commit.gpgSign=false", "commit", "-qm", "first");
  write("a", "index"); await run("add", "a"); write("a", "before"); write("new", "untracked");
  await snapshot(root, metadata, await readProject(root, metadata));
  write("a", "local"); receive("a", "remote"); receive("new", "untracked"); receive("c", "unchanged");
  const plan = await review();
  assert.deepEqual(plan.changes, ["a", "b"]); assert.deepEqual(plan.conflicts, ["a"]);
  assert.ok(plan.worktree);
  assert.deepEqual(plan.excluded, [".env"]);
  const copy = await plan.apply(true);
  assert.equal(copy, plan.worktree);
  assert.ok(!existsSync(join(copy, ".env")));
  assert.equal(read(".env"), "fixture");
  assert.equal(await git(copy, ["rev-parse", "HEAD"]), await run("rev-parse", "HEAD"));
  assert.equal(await git(copy, ["show", ":a"]), "commit");
  assert.equal(readFileSync(join(copy, "a"), "utf8"), "remote");
  assert.equal(readFileSync(join(copy, "new"), "utf8"), "untracked");
  assert.ok(!existsSync(join(copy, "b")));
  assert.equal(read("a"), "local"); assert.equal(read("b"), "commit"); assert.equal(await run("show", ":a"), "index");
  await plan.apply(false, true);
  assert.equal(read("a"), "remote"); assert.equal(await run("show", ":a"), "index");
  // Si le commit de départ n’est plus disponible, la revue dans le dossier d’origine reste utilisable.
  renameSync(join(root, ".git"), join(metadata, "git-offline"));
  assert.equal((await review()).worktree, undefined);
});
