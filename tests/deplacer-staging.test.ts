import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { receive, restoreCode } from "../src/move/receive.ts";
import { checkTree } from "../src/move/staging.ts";

const id = "00000000-0000-0000-0000-000000000001";
function fixture(t: TestContext, inside = "") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-reception-")));
  const old = process.env.HARNESS_SESSION_LOG_DIR;
  delete process.env.HARNESS_SESSION_LOG_DIR;
  t.after(() => {
    if (old !== undefined) process.env.HARNESS_SESSION_LOG_DIR = old;
    else delete process.env.HARNESS_SESSION_LOG_DIR;
    rmSync(root, { recursive: true, force: true });
  });
  const stage = join(root, ".octave-move-test"), project = join(stage, "project"), other = join(root, "other"), source = join(root, "source");
  const request = { folder: join(root, "destination"), session: id, inside, version: "1", python: false, replaced: [] };
  for (const directory of [project, other, source]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(stage, "move.json"), JSON.stringify(request));
  const archive = () => execFileSync("tar", ["-cf", "-", "-C", source, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const run = (step: string, data: Buffer = Buffer.alloc(0)) => receive([step, stage], Readable.from([data]));
  const logs = () => {
    mkdirSync(join(source, id));
    writeFileSync(join(source, id, "events.jsonl"), "new");
    return run("session", archive());
  };
  return { root, stage, project, other, source, request, archive, run, logs };
}

test("la réception refuse les chemins réservés de l’index avant d’extraire le moindre fichier Git", async t => {
  const { root, source, project, other, request } = fixture(t);
  const git = (cwd: string, args: string[], input?: string) => execFileSync("git", args, { cwd, input, encoding: "utf8" }).trim();
  for (const folder of [source, project]) git(folder, ["init", "-q", "--template="]);
  const link = git(source, ["hash-object", "-w", "--stdin"], other);
  const tree = git(source, ["mktree"], `120000 blob ${link}\t.harness-state\n100644 blob ${link}\tfile\n`);
  const index = git(source, ["-c", "user.name=Octave", "-c", "user.email=test@localhost", "commit-tree", tree, "-m", "test"]);
  git(source, ["update-ref", "refs/octave/index", index]);
  const bundle = join(root, "bundle");
  git(source, ["bundle", "create", bundle, "refs/octave/index"]);
  const state = { index, format: "sha1", known: [], added: [], skipped: [], assumed: [], clonable: false };
  await assert.rejects(restoreCode(project, { ...request, git: state }, bundle), /Unsafe|reserved/);
  assert.deepEqual(readdirSync(project), [".git"]);
});

test("l’inventaire Git vérifie aussi les noms complexes et les parents de la session", () => {
  const entry = (path: string) => `120000 blob ${"a".repeat(40)}\t${path}\0`;
  for (const reserved of [".git", ".harness-state", ".HaRness-StAtE", ".GIT"]) {
    assert.throws(() => checkTree(entry(`sub\twith\nnewline/${reserved}/file`), ""), /reserved/);
  }
  assert.throws(() => checkTree(entry("sub"), "sub/work"), /Unsafe link/);
  assert.doesNotThrow(() => checkTree(entry("sub/link") + entry(".gitignore"), "sub/work"));
});

test("les journaux ne passent pas par le checkout et un lien ajouté après réception bloque l’installation", async t => {
  const { stage, project, other, logs, run } = fixture(t);
  await logs();
  assert.deepEqual(readdirSync(project), []);
  assert.equal(readFileSync(join(stage, "sessions", id, "events.jsonl"), "utf8"), "new");
  symlinkSync(other, join(project, ".harness-state"));
  await assert.rejects(run("finish"), /Unsafe/);
  assert.deepEqual(readdirSync(other), []);
});

test("un lien parent du dossier de travail ne crée aucun sous-dossier et n’écrase aucun journal", async t => {
  const { project, other, logs, run, request } = fixture(t, "parent/sub");
  const old = join(other, "sub/.harness-state/sessions", id);
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "events.jsonl"), "old");
  symlinkSync(other, join(project, "parent"));
  await assert.rejects(logs(), /Unsafe/);
  await run("abort", Buffer.from(JSON.stringify(request)));
  assert.equal(readFileSync(join(old, "events.jsonl"), "utf8"), "old");
});

test("les journaux externes refusent un lien même au-dessus d’un dossier encore absent", async t => {
  const { root, other, logs } = fixture(t);
  symlinkSync(other, join(root, "alias"));
  process.env.HARNESS_SESSION_LOG_DIR = join(root, "alias/missing/logs");
  await assert.rejects(logs(), /Unsafe/);
  assert.deepEqual(readdirSync(other), []);
});

test("aucun lien de l’archive de session n’est installé", async t => {
  const { source, project, other, run, archive } = fixture(t);
  mkdirSync(join(source, id));
  symlinkSync(other, join(source, id, "resume"));
  await assert.rejects(run("session", archive()), /Unsafe/);
  assert.deepEqual(readdirSync(project), []);
});

test("les fichiers entrants ne traversent ni un lien du checkout ni un dossier réservé imbriqué", async t => {
  const { project, source, other, run, archive } = fixture(t);
  symlinkSync(other, join(project, "parent"));
  mkdirSync(join(source, "parent"));
  writeFileSync(join(source, "parent/file"), "incoming");
  await assert.rejects(run("files", archive()), /Unsafe/);
  assert.equal(readlinkSync(join(project, "parent")), other);
  assert.deepEqual(readdirSync(other), []);
  const next = fixture(t);
  mkdirSync(join(next.source, "sub/.HaRneSs-StAte"), { recursive: true });
  writeFileSync(join(next.source, "ordinary"), "incoming");
  await assert.rejects(next.run("files", next.archive()), /Unsafe|reserved/);
  assert.deepEqual(readdirSync(next.project), []);
});

test("l’extraction conserve les fichiers suivis voisins et les liens terminaux sans les traverser", async t => {
  const { project, source, run, archive } = fixture(t);
  for (const folder of [project, source]) mkdirSync(join(folder, "sub"));
  writeFileSync(join(project, "sub/tracked"), "original");
  writeFileSync(join(source, "sub/new"), "new");
  symlinkSync("new", join(source, "sub/link"));
  await run("files", archive());
  assert.equal(readlinkSync(join(project, "sub/link")), "new");
  assert.equal(readFileSync(join(project, "sub/tracked"), "utf8"), "original");
  assert.equal(readFileSync(join(project, "sub/new"), "utf8"), "new");
});
