import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyOpenCodeExport, parseEvents } from "../tools/bench/parsers.ts";
import { copyInputs, freezeInputs } from "../tools/bench/inputs.ts";
import { makeSpec, privateEnvironment } from "../tools/bench/adapters.ts";
import { runProcess, redactor } from "../tools/bench/process.ts";
import { parseArgs } from "../tools/bench/cli.ts";
import { runBenchmark, schedule } from "../tools/bench/runner.ts";
import { distribution } from "../tools/bench/report.ts";

const jsonl = (...rows: object[]) => rows.map(row => JSON.stringify(row)).join("\n") + "\n";

test("OpenCode answer contains only the last assistant message, with all its text parts", () => {
  const parsed = parseEvents("opencode", jsonl(
    { type: "step_start", part: { messageID: "planning" } },
    { type: "text", part: { id: "plan", messageID: "planning", text: "I will inspect the input." } },
    { type: "step_finish", part: { id: "f1", messageID: "planning", reason: "tool-calls" } },
    { type: "step_start", part: { messageID: "reading" } },
    { type: "tool_use", part: { id: "tool", messageID: "reading", state: { status: "completed" } } },
    { type: "step_start", part: { messageID: "final" } },
    { type: "text", part: { id: "answer-a", messageID: "final", text: "First result" } },
    { type: "text", part: { id: "answer-a", messageID: "final", text: "First result updated" } },
    { type: "text", part: { id: "answer-b", messageID: "final", text: "Second result", time: { end: 100 } } },
    { type: "text", part: { id: "plan", messageID: "planning", text: "Late planning snapshot" } },
  ));
  assert.equal(parsed.answer, "First result updated\nSecond result");
  assert.equal(parsed.metrics.toolCalls, 1);
  assert.equal(parsed.metrics.modelCalls, 3);
  assert.equal(parsed.completed, true);
});

test("OpenCode an empty last message does not reuse an earlier assistant commentary", () => {
  const parsed = parseEvents("opencode", jsonl(
    { type: "step_start", part: { messageID: "planning" } },
    { type: "text", part: { id: "plan", messageID: "planning", text: "Working on it." } },
    { type: "step_start", part: { messageID: "final" } },
    { type: "step_finish", part: { id: "done", messageID: "final", reason: "stop" } },
  ));
  assert.equal(parsed.answer, "");
  assert.equal(parsed.completed, true);
});

