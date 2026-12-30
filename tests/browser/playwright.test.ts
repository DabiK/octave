import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { PythonRuntime } from "../../src/python-runtime.ts";

test("Deux navigateurs indépendants sur about:blank, même avec un HOME long", async () => {
  const home = mkdtempSync(join(tmpdir(), "octave-home-" + "x".repeat(64)));
  const cwd = mkdtempSync(join(tmpdir(), "octave web-"));
  const previous = process.env.HOME;
  const runtimes: PythonRuntime[] = [];
  const daemons: number[] = [];
  try {
    if (process.platform === "win32") {
      for (const dir of ["Local", "Roaming"]) mkdirSync(join(home, "AppData", dir), { recursive: true });
    }
    process.env.HOME = home;
    for (const title of ["premier", "second"]) {
      const runtime = await PythonRuntime.start(undefined, undefined, cwd);
      runtimes.push(runtime);
      const result = await runtime.execute(`import sys, shlex
sys.path.insert(0, ${JSON.stringify(resolve("python"))})
from harness_shell import bash
async def cli(*args):
    r = await bash(shlex.join(["playwright-cli", *args]), timeout=30)
    assert r.exit_code == 0, r.output
    return r.output
print(await cli("open", "about:blank"))
await cli("eval", 'document.title = "${title}"')`);
      assert.equal(result.status, "ok", result.error?.evalue);
      const pid = Number(result.stdout.match(/pid (\d+)/)?.[1]);
      assert.ok(pid > 1, result.stdout);
      daemons.push(pid);
    }
    for (const [index, runtime] of runtimes.entries()) {
      const result = await runtime.execute('print(await cli("eval", "document.title", "--raw"))');
      assert.equal(result.status, "ok", result.error?.evalue);
      assert.equal(JSON.parse(result.stdout), index === 0 ? "premier" : "second");
      await runtime.close();
      assert.throws(() => process.kill(daemons[index]!, 0), { code: "ESRCH" });
    }
    assert.deepEqual(readdirSync(cwd), []);
    assert.deepEqual(readdirSync(home).sort(), process.platform === "win32" ? [".octave", "AppData"] : [".octave"]);
    if (process.platform === "win32") {
      const entries = readdirSync(join(home, "AppData"), { recursive: true, withFileTypes: true });
      assert.deepEqual(entries.filter(entry => !entry.isDirectory()).map(entry => entry.name), []);
    }
    assert.deepEqual(readdirSync(join(home, ".octave")), ["runtime"]);
    assert.deepEqual(readdirSync(join(home, ".octave", "runtime")), []);
  } finally {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    for (const runtime of runtimes) await runtime.close();
    rmSync(cwd, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
