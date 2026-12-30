import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readiness } from "../bin/prepare.ts";
import { APP_FILES, packagedApp } from "../desktop/state.mjs";
import { createGondolinSetup } from "../src/infra/gondolin-setup.ts";
import { childSandbox } from "../src/child-sandbox.ts";

test("Windows vérifie le Python local sans sonder le SDK, QEMU ni le Python invité", async () => {
  const calls: string[] = [];
  const host = createGondolinSetup({ platform: "win32", arch: "x64",
    exists: file => file.endsWith(join(".venv", "Lib", "site-packages", "dill")),
    executable: name => { calls.push(name); return name; }, image: async () => { calls.push("image"); return undefined; } });
  const checks = await host.status();
  const report = await readiness(process.cwd(), { gondolin: false, desktop: true, chromium: true }, {
    platform: "win32", arch: "x64", userOwned: false, sandbox: async () => checks, page: () => "current",
    desktop: () => ({ dependencies: true, packaged: "current" }), chromium: () => true,
  });
  assert.ok(report.some(row => row.state === "missing" && row.action?.includes("non-administrator")));
  assert.deepEqual(calls, ["uv.exe"]);
  assert.deepEqual(checks.map(c => [c.id, c.ok]), [["platform", false], ["project", true], ["uv", true]]);
  assert.equal(await childSandbox("local"), undefined);
  if (process.platform === "win32") await assert.rejects(childSandbox("gondolin"), /Windows/);
});

test("le lanceur Windows reconnaît Octave.exe et détecte une copie périmée", t => {
  const desktop = mkdtempSync(join(tmpdir(), "Octave Windows "));
  t.after(() => rmSync(desktop, { recursive: true, force: true }));
  const out = join(desktop, "out/Octave-win32-x64");
  function put(file: string, value: string) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, value); }
  const status = () => packagedApp(desktop, "win32", "x64");
  assert.equal(status().state, "absent");
  const binary = join(out, "Octave.exe");
  put(binary, ""); put(join(out, "version"), "1.0.0");
  put(join(desktop, "package.json"), JSON.stringify({ devDependencies: { electron: "1.0.0" } }));
  for (const file of APP_FILES) { put(join(desktop, file), "a"); put(join(out, "resources/app", file), "a"); }
  assert.deepEqual(status(), { state: "current", binary });
  put(join(desktop, "main.mjs"), "b");
  assert.equal(status().state, "stale");
});
