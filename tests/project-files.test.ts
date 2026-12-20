import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startGuiServer } from "../gui/server/static.ts";

test("le panneau ne consulte et ne modifie que les fichiers du dossier de la page authentifiée", async t => {
  const base = await mkdtemp(join(tmpdir(), "octave-files-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, ".git"));
  await mkdir(join(root, ".harness-state"));
  await writeFile(join(root, "src/été.md"), "# Été\r\n");
  await writeFile(join(base, "outside"), "private");
  await symlink(base, join(root, "escape"));
  await symlink(join(base, "outside"), join(root, "link"));
  const server = await startGuiServer({ root: base, engine: () => ({ url: "ws://127.0.0.1:4999/", token: "a".repeat(64) }), supervisor: {
    projectFolder: engine => engine === "second" ? root : base,
    async home() { return {}; }, async journal() { return {}; }, async start() { return "second"; },
  } });
  t.after(() => server.close());
  const origin = server.origins[0]!;
  const post = (path: string, data: object) => fetch(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const key = server.mintLink("second").split("#cle=")[1];
  const { launcher } = await (await post("/api/session", { key })).json() as { launcher: string };
  const files = (op: string, path: string, extra = {}) => post("/api/project", { launcher, folder: base, engine: "principal", op, path, ...extra });
  assert.equal((await post("/api/project", { op: "list", path: "" })).status, 403);
  assert.deepEqual(await (await files("list", "")).json(), { entries: [{ name: "src", directory: true }] });
  const path = "src/été.md";
  await chmod(join(root, path), 0o750);
  const original = await open(join(root, path), "r");
  t.after(() => original.close());
  const first = await (await files("read", path)).json() as { text: string; version: string };
  assert.equal(first.text, "# Été\r\n");
  const text = "é".repeat(70001) + "🌿\r\n";
  assert.equal((await files("save", path, { version: first.version, text })).status, 200);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  assert.equal(await original.readFile("utf8"), first.text, "le remplacement est atomique");
  assert.equal((await stat(join(root, path))).mode & 0o777, 0o750);
  assert.equal((await files("save", path, { version: first.version, text: "stale" })).status, 422);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  for (const path of ["../outside", join(base, "outside"), "escape/outside", "link", ".git/config", "src/../src/été.md"]) {
    assert.equal((await files("read", path)).status, 422);
    assert.equal((await files("save", path, { version: first.version, text: "wrong" })).status, 422);
  }
  assert.equal((await files("list", "escape")).status, 422);
  assert.equal(await readFile(join(base, "outside"), "utf8"), "private");
  await writeFile(join(root, "binary"), Buffer.from([0, 1, 2]));
  assert.equal((await files("read", "binary")).status, 422);
  await writeFile(join(root, "huge"), Buffer.alloc(1024 * 1024 + 1));
  assert.equal((await files("read", "huge")).status, 422);
  await writeFile(join(root, "icon.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  assert.deepEqual(await (await files("read", "icon.png")).json(), { image: "data:image/png;base64,iVBORw0KGgo=" });
});