test("benchmark parsers: native usage semantics, final records, unknown counters and duplicate snapshots", () => {
  const codex = parseEvents("codex", jsonl(
    { type: "thread.started", thread_id: "thread1" },
    { type: "item.started", item: { id: "cmd", type: "command_execution" } },
    { type: "item.completed", item: { id: "cmd", type: "command_execution" } },
    { type: "item.completed", item: { id: "cmd", type: "command_execution" } },
    { type: "item.completed", item: { id: "answer", type: "agent_message", text: "three facts" } },
    { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 15 } },
  ));
  assert.equal(codex.answer, "three facts");
  assert.equal(codex.metrics.toolCalls, 1);
  assert.equal(codex.metrics.modelCalls, null);
  assert.equal(codex.metrics.tokens.inputIncludingCache, 100);
  assert.equal(codex.metrics.tokens.cacheWrite, null);
  const finish = { type: "step_finish", sessionID: "s", part: { id: "p", reason: "stop", cost: 0.1,
    tokens: { input: 20, output: 5, reasoning: 3, cache: { read: 10, write: 0 } } } };
  const opencode = parseEvents("opencode", jsonl(finish, finish, { type: "text", part: { id: "t", text: "full" } }, { type: "text", part: { id: "t", text: "full final" } }));
  assert.equal(opencode.metrics.tokens.input, 20);
  assert.equal(opencode.metrics.tokens.inputIncludingCache, 30);
  assert.equal(opencode.metrics.modelCalls, 1);
  assert.equal(opencode.answer, "full final");
  const claude = parseEvents("claude", jsonl(
    { type: "assistant", message: { id: "m", model: "flash", usage: { input_tokens: 999 }, content: [{ type: "tool_use", id: "t" }] } },
    { type: "assistant", message: { id: "m", model: "flash", usage: { input_tokens: 999 }, content: [{ type: "tool_use", id: "t" }] } },
    { type: "result", subtype: "success", result: "three", total_cost_usd: 0, usage: { input_tokens: 30, output_tokens: 6, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 }, modelUsage: { flash: { inputTokens: 999 } } },
  ));
  assert.equal(claude.metrics.tokens.input, 30);
  assert.equal(claude.metrics.tokens.inputIncludingCache, 80);
  assert.equal(claude.metrics.modelCalls, 1);
  assert.equal(claude.metrics.toolCalls, 1);
  assert.equal(claude.metrics.agents, null);
  const local = parseEvents("local", jsonl(
    { type: "agent", agentId: "main", sessionId: "p" }, { type: "agent", agentId: "child:1", sessionId: "c" },
    { type: "call", id: "main:1", model: "go/flash", usage: { input: 10, output: 2, reasoning: 1, cacheRead: 4, cacheWrite: 0 } },
    { type: "call", id: "child:1:1", model: "go/flash", usage: { input: 20, output: 3, reasoning: 0, cacheRead: 5, cacheWrite: 0 } },
    { type: "result", answer: "final" },
  ));
  assert.equal(local.metrics.tokens.input, 30);
  assert.equal(local.metrics.tokens.inputIncludingCache, 39);
  assert.equal(local.metrics.tokens.reasoningSemantics, "subset-of-output");
  assert.equal(local.metrics.agents, 2);
  assert.deepEqual(local.metrics.sessionIds, ["p", "c"]);
  const missing = parseEvents("codex", "broken\n");
  assert.equal(missing.completed, false);
  assert.equal(missing.metrics.tokens.input, null);
  assert.equal(missing.metrics.toolCalls, null);
  assert.equal(missing.invalidLines, 1);
});

test("Codex uses the last cumulative total; OpenCode missing final usage stays partial with comparable totals null", () => {
  const c = parseEvents("codex", jsonl(
    { type: "turn.completed", usage: { input_tokens: 100, output_tokens: 10 } },
    { type: "turn.completed", usage: { input_tokens: 150, cached_input_tokens: 60, cache_write_input_tokens: 5, output_tokens: 20, reasoning_output_tokens: 8 } },
  ));
  assert.equal(c.metrics.tokens.input, 150);
  assert.equal(c.metrics.tokens.cacheWrite, 5);
  assert.equal(c.metrics.tokens.reasoning, 8);
  assert.equal(c.metrics.tokens.outputIncludingReasoning, 20);
  const open = parseEvents("opencode", jsonl(
    { type: "step_start", part: { messageID: "m1" } },
    { type: "step_finish", part: { id: "f1", messageID: "m1", reason: "tool-calls", tokens: { input: 20, output: 5, reasoning: 3, cache: { read: 10, write: 0 } } } },
    { type: "step_start", part: { messageID: "m2" } },
    { type: "text", part: { id: "t2", messageID: "m2", text: "answer", time: { end: 100 } } },
  ));
  assert.equal(open.completed, true);
  assert.equal(open.metrics.usageComplete, false);
  assert.equal(open.metrics.tokens.input, null);
  assert.equal(open.metrics.partialTokens?.input, 20);
  assert.equal(open.metrics.partialTokens?.outputIncludingReasoning, 8);
  assert.equal(open.metrics.modelCalls, 2);
  assert.match(open.metrics.coverage, /final usage missing/);
});

