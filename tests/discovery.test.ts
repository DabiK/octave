import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { discoveryChoice, discoveryConfigPath, discoveryEnabled } from "../src/discovery-config.ts";
import test from "node:test";
import { withoutResumeNotice } from "../src/resume-notice.ts";
import { AgentSession } from "../src/session.ts";
import { projectPython } from "../src/infra/platform.ts";
import { createModelAccess } from "../src/models.ts";

test("only an explicit, valid installation opt-in enables discovery", t => {
  const root = mkdtempSync(join(tmpdir(), "octave-discovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = discoveryConfigPath(root);
  assert.equal(file, join(root, ".harness-state", "discovery", "enabled.json"));
  assert.equal(discoveryEnabled(root), false);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(dirname(file), "embeddinggemma-v1.bin"), "leftover index");
  assert.equal(discoveryEnabled(root), false);
  for (const raw of ["{", "null", "true", '{"enabled":true}', '{"version":1,"enabled":"true"}',
    '{"version":2,"enabled":true}', '{"version":1,"enabled":false}']) {
    writeFileSync(file, raw);
    assert.equal(discoveryEnabled(root), false, raw);
    assert.equal(discoveryChoice(root), raw === '{"version":1,"enabled":false}' ? false : undefined, raw);
  }
  writeFileSync(file, '{"version":1,"enabled":true}');
  assert.equal(discoveryEnabled(root), true);
});

test("disabling discovery omits both the prompt and the Python facade", async t => {
  const access = createModelAccess({ OPENAI_API_KEY: "offline-test-only" });
  const session = await AgentSession.start(access, "openai/gpt-4.1-mini", undefined,
    { discovery: false, resourceDiscovery: "none" });
  t.after(() => session.close());
  assert.doesNotMatch(session.agent.state.systemPrompt, /discover\(/);
  const result = await session.runtime.execute("assert 'discover' not in globals() and 'harness_discovery' not in sys.modules");
  assert.equal(result.status, "ok", result.error?.evalue);
});

test("discover is local, bounded, and respects the current agent profile", async t => {
  const previous = process.env.HARNESS_NETWORK_MODE;
  process.env.HARNESS_NETWORK_MODE = "disabled";
  t.after(() => {
    if (previous === undefined) delete process.env.HARNESS_NETWORK_MODE;
    else process.env.HARNESS_NETWORK_MODE = previous;
  });
  const access = createModelAccess({ OPENAI_API_KEY: "offline-test-only" });
  for (const subagents of ["enabled", "disabled"] as const) {
    const session = await AgentSession.start(access, "openai/gpt-4.1-mini", undefined,
      { subagents, discovery: true, resourceDiscovery: "none", widgets: subagents === "enabled" });
    try {
      const result = await session.runtime.execute(`
assert callable(discover)
assert not discover("web.search")
assert discover("repl.read")[0]["name"] == "repl.read"
assert discover("repl.wait")[0]["name"] == "repl.wait"
assert bool(discover("task.checkpoint")) == ${subagents === "enabled" ? "True" : "False"}
assert not discover("ui.show")
assert bool(discover("ui.list")) == ${subagents === "enabled" ? "True" : "False"}
assert discover("compaction.status") == []
assert discover("team.report") == []
assert discover("repl.read")[0]["signature"].startswith("(")
assert "repl" in discover()
assert "observe" in discover()
assert "@observe" in discover("observe")[0]["usage"]
assert discover("tracer un workflow")[0]["name"] == "observe"
assert 0 < len(discover("read a stored output", limit=2)) <= 2
assert discover.backend == "lexical"
`);
      assert.equal(result.status, "ok", result.error?.evalue);
      const prompt = session.agent.state.systemPrompt;
      assert.match(prompt, /dir\(\).*help\(obj\)/);
      assert.match(prompt, /discover\("short intent"\) can suggest/);
    } finally { await session.close(); }
  }
});
test("discovery offline invariants", () => {
  const run = spawnSync(projectPython(process.cwd()), ["-X", "utf8", "-B", "tools/discovery/test_search.py"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("legacy and English transcripts drop the resume banner", () => {
  for (const prefix of ["[Reprise de session :", "[Session resumed:"]) {
    const request = { type: "text" as const, text: "continue" };
    assert.deepEqual(withoutResumeNotice([{ type: "text", text: prefix + " details]\n\n" }, request]), [request]);
  }
});
