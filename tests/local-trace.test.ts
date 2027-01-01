import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import { LocalTrace, inspectTrace, TRACE_FAILURE_MESSAGE } from "../tools/bench/local-trace.ts";
import { parseArgs } from "../tools/bench/cli.ts";
import { makeSpec } from "../tools/bench/adapters.ts";
import { runProcess } from "../tools/bench/process.ts";
import { parseEvents } from "../tools/bench/parsers.ts";
import { runBenchmark } from "../tools/bench/runner.ts";
import type { ReplObserver } from "../src/repl-tool.ts";

const selector = "opencode-go/deepseek-v4.1-flash";
const secret = 'fixture-secret-"line\\slash';
const providerSecret = "fixture-provider-never-log";
const firstCode = `import sys\ncount = 41\nprint(${JSON.stringify(secret)})\nprint('x' * 200_000)\nprint('after huge stdout', file=sys.stderr)\nraise ValueError(${JSON.stringify(secret)})`;
const nextCode = "import os\nassert not any(k.startswith('HARNESS_TRACE') for k in os.environ)\nprint('recovered', file=sys.stderr)\ncount + 1";

// Test-only OpenAI SSE, always intercepts fetch; never contacts any service.
function response(body: Record<string, any>, codes = [firstCode, nextCode]): Response {
  const toolResults = body.messages.filter((m: any) => m.role === "tool").length;
  const tool = toolResults < 2;
  const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: `tc-${toolResults + 1}`, type: "function",
    function: { name: "python_repl", arguments: JSON.stringify({ code: codes[toolResults] }) } }] }
    : { role: "assistant", content: "A" };
  const chunk = (delta: object, finish_reason: string | null, usage?: object) => ({ id: "fixture", object: "chat.completion.chunk",
    created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) });
  return new Response([chunk(delta, null), chunk({}, tool ? "tool_calls" : "stop", {
    prompt_tokens: 100 + toolResults, completion_tokens: 20, total_tokens: 120 + toolResults,
    prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 },
  })].map(item => `data: ${JSON.stringify(item)}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } });
}

async function records(path: string): Promise<any[]> {
  return (await readFile(path, "utf8")).trim().split("\n").map(line => JSON.parse(line));
}
function noTimes(value: any): any {
  if (Array.isArray(value)) return value.map(noTimes);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["timestamp", "durationMs", "prompt_cache_key"].includes(key)).map(([key, item]) => [key, noTimes(item)]));
  return value;
}
function assertNoSecrets(value: any, sentinels: string[]): void {
  if (typeof value === "string") for (const sentinel of sentinels) assert.ok(!value.includes(sentinel));
  else if (value && typeof value === "object") for (const item of Object.values(value)) assertNoSecrets(item, sentinels);
}

test("offline native transport: persistent cells, raw/captured/tool/payload boundaries and trace on/off parity", { timeout: 15_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "harness-local-trace-"));
  const bodies: Record<string, any>[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    assert.equal(request.headers.get("authorization"), `Bearer ${providerSecret}`);
    const body = JSON.parse(await request.text());
    bodies.push(body);
    return response(body);
  });
  const run = async (onTrace?: ReplObserver) => {
    const contexts: any[] = [], outputs: any[] = [];
    const access = createModelAccess({ OPENCODE_GO_API_KEY: providerSecret });
    const session = await AgentSession.start({ ...access, stream: (model, context, options) => {
      contexts.push(structuredClone(context));
      return access.stream(model, context, options);
    } }, selector, undefined, { cwd: root, effort: "max", onTrace, onAgent(agent) {
      agent.subscribe(event => { if (event.type === "tool_execution_end") outputs.push(structuredClone(event)); });
    } });
    const answer = await session.run(`offline fixture ${secret}`);
    return { answer, contexts: noTimes(contexts), outputs: noTimes(outputs) };
  };
  try {
    const off = await run();
    const path = join(root, "trace.jsonl");
    const trace = new LocalTrace(path, "request-fixture", { OPENCODE_GO_API_KEY: providerSecret, TEST_SECRET: secret });
    const on = await run(trace.observe);
    assert.equal(trace.finish().status, "complete");
    assert.equal((await inspectTrace(path)).status, "complete");
    assert.deepEqual(on, off); // Exact model contexts/tool results/budgets except clocks/session cache identity.
    assert.deepEqual(noTimes(bodies.slice(0, 3)), noTimes(bodies.slice(3)));
    assert.equal(on.answer, "A");
    assert.equal(bodies.length, 6);
    for (const body of bodies) {
      const system = body.messages[0];
      assert.equal((system.content.match(/<environment_context>/g) ?? []).length, 1);
      assert.ok(system.content.includes(JSON.stringify(selector)));
    }
    assert.ok(bodies.every(body => body.max_tokens === createModelAccess({ OPENCODE_GO_API_KEY: "test" }).resolve(selector).maxTokens));
    assert.ok(bodies.every(body => body.reasoning_effort === "max" && body.thinking.type === "enabled"));
    assert.deepEqual(await stat(path).then(s => s.mode & 0o777), 0o600);
    const text = await readFile(path, "utf8");
    for (const sentinel of [secret, JSON.stringify(secret).slice(1, -1), providerSecret]) assert.ok(!text.includes(sentinel));
    const rows = await records(path);
    assertNoSecrets(rows, [secret, JSON.stringify(secret).slice(1, -1), providerSecret]);
    assert.ok(rows.every((row, i) => row.schemaVersion === 1 && row.requestId === "request-fixture" && row.seq === i + 1));
    assert.ok(rows.every((row, i) => i === 0 || BigInt(row.monoNs) >= BigInt(rows[i - 1].monoNs)));
    for (const row of rows) assert.equal(row.redactedSha256, createHash("sha256").update(JSON.stringify(row.data)).digest("hex"));
    const cells = rows.filter(row => row.type === "cell_end");
    assert.equal(cells.length, 3); // Includes bootstrap, never a candidate tool.
    assert.equal(cells[0].data.phase, "bootstrap");
    const first = cells[1].data, second = cells[2].data;
    assert.equal(first.cellId, "cell-2");
    assert.equal(first.result.status, "error");
    assert.equal(first.result.error.ename, "ValueError"); // Each channel has its own budget.
    assert.ok(first.lengths.stdout.retained > 32_700 && first.lengths.stdout.retained < 32_768);
    assert.equal(first.lengths.stdout.received, secret.length + 1 + 200001);
    assert.ok(first.lengths.stdout.omitted > 0);
    assert.equal(first.lengths.stdout.truncated, true);
    assert.equal(first.lengths["error.ename"].retained, "ValueError".length);
    assert.equal(first.lengths["error.ename"].received, "ValueError".length);
    assert.equal(first.upstreamOmitted, "unknown");
    assert.equal(second.result.result, "42");
    assert.equal(second.result.stderr, "recovered\n");
    assert.equal(second.result.truncated, false);
    const rawError = rows.find(row => row.type === "runtime_event" && row.data.event.event === "error");
    assert.equal(rawError.data.event.ename, "ValueError");
    assert.equal(rawError.data.event.evalue, "[REDACTED]");
    const start = rows.find(row => row.type === "cell_start" && row.data.cellId === first.cellId).data;
    assert.equal(start.code, firstCode.replaceAll(JSON.stringify(secret).slice(1, -1), "[REDACTED]"));
    assert.equal(start.agentId, "main");
    assert.equal(start.toolCallId, "tc-1");
    assert.equal(start.callId, first.callId);
    const repl = rows.find(row => row.type === "repl_end" && row.data.toolCallId === "tc-1").data;
    assert.equal(repl.cellId, first.cellId);
    assert.equal(repl.output.isError, true);
    assert.equal(repl.output.details.lengths.stdout, 32768); // Stored text, truncation mark included.
    assert.equal(repl.output.details.captureTruncated, true);
    assert.equal(repl.output.details.previewTruncated, true);
    assert.ok(!('stdout' in repl.output.details));
    const toolText = repl.output.content[0].text;
    assert.ok(toolText.length <= 4096);
    assert.match(toolText, /status=error.*ValueError/);
    const nextInput = rows.filter(row => row.type === "model_input")[1].data;
    const toolMessage = nextInput.context.messages.find((m: any) => m.role === "toolResult");
    assert.equal(toolMessage.content[0].text, toolText);
    const message = rows.find(row => row.type === "message" && row.data.message.role === "toolResult").data.message;
    assert.equal(message.content[0].text, toolText);
    const payloads = rows.filter(row => row.type === "model_payload");
    assert.equal(payloads.length, 3);
    for (const row of rows.filter(row => ["agent_created", "model_input", "model_payload"].includes(row.type))) {
      assert.equal(row.data.requestedThinkingLevel, "max");
      assert.equal(row.data.effectiveThinkingLevel, "max");
      assert.equal(row.data.thinkingLimitation, null);
    }
    assert.ok(payloads.every(row => row.data.providerThinkingType === "enabled" && row.data.payload.reasoning_effort === "max"));
    assert.equal(payloads[1].data.callId, nextInput.callId);
    assert.equal(payloads[1].data.payload.messages.find((m: any) => m.role === "tool").content, toolText);
    const sentTools = bodies[4]!.messages.filter((m: any) => m.role === 'tool');
    assert.ok(sentTools.every((m: any) => m.content.length <= 4096 && !('details' in m)));
    assert.ok(JSON.stringify(sentTools).length < 5000, 'capture stays host-side, including native provider conversion');
    for (const [index, row] of payloads.entries()) {
      assert.equal(row.data.boundary, "provider-onPayload/post-conversion/pre-send");
      for (const [key, value] of Object.entries(row.data.payload)) {
        // Compare observable provider projection to actual intercepted request body, after the same redaction.
        const check = new LocalTrace(join(root, `check-${index}-${key}.jsonl`), "check", { TEST_SECRET: secret });
        check.observe({ type: "check", value: bodies[index + 3]![key] }); check.finish();
        assert.deepEqual(value, (await records(join(root, `check-${index}-${key}.jsonl`)))[1].data.value);
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("trace redacts before persistence, omits private thinking and reports event/total caps and failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "harness-trace-limits-"));
  try {
    const path = join(root, "trace.jsonl");
    const trace = new LocalTrace(path, "request", { TEST_SECRET: secret }, { bytes: 12000, eventBytes: 1500 });
    trace.observe({ type: "channels", code: secret, stdout: secret, error: { message: secret },
      messages: [{ role: "assistant", content: [{ type: "thinking", thinking: "never archive this thought" }, { type: "text", text: secret }] }],
      authorization: "arbitrary auth", headers: { anything: "private header" }, apiKey: "another key" });
    trace.observe({ type: "large", stdout: "x".repeat(2000) });
    for (let i = 0; i < 20; i++) trace.observe({ type: "many", stdout: "y".repeat(1000) });
    assert.equal(trace.finish().status, "incomplete");
    const summary = await inspectTrace(path);
    assert.equal(summary.status, "incomplete");
    assert.ok(summary.omittedEvents > 1);
    assert.ok((await stat(path)).size <= 12000);
    const text = await readFile(path, "utf8");
    for (const value of [secret, "never archive this thought", "arbitrary auth", "private header", "another key"]) assert.ok(!text.includes(value));
    assert.ok((await records(path)).some(row => row.type === "trace_omission"));
    assert.throws(() => new LocalTrace(path, "no-overwrite", {}), /Trace persistence failed/);
    const broken = new LocalTrace(join(root, "broken.jsonl"), "request", {});
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    broken.observe({ type: "unserializable", cycle });
    assert.throws(() => broken.finish(), /Trace persistence failed/);
    assert.equal((await inspectTrace(join(root, "broken.jsonl"))).status, "error");
    assert.equal((await inspectTrace(join(root, "missing.jsonl"))).status, "error");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("delayed Python output keeps its original cell/tool/call; fd output stays unowned", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "harness-trace-ownership-"));
  const codes = [
    "import asyncio, os\nrelease = asyncio.Event()\nasync def later():\n    await release.wait()\n    print('from-old-cell')\ntask = asyncio.create_task(later())\nprint('created')",
    "release.set()\nawait task\nos.write(1, b'raw-unowned\\n')\nprint('from-current-cell')",
  ];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    response(JSON.parse(await new Request(input, init).text()), codes));
  try {
    const path = join(root, "ownership.jsonl");
    const trace = new LocalTrace(path, "ownership", {});
    const session = await AgentSession.start(createModelAccess({ OPENCODE_GO_API_KEY: providerSecret }), selector,
      undefined, { cwd: root, onTrace: trace.observe });
    assert.equal(await session.run("offline background fixture"), "A");
    trace.finish();
    const rows = await records(path);
    const starts = rows.filter(row => row.type === "cell_start" && row.data.phase === "candidate");
    const delayed = rows.find(row => row.type === "runtime_event" && row.data.event.event === "stdout" && row.data.event.text === "from-old-cell");
    assert.ok(delayed.seq > starts[1].seq); // Old task actually printed during the second tool execution.
    assert.equal(delayed.data.cellId, starts[0].data.cellId);
    assert.equal(delayed.data.callId, starts[0].data.callId);
    assert.equal(delayed.data.toolCallId, starts[0].data.toolCallId);
    const unowned = rows.find(row => row.type === "runtime_event" && row.data.event.event === "stdout" && row.data.event.text.includes("raw-unowned"));
    assert.equal(unowned.data.cellId, null);
    assert.equal(unowned.data.callId, null);
    assert.equal(unowned.data.toolCallId, null);
    const currentEnd = rows.find(row => row.type === "cell_end" && row.data.cellId === starts[1].data.cellId);
    assert.equal(currentEnd.data.result.stdout, "from-current-cell\n"); // Capture behavior stays unchanged.
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an explicit logger close failure overrides a previously written completion footer", async t => {
  const root = await mkdtemp(join(tmpdir(), "harness-trace-close-"));
  const close = fs.closeSync;
  try {
    const path = join(root, "close.jsonl");
    const trace = new LocalTrace(path, "close", {});
    t.mock.method(fs, "closeSync", (fd: number) => { close(fd); throw new Error("offline-close-failure"); });
    syncBuiltinESMExports();
    assert.throws(() => trace.finish(), { message: TRACE_FAILURE_MESSAGE });
    assert.equal((await inspectTrace(path, "close", true)).status, "error");
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); await rm(root, { recursive: true, force: true }); }
});

test("trace flag is opt-in and sidecar bypasses process stdout cap without affecting native metrics", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "harness-worker-trace-"));
  const environment = { PATH: process.env.PATH, OPENCODE_GO_API_KEY: providerSecret, UNUSED_SECRET: secret };
  try {
    const baseArgs = ["--prompt", "fixture", "--input", "README.md", "--adapters", "local"];
    assert.equal((await parseArgs(baseArgs, root)).trace, undefined);
    assert.equal((await parseArgs([...baseArgs, "--trace", "local"], root)).trace, "local");
    assert.equal((await parseArgs([...baseArgs, "--trace", "off"], root)).trace, undefined);
    await assert.rejects(parseArgs([...baseArgs, "--trace", "all"], root));
    const fixture = join(root, "fetch-fixture.mjs");
    // Native local-worker unchanged; only this explicit test preload replaces transport.
    await writeFile(fixture, `const firstCode=${JSON.stringify(firstCode)};const nextCode=${JSON.stringify(nextCode)};globalThis.fetch=async(input,init)=>${response.toString()}(JSON.parse(await new Request(input,init).text()));`);
    const metrics = [], streams = [];
    for (const enabled of [false, true]) {
      const state = join(root, enabled ? "on" : "off");
      const path = join(root, "worker-trace.jsonl");
      const spec = await makeSpec("local", selector, root, state, "offline worker", environment, undefined,
        enabled ? { path, requestId: "worker-request" } : undefined);
      assert.ok(!JSON.stringify(spec.args).includes(providerSecret));
      assert.equal(Boolean(spec.env.HARNESS_TRACE_REDACTION), enabled);
      const result = await runProcess({ ...spec, args: ["--import", fixture, ...spec.args] }, 10000, undefined, 4096);
      assert.equal(result.exitCode, 0, result.stderr + result.stdout);
      assert.equal(result.truncated, false);
      const parsed = parseEvents("local", result.stdout);
      assert.equal(parsed.completed, true);
      assert.equal(parsed.invalidLines, 0);
      assert.equal(parsed.answer, "A");
      const levelEvents = result.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(e => ["agent", "call"].includes(e.type));
      assert.equal(levelEvents.length, 4);
      assert.ok(levelEvents.every(e => e.requestedThinkingLevel === "medium" && e.effectiveThinkingLevel === "high" && /medium.*unavailable/.test(e.thinkingLimitation)));
      metrics.push({ ...parsed.metrics, sessionIds: [] });
      streams.push(result.stdout);
      if (enabled) {
        assert.equal((await inspectTrace(path)).status, "complete");
        assert.ok((await stat(path)).size > Buffer.byteLength(result.stdout) * 10);
        assert.ok(!(await readFile(path, "utf8")).includes(providerSecret));
        assert.ok(!(await readFile(path, "utf8")).includes(JSON.stringify(secret).slice(1, -1)));
        assertNoSecrets(await records(path), [secret, JSON.stringify(secret).slice(1, -1), providerSecret]);
      } else await assert.rejects(stat(path), { code: "ENOENT" });
    }
    assert.deepEqual(metrics[0], metrics[1]);
    assert.equal(metrics[1]!.modelCalls, 3);
    assert.equal(metrics[1]!.toolCalls, 2);
    assert.equal(metrics[1]!.agents, 1);
    assert.deepEqual(streams.map(text => text.trim().split("\n").map(line => JSON.parse(line).type)),
      [["agent", "call", "tool", "call", "tool", "call", "result"], ["agent", "call", "tool", "call", "tool", "call", "result"]]);
    const failedSpec = await makeSpec("local", selector, root, join(root, "fail"), "fixture", environment, undefined,
      { path: root, requestId: "cannot-open-directory" });
    const failed = await runProcess(failedSpec, 5000);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stdout, /Trace persistence failed; observability incomplete/);
    assert.equal(parseEvents("local", failed.stdout).completed, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("runner gives logger failure priority over a complete footer, with native worker and offline transport", { timeout: 15_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "harness-runner-trace-io-"));
  const spawn = childProcess.spawn;
  try {
    await writeFile(join(root, "README.md"), "offline test corpus");
    const fixture = join(root, "io-fixture.mjs");
    await writeFile(fixture, `import fs from 'node:fs';import{syncBuiltinESMExports}from'node:module';
const firstCode=${JSON.stringify(firstCode)};const nextCode=${JSON.stringify(nextCode)};
globalThis.fetch=async(input,init)=>${response.toString()}(JSON.parse(await new Request(input,init).text()));
const traceFds=new Set();const originalOpen=fs.openSync;const originalClose=fs.closeSync;
fs.openSync=(path,...args)=>{const fd=originalOpen(path,...args);if(String(path).endsWith('local-trace.jsonl'))traceFds.add(fd);return fd;};
fs.closeSync=(fd)=>{originalClose(fd);if(traceFds.delete(fd))throw new Error('test-only-close-failure');};syncBuiltinESMExports();`);
    // Test launcher injection only: production local adapter still has no binary/config override.
    t.mock.method(childProcess, "spawn", (command: string, args: string[], options: any) =>
      spawn(command, args[0]?.endsWith("local-worker.ts") ? ["--import", fixture, ...args] : args, options));
    syncBuiltinESMExports();
    const output = join(root, "campaign");
    const data = await runBenchmark({ source: root, prompt: "offline test", inputs: ["README.md"], adapters: ["local"],
      runs: 1, timeoutMs: 10000, output, models: { local: selector }, trace: "local" },
    { PATH: process.env.PATH, OPENCODE_GO_API_KEY: providerSecret, TEST_SECRET: secret });
    const trial = data.trials[0]!;
    assert.equal(trial.status, "error");
    assert.equal(trial.error, TRACE_FAILURE_MESSAGE);
    assert.equal(trial.trace?.status, "error");
    assert.equal(trial.metrics.modelCalls, 3);
    const path = join(output, trial.artifacts.localTrace!);
    assert.equal((await inspectTrace(path, trial.trialId)).status, "complete"); // Proves the footer alone would be misleading.
    assert.equal(JSON.parse(await readFile(join(output, "results.json"), "utf8")).trials[0].trace.status, "error");
    assertNoSecrets(await records(path), [secret, JSON.stringify(secret).slice(1, -1), providerSecret]);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); await rm(root, { recursive: true, force: true }); }
});
