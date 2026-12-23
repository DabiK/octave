import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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


test("archive sur disque : la mémoire ne garde pas les contenus, la liste les relit", () => {
  const directory = mkdtempSync(join(tmpdir(), "archive-memoire-"));
  // Un processus neuf, avec ramasse-miettes explicite : 8 Mo archivés, mesurés sans le bruit des autres tests.
  const script = `
    import { Archive } from ${JSON.stringify(new URL("../src/compaction/archive.ts", import.meta.url).href)};
    const archive = new Archive(process.argv[1]);
    archive.append("message", { text: "amorce" });
    const used = () => { gc(); gc(); const memory = process.memoryUsage(); return memory.heapUsed + memory.external; };
    const before = used();
    for (let i = 0; i < 80; i++) archive.append("message", { text: String(i).padStart(6, "0").repeat(16_667) });
    const retained = used() - before;
    const rows = archive.list();
    console.log(JSON.stringify({ retained, count: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) }));`;
  try {
    const run = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script, join(directory, "archive")], { encoding: "utf8", timeout: 30_000 });
    assert.equal(run.status, 0, run.stderr);
    const { retained, count, bytes } = JSON.parse(run.stdout) as { retained: number; count: number; bytes: number };
    assert.equal(count, 81);
    assert.ok(bytes > 8_000_000);
    assert.ok(retained < bytes / 4, `${retained} octets gardés pour ${bytes} archivés`);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("liste de l'archive : ordre, écriture échouée, contenu altéré et copie unique sans dossier", () => {
  const directory = mkdtempSync(join(tmpdir(), "archive-liste-"));
  try {
    const archive = new Archive(directory), memory = new Archive();
    const first = archive.append("message", { text: "un" });
    const immutable = archive.immutable;
    archive.immutable = () => { throw new Error("disque plein"); };
    assert.throws(() => archive.append("message", { text: "perdu" }), /disque plein/);
    archive.immutable = immutable;
    const last = archive.append("summary", { text: "trois" });
    // L'échec laisse un trou dans la numérotation, pas une entrée illisible dans la liste.
    assert.deepEqual(archive.list().map(row => [row.id, row.kind, row.payload]), [[first.id, "message", { text: "un" }], [last.id, "summary", { text: "trois" }]]);
    assert.deepEqual(archive.list(), [first, last].map(ref => archive.read(ref)));
    assert.match(JSON.stringify(archive.list()), /trois/, "le contenu est une propriété ordinaire de chaque ligne");
    const path = join(directory, "records/1.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"un"', '"faux"'));
    assert.throws(() => archive.list(), /Source digest mismatch/);
    const kept = memory.append("message", { text: "seule copie" });
    assert.deepEqual(memory.list().map(row => row.payload), [{ text: "seule copie" }]);
    assert.deepEqual(memory.read(kept).payload, { text: "seule copie" });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
