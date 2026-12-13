import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { loadAgentResources } from "../src/agent-resources.ts";
import { PythonRuntime } from "../src/python-runtime.ts";

test("Le guide Playwright CLI est disponible à la demande dans un projet externe", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-web-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const team of [true, false]) {
    const { skills, prompt } = await loadAgentResources(cwd, "project", team);
    const guide = skills.find(s => s.name === "playwright-cli");
    assert.ok(guide);
    assert.match(guide.description, /bash\(/);
    assert.match(prompt, /playwright-cli/);
    assert.doesNotMatch(prompt, /playwright-cli snapshot/);
    const text = readFileSync(guide.path, "utf8");
    assert.match(text, /await bash\(.playwright-cli snapshot/);
    assert.match(text, /repl\.image\(/);
  }
  const dir = join(cwd, ".agents/skills/playwright-cli");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: playwright-cli\ndescription: Guide local\n---\n");
  const resources = await loadAgentResources(cwd, "project");
  assert.deepEqual(resources.skills.filter(s => s.name === "playwright-cli").map(s => s.description), ["Guide local"]);
  assert.deepEqual(await loadAgentResources(cwd, "none"), { prompt: "", skills: [] });
});

test("Deux Python utilisent la CLI Playwright locale avec des sessions distinctes", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave web-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const version = JSON.parse(readFileSync("package.json", "utf8")).dependencies["@playwright/cli"];
  const sessions = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const runtime = await PythonRuntime.start(undefined, undefined, cwd);
    let home = "";
    try {
      const result = await runtime.execute(`import sys, os, json
sys.path.insert(0, ${JSON.stringify(resolve("python"))})
from harness_shell import bash, environment
command = environment()["commands"]["playwright-cli"]
r = await bash("playwright-cli --version")
assert r.exit_code == 0, r.output
print(json.dumps([command, r.output.strip(), os.environ["PLAYWRIGHT_CLI_SESSION"], os.environ["OCTAVE_PLAYWRIGHT_HOME"]]))`);
      assert.equal(result.status, "ok", result.error?.evalue);
      const [command, actual, session, directory] = JSON.parse(result.stdout);
      assert.equal(command, resolve("scripts/bin/playwright-cli"));
      assert.equal(actual, version);
      assert.ok(session);
      sessions.add(session);
      home = directory;
      assert.ok(existsSync(home));
    } finally { await runtime.close(); }
    assert.ok(!existsSync(home));
  }
  assert.equal(sessions.size, 2);
  assert.deepEqual(readdirSync(cwd), []);
});
