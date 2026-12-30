import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, link, mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { projectRequest } from "../gui/server/project.ts";
import { readWorkflows } from "../gui/server/workflows.ts";
import { parseWorkflows } from "../gui/src/protocol/workflows.ts";
import { ForkWorkspace } from "../src/fork-workspace.ts";
import { gitExecutable, projectPython } from "../src/infra/platform.ts";

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "octave été "));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "projet local");
  await mkdir(root);
  return { base, root };
}

test("Édition native : sauvegarde atomique, alias, jonctions, liens physiques et flux NTFS", async t => {
  const { root, base } = await fixture(t);
  const request = (op: string, path: string, extra = {}) => projectRequest(root, { op, path, ...extra });
  const path = "src/été 🌿.md";
  const file = join(root, path);
  await mkdir(join(root, "src"));
  await mkdir(join(root, ".harness-state"));
  await writeFile(join(root, ".harness-state/hidden"), "private");
  await writeFile(join(base, "external"), "external");
  await link(join(base, "external"), join(root, "hardlink"));
  await symlink(base, join(root, "exit"), "junction");
  await writeFile(file, "Été\r\n");
  if (process.platform === "win32") {
    execFileSync("icacls.exe", [file, "/inheritance:d"]);
    const streams = join(root, "src", "streams.txt");
    await writeFile(streams, "text");
    await writeFile(streams + ":stream", "private");
    const current = await request("read", "src/streams.txt") as { version: string };
    await assert.rejects(request("save", "src/streams.txt", { version: current.version, text: "updated" }));
    assert.equal(await readFile(streams + ":stream", "utf8"), "private");
  }
  assert.deepEqual(await request("list", ""), { entries: [
    { name: "src", directory: true }, { name: "hardlink", directory: false },
  ] });
  const { text, version } = await request("read", path) as { text: string; version: string };
  assert.equal(text, "Été\r\n");
  for (const forbidden of ["exit/external", "hardlink", "../external", "..\\external", "NUL", "src/streams.txt:stream",
    ".harness-state/hidden", ".harness-state./hidden", "HARNES~1/hidden", ".harness-state\\hidden"]) {
    await assert.rejects(request("read", forbidden));
  }
  await assert.rejects(request("list", "exit"));
  const original = await open(file, "r");
  try {
    await request("save", path, { version, text: "à jour 🎯\r\n" });
    assert.equal(await original.readFile("utf8"), text);
  } finally { await original.close(); }
  await assert.rejects(request("save", path, { version, text: "stale" }), /File changed/);
  assert.equal(await readFile(file, "utf8"), "à jour 🎯\r\n");
  assert.equal(await readFile(join(base, "external"), "utf8"), "external");
  if (process.platform === "win32") {
    const acl = join(base, "saved.acl");
    execFileSync("icacls.exe", [file, "/save", acl]);
    assert.match(await readFile(acl, "utf16le"), /D:P/); // pas de retour à l'héritage du parent
    const current = await request("read", path) as { version: string };
    await chmod(file, 0o444);
    try { await assert.rejects(request("save", path, { version: current.version, text: "forbidden" })); }
    finally { await chmod(file, 0o644); }
  }
});

test("Workflows natifs : lecture en cours, fin du verrou après arrêt brutal et isolation par session", async t => {
  const { root } = await fixture(t);
  const session = randomUUID();
  const runs = async (id: string) => parseWorkflows(await readWorkflows(root, [id])).runs;
  const child = spawn(projectPython(resolve(".")), ["-ISB", "-X", "utf8", "-c", `
import sys, time
sys.path.insert(0, ${JSON.stringify(resolve("python"))})
from harness_observe import observe
@observe(kind="workflow", name="Étape 🌿")
def action():
    print("ready", flush=True)
    time.sleep(20)
action()
`], { cwd: root, env: { SYSTEMROOT: process.env.SYSTEMROOT, OCTAVE_SESSION_ID: session } });
  const close = once(child, "close");
  try {
    await Promise.race([once(child.stdout, "data"), close]);
    const [current] = await runs(session);
    assert.equal(current?.name, "Étape 🌿");
    assert.equal(current?.status, "running");
    assert.deepEqual(await runs(randomUUID()), []);
  } finally { child.kill("SIGKILL"); await close; }
  assert.equal((await runs(session))[0]?.status, "interrupted");
});

test("Git natif : changements et branche locale depuis un sous-dossier avec espaces, accents et CRLF", async t => {
  const { root } = await fixture(t);
  const sub = join(root, "sous dossier é");
  await mkdir(sub);
  const git = (...args: string[]) => execFileSync(gitExecutable(), args, {
    cwd: root, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull },
  });
  git("init", "-q", "--template=");
  await writeFile(join(sub, "été.txt"), "avant\r\n");
  assert.deepEqual(await projectRequest(sub, { op: "changes" }), {
    git: true, changes: [{ path: "été.txt", status: "?", staged: false }],
  });
  const copy = await ForkWorkspace.create(sub);
  try {
    const file = join(copy.cwd, "été.txt");
    assert.equal(await readFile(file, "utf8"), "avant\r\n");
    await writeFile(file, "après\r\n");
    await copy.changes(true, new AbortController().signal);
    assert.equal(await readFile(join(sub, "été.txt"), "utf8"), "après\r\n");
  } finally { await copy.dispose(); }
});
