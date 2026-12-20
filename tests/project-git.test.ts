import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { projectChanges, projectDiff } from "../gui/server/project-git.ts";

test("Git limite les changements et le diff au dossier ouvert sans modifier l’index", async t => {
  const repo = await mkdtemp(join(tmpdir(), "octave-project-git-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const root = join(repo, "sub");
  await mkdir(root);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Octave", "-c", "user.email=test@localhost", ...args], {
    cwd: repo, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  assert.deepEqual(await projectChanges(root), { git: false, changes: [] });
  git("init", "-q", "--template=");
  const file = join(root, "a*.txt");
  await writeFile(file, "original\n");
  await writeFile(join(root, "abc.txt"), "deleted\n");
  await writeFile(join(repo, "outside"), "outside\n");
  git("add", ".");
  git("commit", "-qm", "test");
  git("config", "diff.external", "octave-invalid-external-diff");
  assert.deepEqual(await projectChanges(root), { git: true, changes: [] });
  await writeFile(file, "staged\n");
  git("add", ".");
  await writeFile(file, "working\n");
  await rm(join(root, "abc.txt"));
  await rm(join(repo, "outside"));
  await mkdir(join(root, ".harness-state"));
  await writeFile(join(root, ".harness-state", "internal"), "ignored");
  await writeFile(join(root, "new file é"), "new");
  const index = join(repo, ".git", "index");
  const before = await readFile(index);
  const { changes } = await projectChanges(root);
  assert.deepEqual(changes.map(c => [c.path, c.status, c.staged]).sort(), [
    ["a*.txt", "M", true], ["a*.txt", "M", false], ["abc.txt", "D", false], ["new file é", "?", false],
  ].sort());
  assert.match((await projectDiff(root, "a*.txt", true)).patch, /-original\n\+staged/);
  const { patch } = await projectDiff(root, "a*.txt", false);
  assert.match(patch, /-staged\n\+working/);
  assert.doesNotMatch(patch, /abc\.txt|sub\//);
  assert.match((await projectDiff(root, "abc.txt", false)).patch, /-deleted/);
  for (const path of ["../outside", "/outside", "", ".", ".git/config", ".harness-state/internal"]) {
    await assert.rejects(projectDiff(root, path, false));
  }
  assert.deepEqual(await readFile(index), before);
});

test("la consultation Git ne lance pas les filtres de contenu du dépôt", async t => {
  const root = await mkdtemp(join(tmpdir(), "octave-project-filter-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  git("init", "-q", "--template=");
  await writeFile(join(root, "test.txt"), "old");
  git("add", "test.txt");
  await writeFile(join(root, ".gitattributes"), "*.txt filter=example");
  git("config", "filter.example.clean", "tee called");
  await writeFile(join(root, "test.txt"), "new");
  await projectChanges(root);
  await projectDiff(root, "test.txt", false);
  await assert.rejects(readFile(join(root, "called")), { code: "ENOENT" });
});
