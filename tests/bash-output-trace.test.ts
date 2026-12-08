import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import type { RuntimeEvent } from "../src/python-runtime.ts";
import { inspectTrace, LocalTrace, TRACE_LIMITS } from "../tools/bench/local-trace.ts";

const mime = "application/vnd.harness.command-result+json";
interface Capture {
  command_id: string; command: string; command_truncated: boolean;
  exit_code: number; duration: number; output: string; output_chars: number;
  capture_policy: string; upstream_omitted: string;
  output_offset?: number; output_next?: number | null; output_redacted_chars?: number;
}
interface Row { type: string; data: { event?: RuntimeEvent; agentId?: string; cellId?: string; callId?: string; toolCallId?: string } }
function capture(row: Row): Capture | undefined {
  const event = row.data.event;
  return row.type === "runtime_event" && event?.event === "display" ? event.data[mime] as Capture | undefined : undefined;
}
function cell(model: Model<Api>, code: string, id: string) {
  const message: AssistantMessage = {
    role: "assistant", content: [{ type: "toolCall", id, name: "python_repl", arguments: { code } }],
    stopReason: "toolUse", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: "toolUse", message }); stream.end(); });
  return stream;
}

test("bash affecté sans print : sortie courte/longue archivée et expurgée, absente des outils et entrées modèle", {
  skip: process.platform === "win32", timeout: 20_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-bash-trace-"));
  const path = join(directory, "trace.jsonl");
  const input = join(directory, "output.txt");
  const head = "ONLY_COMMAND_STDOUT_HEAD_83d01🙂", tail = "ONLY_COMMAND_STDOUT_TAIL_6fb42é";
  const secret = "test-secret-crossing-output-page-boundary";
  const trace = new LocalTrace(path, "bash-output-fixture", { TEST_SECRET: secret });
  const contexts: string[] = [], toolResults: string[] = [], raw: Capture[] = [];
  let calls = 0;
  const access = createModelAccess({ OPENAI_API_KEY: "test-only-not-a-credential" });
  // The secret straddles the 64 Ki UTF-16 boundary before host paging. NULs
  // exercise worst-case JSON escaping and vendor capture omissions (>2 MiB).
  await writeFile(input, head + "x".repeat(65_530 - head.length) + secret + "\0".repeat(2_300_000) + tail);
  const command = `cat '${input}'; exit 7`;
  const session = await AgentSession.start({ ...access, stream: (model, context) => {
    contexts.push(JSON.stringify(context));
    calls++;
    assert.ok(calls <= 2, "aucun tour technique ajouté");
    return cell(model, calls === 1 ? `r = await bash(${JSON.stringify(command)})` :
      `assert r.exit_code == 7\ns = await bash('printf short-result; exit 3')\nassert s.exit_code == 3\nawait task.finish(dict(status='done', artifact='checked', checks=[], remaining=[]))`, `bash-${calls}`);
  } }, "openai/gpt-4.1-mini", undefined, {
    cwd: directory, maxModelCalls: 2,
    onTrace: event => {
      trace.observe(event);
      const value = capture({ type: event.type, data: event as Row["data"] });
      if (value) raw.push(value);
    },
    onAgent: agent => { agent.subscribe(event => {
      if (event.type === "tool_execution_end") toolResults.push(JSON.stringify(event.result));
    }); },
  });
  try {
    assert.equal(JSON.parse(await session.run("vérification technique locale")).status, "done");
    assert.equal(calls, 2);
    assert.equal(raw.length, 2);
    assert.ok(raw[0]!.output.startsWith(head) && raw[0]!.output.endsWith(tail));
    assert.match(raw[0]!.output, /bytes dropped/);
    assert.ok(raw[0]!.output.length < 2_100_000);
    assert.ok(raw[0]!.output.includes(secret));
    for (const text of [...contexts, ...toolResults]) for (const hidden of [head, tail, secret])
      assert.equal(text.includes(hidden), false,
        "la sortie non imprimée ne doit pas entrer dans le contexte/outils");
    for (const text of toolResults) assert.equal(text.includes("short-result"), false);
    assert.equal(trace.finish().status, "complete");
    assert.equal((await inspectTrace(path)).status, "complete");
    // The session has closed its kernel before re-reading the durable sidecar.
    assert.equal(session.runtime.usable, false);
    const text = await readFile(path, "utf8");
    assert.ok(!text.includes(secret));
    const rows: Row[] = text.trim().split("\n").map(line => JSON.parse(line));
    const pages = rows.filter(row => capture(row)?.command_id === raw[0]!.command_id);
    assert.ok(pages.length > 1, "l'événement long excède la limite de frame de trace");
    const parts = pages.map(row => capture(row)!);
    assert.equal(parts.map(part => part.output).join(""), raw[0]!.output.replaceAll(secret, "[REDACTED]"));
    let offset = 0;
    for (const [i, row] of pages.entries()) {
      const part = parts[i]!;
      assert.equal(part.output_offset, offset);
      offset += part.output.length;
      assert.equal(part.output_next, i === pages.length - 1 ? null : offset);
      assert.equal(part.output_redacted_chars, parts[0]!.output_redacted_chars);
      assert.equal(part.command, command);
      assert.equal(part.exit_code, 7);
      assert.equal(typeof part.duration, "number");
      assert.equal(row.data.agentId, "main");
      assert.ok(row.data.cellId && row.data.callId && row.data.toolCallId);
      assert.ok(Buffer.byteLength(JSON.stringify(row.data)) <= TRACE_LIMITS.eventBytes);
    }
    const short = rows.map(capture).find(value => value?.command_id === raw[1]!.command_id);
    assert.equal(short?.output, "short-result");
    assert.equal(short?.exit_code, 3);
    assert.match(parts[0]!.capture_policy, /dropped bytes marked inline/);
    assert.equal(parts[0]!.upstream_omitted, "unknown");
  } finally {
    await session.close(); trace.finish();
    await rm(directory, { recursive: true, force: true });
  }
});

test("trace : sortie vide et métadonnées trop grandes signalent une omission ; limites inchangées", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-bash-trace-limit-"));
  const trace = new LocalTrace(join(directory, "trace.jsonl"), "small-cap", {}, { bytes: 8192, eventBytes: 512 });
  try {
    trace.observe({ type: "runtime_event", event: { event: "display", id: "cell-1", data: {
      [mime]: { command: "x".repeat(1000), output: "" },
    } } });
    const summary = trace.finish();
    assert.equal(summary.status, "incomplete");
    assert.ok(summary.omittedEvents > 0);
    assert.deepEqual(TRACE_LIMITS, { bytes: 64 * 1024 * 1024, eventBytes: 2 * 1024 * 1024 });
  } finally { trace.finish(); await rm(directory, { recursive: true, force: true }); }
});
