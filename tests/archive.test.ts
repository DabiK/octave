import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { Archive } from "../src/compaction/archive.ts";
import type { SourceRef } from "../src/compaction/archive.ts";
import { messageGroups } from "../src/compaction/context.ts";

function assistant(id: string): AgentMessage {
  return { role: "assistant", content: [{ type: "toolCall", id, name: "python_repl", arguments: { code: "print('source')" } }],
    api: "openai-responses", provider: "openai", model: "test", stopReason: "toolUse", timestamp: 1,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
const result = (id: string, value: string): AgentMessage => ({ role: "toolResult", toolCallId: id, toolName: "python_repl", content: [{ type: "text", text: value }], isError: false, timestamp: 1 });

test("credentials/pensées/headers/env expurgés avant disque ; omissions déclarées", () => {
  const directory = mkdtempSync(join(tmpdir(), "memory-redact-"));
  try {
    const archive = new Archive(directory, ["exact-private-value"]);
    const ref = archive.append("test", { headers: { authorization: "secret-header" }, env: { KEY: "secret-env" }, apiKey: "secret-key",
      content: [{ type: "thinking", thinking: "secret-thought" }, { type: "text", text: "hello exact-private-value Bearer abcd1234 api_key=foo123" }], signature: "private-signature" });
    const record = archive.read(ref);
    const bytes = readFileSync(join(directory, "records/1.json"), "utf8");
    for (const secret of ["exact-private-value", "secret-header", "secret-env", "secret-key", "secret-thought", "private-signature", "abcd1234", "foo123"]) assert.ok(!bytes.includes(secret), secret);
    assert.ok(record.losses.length > 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("groupes multi-outils indivisibles : groupe ouvert, orphelin et doublon refusés", () => {
  const first = assistant("one");
  assert.equal(first.role, "assistant");
  if (first.role !== "assistant") throw new Error();
  first.content.push({ type: "toolCall", id: "two", name: "python_repl", arguments: { code: "2" } });
  let seq = 0;
  const ref = (): SourceRef => ({ id: String(++seq), digest: "0".repeat(64) });
  assert.equal(messageGroups([first, result("one", "1")], ref)[0]?.closed, false);
  const complete = messageGroups([first, result("one", "1"), result("two", "2")], ref);
  assert.equal(complete.length, 1); assert.equal(complete[0]?.closed, true); assert.equal(complete[0]?.sources.length, 3);
  assert.equal(messageGroups([first, result("one", "1"), result("one", "1")], ref)[0]?.closed, false);
  assert.equal(messageGroups([result("orphan", "x")], ref)[0]?.closed, false);
});