test("persisted OpenCode aggregate replaces stream totals only with matching session and terminal complete state", () => {
  const parsed = parseEvents("opencode", jsonl({ type: "step_finish", part: { id: "f", reason: "tool-calls", tokens: { input: 20, output: 5, reasoning: 3, cache: { read: 10, write: 0 } } } }));
  const exported = { info: { id: "session", outcome: "succeeded", time: { idle: 20 }, cost: 0.02,
    tokens: { input: 80, output: 10, reasoning: 4, cache: { read: 15, write: 0 } } },
    messages: [{ id: "m", type: "assistant", model: { providerID: "opencode-go", id: "flash" }, time: { completed: 10 } }] };
  assert.equal(applyOpenCodeExport(parsed, JSON.stringify(exported), "wrong"), false);
  assert.equal(applyOpenCodeExport(parsed, JSON.stringify({ ...exported, info: { ...exported.info, time: {} } }), "session"), false);
  assert.equal(applyOpenCodeExport(parsed, JSON.stringify(exported), "session"), true);
  assert.equal(parsed.metrics.tokens.input, 80);
  assert.equal(parsed.metrics.tokens.inputIncludingCache, 95);
  assert.equal(parsed.metrics.tokens.outputIncludingReasoning, 14);
  assert.equal(parsed.metrics.usageComplete, true);
  assert.deepEqual(parsed.metrics.effectiveModels, ["opencode-go/flash"]);
  assert.equal(applyOpenCodeExport(parsed, JSON.stringify({ ...exported, info: { ...exported.info, outcome: "failed" } }), "session"), false);
  assert.equal(parsed.completed, false);
  assert.match(parsed.error!, /failed/);
});

