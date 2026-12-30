import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { git } from "../src/move/git.ts";
import { readMoved } from "../src/move/mark.ts";
import { readProject } from "../src/move/project.ts";
import { receive } from "../src/move/receive.ts";
import { saved, sessions } from "./fixtures/serveur.ts";

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-protection-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "projet");
  mkdirSync(project);
  return { root, project };
}

test("le bundle signale les noms sensibles et refuse les comptes même effacés depuis plusieurs commits", async t => {
  const { root, project } = fixture(t);
  const read = () => readProject(project, mkdtempSync(join(root, "git-")));
  const commit = async (path: string) => {
    await git(project, ["add", "--all"]);
    await git(project, ["-c", "user.email=test@example.org", "-c", "user.name=Test", "commit", "-qm", path]);
  };
  await git(project, ["init", "-q"]);
  for (const path of ["old.pem", ".aws/credentials"]) {
    if (path.includes("/")) mkdirSync(join(project, ".aws"));
    writeFileSync(join(project, path), "test");
    await commit("ajout");
    rmSync(join(project, path));
    await commit("suppression");
    if (path === "old.pem") assert.deepEqual((await read()).git?.sensitive, [path]);
    else await assert.rejects(read(), /Git includes a private/);
  }
});

test("une marque abîmée ou publique ne déverrouille pas la session pour une reprise", async t => {
  const { project } = fixture(t);
  const id = await saved(project), directory = join(sessions(project), id), mark = join(directory, "moved.json");
  assert.equal(readMoved(directory, true), undefined);
  for (const text of ["{", "{}", JSON.stringify({ schemaVersion: 1, host: "vps", folder: "/tmp", at: "test", transfer: false })]) {
    writeFileSync(mark, text, { mode: 0o600 });
    assert.throws(() => readMoved(directory, true), /move status/);
  }
  chmodSync(mark, 0o644);
  assert.throws(() => readMoved(directory, true), /move status/);
});

test("une réception morte avec des journaux externes déjà publiés ne libère pas la source", async t => {
  const { root, project } = fixture(t), id = await saved(project), target = sessions(project);
  const old = process.env.HARNESS_SESSION_LOG_DIR;
  process.env.HARNESS_SESSION_LOG_DIR = target;
  t.after(() => { if (old === undefined) delete process.env.HARNESS_SESSION_LOG_DIR; else process.env.HARNESS_SESSION_LOG_DIR = old; });
  const stage = join(root, ".octave-move-test"), folder = join(root, "destination");
  mkdirSync(join(stage, "project"), { recursive: true });
  const request = { session: id, folder, inside: "" };
  writeFileSync(join(stage, "finishing.2147483647"), JSON.stringify(request));
  writeFileSync(join(stage, "publishing.json"), JSON.stringify({ target, ids: [id] }), { mode: 0o600 });
  writeFileSync(join(target, id, "pending-move"), "test", { mode: 0o600 });
  const abort = () => receive(["abort", stage], Readable.from([Buffer.from(JSON.stringify(request))]));
  await assert.rejects(abort(), /publication/);
  assert.ok(existsSync(join(stage, "publishing.json")));
  assert.equal(readFileSync(join(target, id, "pending-move"), "utf8"), "test");
  assert.throws(() => readMoved(join(target, id), true), /move status/);
});