test("offline OpenCode export is collected before private cleanup without adding duplicate tokens or collection duration", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-export-test-"));
  try {
    await writeFile(join(root, "README.md"), "input");
    const fake = join(root, "opencode-fixture.cjs");
    await writeFile(fake, `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('test-cli');process.exit(0)}
if(process.argv.includes('export')){console.log(JSON.stringify({info:{id:'ses_test',outcome:'succeeded',time:{idle:30},tokens:{input:80,output:10,reasoning:4,cache:{read:15,write:0}}},messages:[{id:'m',type:'assistant',time:{completed:20},model:{id:'flash',providerID:'opencode-go'}}]}));process.exit(0)}
console.log(JSON.stringify({type:'step_start',sessionID:'ses_test',part:{messageID:'m'}}));
console.log(JSON.stringify({type:'text',sessionID:'ses_test',part:{text:'three facts',time:{end:20}}}));`, { mode: 0o700 });
    const data = await runBenchmark({ source: root, prompt: "read", inputs: ["README.md"], adapters: ["opencode"], runs: 1,
      timeoutMs: 2000, output: join(root, "out"), models: {}, commands: { opencode: fake } }, { OPENCODE_GO_API_KEY: "test-go-only" });
    const trial = data.trials[0]!;
    assert.equal(trial.status, "ok");
    assert.equal(trial.collection?.accepted, true);
    assert.ok(trial.collection!.durationMs > 0);
    assert.equal(trial.metrics.tokens.input, 80);
    assert.match(trial.metrics.usageSource, /session export/);
    assert.ok(trial.artifacts.sessionExport);
    await assert.rejects(readdir(trial.executedWorkdir!));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("inputs are frozen once, copied identically, and reject secrets, traversal and ancestor symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-input-test-"));
  try {
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested/README.md"), "first");
    const frozen = await freezeInputs(root, ["nested/README.md", "nested/README.md"]);
    assert.equal(frozen.length, 1);
    await writeFile(join(root, "nested/README.md"), "changed");
    await copyInputs(frozen, join(root, "copy"));
    assert.equal(await readFile(join(root, "copy/nested/README.md"), "utf8"), "first");
    await symlink(join(root, "nested"), join(root, "link"));
    for (const path of [".env.local", "auth.json", "nested/id_ed25519", "../README.md", "link/README.md", "nested"]) {
      await assert.rejects(freezeInputs(root, [path]));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("adapter specs isolate config/auth and keep credentials out of argv and config files", async () => {
  const state = await mkdtemp(join(tmpdir(), "bench-env-test-"));
  const source = { PATH: process.env.PATH, OPENCODE_GO_API_KEY: "test-go-secret", OPENAI_API_KEY: "unrelated-openai", NODE_OPTIONS: "unsafe", ANTHROPIC_API_KEY: "global-ignored" };
  try {
    const minimal = privateEnvironment(state, source);
    assert.equal(minimal.NODE_OPTIONS, undefined);
    assert.equal(minimal.OPENCODE_GO_API_KEY, undefined);
    for (const name of ["codex", "opencode", "claude", "local"] as const) {
      const spec = await makeSpec(name, name === "local" || name === "opencode" ? "opencode-go/flash" : "flash", state, state, "read", source);
      assert.doesNotMatch(JSON.stringify(spec.args), /test-go-secret|unrelated-openai|global-ignored/);
      assert.equal(spec.env.OPENAI_API_KEY, undefined);
      if (name === "claude") {
        assert.equal(spec.env.ANTHROPIC_AUTH_TOKEN, "test-go-secret");
        assert.equal(spec.env.ANTHROPIC_API_KEY, undefined);
        assert.ok(spec.args.includes("--safe-mode"));
        assert.ok(!spec.args.includes("--bare"));
      }
      assert.deepEqual((await readdir(state)).sort(), ["cache", "claude", "codex", "config", "data", "state"]);
    }
  } finally { await rm(state, { recursive: true, force: true }); }
});

test("process runner drains bounded output, distinguishes first stdout, and closes descendant groups on timeout", { timeout: 10_000 }, async () => {
  const bounded = await runProcess({ command: process.execPath, args: ["-e", 'process.stdout.write("x".repeat(50000))'], cwd: tmpdir(), env: {} }, 5000, undefined, 1000);
  assert.equal(bounded.exitCode, 0);
  assert.equal(bounded.stdout.length, 1000);
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.firstStdoutMs !== null && bounded.firstStdoutMs < bounded.durationMs);
  if (process.platform !== "win32") {
    const code = `const {spawn}=require('node:child_process'); process.on('SIGTERM',()=>{}); const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'}); console.log(child.pid); setInterval(()=>{},1000);`;
    const timed = await runProcess({ command: process.execPath, args: ["-e", code], cwd: tmpdir(), env: {} }, 300);
    assert.equal(timed.timedOut, true);
    const pid = Number(timed.stdout.trim());
    assert.ok(pid > 0);
    // Le groupe a reçu SIGKILL ; le petit-fils, rattaché à init, peut répondre encore un instant avant d'être ramassé.
    for (const deadline = Date.now() + 2000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 20))) {
      try { process.kill(pid, 0); } catch { break; }
    }
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
});

test("CLI validates prompts/models and help never starts a provider", async () => {
  const args = await parseArgs(["--prompt", "read", "--input", "README.md", "--adapters", "claude,local", "--model", "flash", "--adapter-model", "claude=other"], "/tmp");
  assert.deepEqual(args.models, { claude: "other", local: "opencode-go/flash" });
  for (const bad of [[], ["--prompt", "x"], ["--runs", "0"], ["--adapters", "no"], ["--prompt", "x", "--prompt-file", "x"], ["--wat", "x"]]) await assert.rejects(parseArgs(bad, "/tmp"));
  const help = spawnSync(process.execPath, ["tools/bench/cli.ts", "--help"], { encoding: "utf8", env: {}, timeout: 5000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--adapter-model/);
  assert.equal(help.stderr, "");
  assert.deepEqual(distribution([8, 2, 4]), { n: 3, median: 4, min: 2, max: 8 });
  assert.deepEqual(schedule(["codex", "local", "claude"], 2).map(row => row.adapter), ["codex", "local", "claude", "local", "claude", "codex"]);
});

test("prompt files reject secret paths and symlinks; configured credentials in any prompt are refused before spawning or writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-prompt-test-"));
  try {
    await writeFile(join(root, "README.md"), "input");
    await writeFile(join(root, ".env.local"), "secret file");
    await writeFile(join(root, "prompt.txt"), "valid prompt");
    await symlink(join(root, "prompt.txt"), join(root, "link.txt"));
    for (const path of [".env.local", "link.txt"]) await assert.rejects(parseArgs(["--prompt-file", path, "--input", "README.md"], root));
    const secret = "test-secret-not-to-transmit";
    await writeFile(join(root, "contains-key.txt"), `Read ${secret}`);
    for (const mode of ["--prompt", "--prompt-file"]) {
      const options = await parseArgs([mode, mode === "--prompt" ? `Read ${secret}` : "contains-key.txt", "--input", "README.md", "--adapters", "codex", "--output", "out"], root);
      await assert.rejects(runBenchmark(options, { OPENCODE_GO_API_KEY: secret }), error => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /refused before execution/);
        assert.ok(!error.message.includes(secret));
        return true;
      });
      await assert.rejects(readdir(join(root, "out")));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("offline campaign runs fake test executables only, continues after failure, saves redacted reports and fresh identical cases", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-campaign-test-"));
  const secret = "test-secret-go-only";
  try {
    await writeFile(join(root, "README.md"), "snapshot");
    await writeFile(join(root, ".env.local"), "DO_NOT_COPY=private");
    const fake = join(root, "fake-cli.cjs");
    // Test fixture only; production adapters always execute the requested real binary.
    await writeFile(fake, `#!${process.execPath}\nconst fs=require('node:fs'); if(process.argv.includes('--version')) {console.log('test-cli 1');process.exit(0)} let prompt='';process.stdin.on('data',x=>prompt+=x);process.stdin.on('end',()=>{if(fs.readFileSync('README.md','utf8')!=='snapshot')process.exit(5); if(fs.existsSync('.env.local'))process.exit(6); if(process.argv.includes('--safe-mode')){console.error(process.env.ANTHROPIC_AUTH_TOKEN);process.exit(2)} console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'a',text:prompt+' '+process.env.OPENCODE_API_KEY}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:0,output_tokens:2}}));});\n`, { mode: 0o700 });
    const output = join(root, "out");
    const data = await runBenchmark({ source: root, prompt: "read", inputs: ["README.md"], adapters: ["claude", "codex"], runs: 2,
      timeoutMs: 2000, output, models: {}, commands: { claude: fake, codex: fake } }, { PATH: process.env.PATH, OPENCODE_GO_API_KEY: secret });
    assert.deepEqual(data.trials.map(t => t.status), ["error", "ok", "ok", "error"]);
    assert.equal(data.trials[1]!.metrics.tokens.input, 10);
    assert.notEqual(data.trials[0]!.artifacts.workdir, data.trials[3]!.artifacts.workdir);
    for (const trial of data.trials) {
      assert.deepEqual(await readdir(join(output, trial.artifacts.workdir)), ["README.md"]);
      assert.equal(await readFile(join(output, trial.artifacts.workdir, "README.md"), "utf8"), "snapshot");
      for (const path of [trial.artifacts.events, trial.artifacts.stderr, trial.artifacts.answer]) assert.ok(!(await readFile(join(output, path), "utf8")).includes(secret));
    }
    const results = await readFile(join(output, "results.json"), "utf8");
    assert.ok(!results.includes(secret));
    assert.match(await readFile(join(output, "report.md"), "utf8"), /main loop result.usage; child usage excluded/);
    assert.equal(JSON.parse(results).summary[1].successes, 2);
    await assert.rejects(runBenchmark({ source: root, prompt: "read", inputs: ["README.md"], adapters: ["codex"], runs: 1, timeoutMs: 100, output, models: {} }, {}));
    assert.equal(redactor({ OPENCODE_API_KEY: secret })(`Bearer ${secret}`), "Bearer [REDACTED]");
  } finally { await rm(root, { recursive: true, force: true }); }
});
