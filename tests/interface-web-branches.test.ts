import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { parsePatch } from "../gui/src/lib/format.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { BRANCH_DIFF_BYTES, EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop" = "toolUse") {
  const events = createAssistantMessageEventStream();
  const message = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as AssistantMessage;
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}
const cell = (id: string, code: string): AssistantMessage["content"][number] => ({ type: "toolCall", id, name: "python_repl", arguments: { code } });
const lastUser = (messages: Message[]) => { const user = messages.findLast(m => m.role === "user");
  return typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join(""); };
const finish = (value: string) => `await task.finish(dict(status='done', artifact={'value': ${value}}, checks=['essai'], remaining=[]))`;

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  send(json: string): void { this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
  ack(id: string) { return this.frames.find((frame): frame is Extract<EngineMessage, { type: "ack" }> => frame.type === "ack" && frame.id === id); }
}
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
async function until(check: () => boolean): Promise<void> { for (let tries = 0; !check(); tries++) { if (tries > 3000) throw new Error("Attente dépassée."); await tick(); } }

test("l'interface intègre une branche et en abandonne une autre pendant le tour", { timeout: 60000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-branches-"));
  const logs = mkdtempSync(join(tmpdir(), "octave-branches-journal-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(root, "base.txt"), "départ\n");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base");
  const log = new SessionLog({ root: logs, mode: "chat", model: selector, environment: {} });
  let turns = 0;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const request = lastUser(context.messages);
    if (request === "parent") {
      if (++turns === 1) return response(model, [cell("parent", `from pathlib import Path
import asyncio
a = await task.fork("a", workspace="isolated")
b = await task.fork("b", workspace="isolated")
c = await task.fork("c", workspace="isolated")
assert (await task.wait(a)).status == "done" and (await task.wait(b)).status == "done"
Path("pret").write_text("oui")
while not Path("feu-vert").exists():
    await asyncio.sleep(0.02)
await task.wait(c)
messages = []
for branche in (a, b):
    try:
        await task.merge(branche)
    except Exception as exc:
        messages.append(str(exc))
${finish("messages")}`)]);
      return response(model, [{ type: "text", text: JSON.stringify(context.messages.at(-1)?.content) }], "stop");
    }
    if (context.messages.at(-1)?.role === "toolResult") return response(model, [{ type: "text", text: "fin" }], "stop");
    const branch = request === "a" ? `Path("base.txt").write_text("départ\\nbranche a\\n")\nPath("ajout.txt").write_text("contenu-" + "du-diff\\n")`
      : request === "b" ? `Path("base.txt").write_text("branche b\\n")`
      : `import asyncio\nwhile not Path(${JSON.stringify(join(root, "libere"))}).exists():\n    await asyncio.sleep(0.02)`;
    return response(model, [cell("work", `from pathlib import Path\n${branch}\n${finish("1")}`)]);
  } }, selector, undefined, { cwd: root, resourceDiscovery: "none", onAgent: log.onAgent, onTrace: log.onTrace });
  t.after(async () => {
    try { await session.close(); log.finish("finished"); }
    finally { rmSync(root, { recursive: true, force: true }); rmSync(logs, { recursive: true, force: true }); }
  });

  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  const peer = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "branches", id: "x" }));
  assert.deepEqual(peer.ack("x"), { type: "ack", id: "x", ok: false, reason: "Branches indisponibles sur ce moteur." });
  hub.bindBranches(session);

  const turn = session.runTurn("parent");
  await until(() => existsSync(join(root, "pret")));
  hub.handle(peer, JSON.stringify({ type: "branches", id: "l" }));
  const listed = peer.frames.find((frame): frame is Extract<EngineMessage, { type: "branches" }> => frame.type === "branches")!;
  assert.deepEqual(listed.branches.map(({ running, status }) => ({ running, status })),
    [{ running: false, status: "done" }, { running: false, status: "done" }, { running: true, status: "running" }]);
  const [a, b, c] = listed.branches.map(branch => branch.id);
  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "c1", agentId: c, action: "merge" }));
  await until(() => peer.ack("c1") !== undefined);
  assert.deepEqual(peer.ack("c1"), { type: "ack", id: "c1", ok: false, reason: "La branche travaille encore : attendez sa remise." });

  hub.handle(peer, JSON.stringify({ type: "branch_diff", id: "d", agentId: a }));
  await until(() => peer.ack("d") !== undefined);
  const diff = peer.frames.find((frame): frame is Extract<EngineMessage, { type: "branch_diff" }> => frame.type === "branch_diff")!;
  assert.equal(diff.truncated, false);
  assert.deepEqual(parsePatch(diff.patch).map(({ path, added, removed }) => ({ path, added, removed })),
    [{ path: "ajout.txt", added: 1, removed: 0 }, { path: "base.txt", added: 1, removed: 0 }]);

  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "m", agentId: a, action: "merge" }));
  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "k", agentId: b, action: "merge" }));
  await until(() => peer.ack("m") !== undefined && peer.ack("k") !== undefined);
  assert.equal(peer.ack("m")?.ok, true, JSON.stringify(peer.ack("m")));
  const conflict = peer.ack("k");
  assert.ok(conflict && !conflict.ok);
  assert.match(conflict.reason, /Conflit de fusion/, "le conflit refuse la seconde");
  assert.ok(session.branches().some(branch => branch.id === b), "la branche en conflit est gardée");
  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "r", agentId: b, action: "discard" }));
  await until(() => peer.ack("r") !== undefined);
  assert.equal(peer.ack("r")?.ok, true);
  writeFileSync(join(root, "libere"), "");
  await until(() => session.branches().some(branch => branch.id === c && !branch.running));
  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "c2", agentId: c, action: "discard" }));
  await until(() => peer.ack("c2") !== undefined);
  assert.equal(peer.ack("c2")?.ok, true, "une fois la remise faite, la branche se règle");
  assert.equal(readFileSync(join(root, "base.txt"), "utf8"), "départ\nbranche a\n");
  assert.equal(readFileSync(join(root, "ajout.txt"), "utf8"), "contenu-du-diff\n");
  assert.deepEqual(session.branches(), []);
  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "n", agentId: a, action: "merge" }));
  await until(() => peer.ack("n") !== undefined);
  assert.deepEqual(peer.ack("n"), { type: "ack", id: "n", ok: false, reason: "Branche isolée indisponible." });

  writeFileSync(join(root, "feu-vert"), "");
  await turn;
  assert.deepEqual((session.result?.artifact as { value: string[] }).value,
    ["Branche déjà intégrée au projet depuis l’interface.", "Branche déjà abandonnée depuis l’interface."]);
  const journal = readFileSync(log.path, "utf8");
  const settled = journal.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(event => event.type === "branch_settled");
  assert.deepEqual(settled.map(event => [event.agentId, event.data.action, event.data.source]), [[a, "merge", "interface"], [b, "discard", "interface"], [c, "discard", "interface"]]);
  // Le code des cellules est journalisé en extrait ; le texte assemblé n'apparaît que dans le fichier et le diff.
  assert.ok(diff.patch.includes("contenu-du-diff") && !journal.includes("contenu-du-diff"), "le journal ne garde pas le contenu du diff");
});

test("le moteur masque puis coupe le diff d'une branche", async () => {
  const secret = "cle-secrete-de-test-0123456789abcdef";
  const logs = mkdtempSync(join(tmpdir(), "octave-branches-masque-"));
  try {
    const log = new SessionLog({ root: logs, mode: "chat", model: selector, environment: {}, secrets: [secret] });
    // Le secret commence juste avant la limite d'envoi : une coupe avant le masque en laisserait sortir le début.
    const patch = "diff --git a/gros.txt b/gros.txt\n@@ -0,0 +1 @@\n+" + "é".repeat((BRANCH_DIFF_BYTES - 60) / 2) + secret + "x".repeat(4096) + "\n";
    const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log, { maxBufferedBytes: 1024 * 1024 });
    hub.bindBranches({ branches: () => [], branchDiff: async () => patch, settleBranch: async () => {} });
    let buffered = 0;
    const peer = new Peer();
    peer.buffered = () => buffered;
    const send = peer.send.bind(peer);
    peer.send = json => { buffered += Buffer.byteLength(json); send(json); };
    hub.attach(peer);
    buffered = 0;
    hub.handle(peer, JSON.stringify({ type: "branch_diff", id: "g", agentId: "child:1" }));
    await until(() => peer.ack("g") !== undefined);
    const frame = peer.frames.find((item): item is Extract<EngineMessage, { type: "branch_diff" }> => item.type === "branch_diff")!;
    assert.equal(frame.truncated, true);
    assert.ok(Buffer.byteLength(frame.patch) <= BRANCH_DIFF_BYTES);
    assert.ok(!frame.patch.includes(secret.slice(0, 8)), "aucune partie du secret");
    assert.ok(frame.patch.includes("[REDACTED]".slice(0, 4)) || frame.patch.endsWith("é"), "la coupe tombe dans le masque ou avant lui");
    assert.deepEqual(peer.ack("g"), { type: "ack", id: "g", ok: true }, "la connexion reste ouverte");
    log.finish("finished");
  } finally { rmSync(logs, { recursive: true, force: true }); }
});

test("la page découpe le diff d'une branche en fichiers", () => {
  const patch = [
    "diff --git a/src/a.py b/src/a.py", "index 1..2 100644", "--- a/src/a.py", "+++ b/src/a.py", "@@ -1,3 +1,3 @@", " def f():", "-    return 1", "+    return 2", "+# fin",
    "diff --git a/neuf.txt b/neuf.txt", "new file mode 100644", "--- /dev/null", "+++ b/neuf.txt", "@@ -0,0 +1 @@", "+bonjour",
    "diff --git a/logo.png b/logo.png", "new file mode 100644", "GIT binary patch", "literal 3", "Kc${N", "",
    'diff --git "a/r\\303\\251sum\\303\\251.md" "b/r\\303\\251sum\\303\\251.md"', "index 1..2 100644", '--- "a/r\\303\\251sum\\303\\251.md"', '+++ "b/r\\303\\251sum\\303\\251.md"',
    "@@ -1 +1 @@", "-avant", "\\ No newline at end of file", "+après",
    "diff --git a/a b/c.txt b/a b/c.txt", "old mode 100644", "new mode 100755",
  ].join("\n");
  const files = parsePatch(patch);
  assert.deepEqual(files.map(({ path, added, removed, binary }) => ({ path, added, removed, binary })), [
    { path: "src/a.py", added: 2, removed: 1, binary: false },
    { path: "neuf.txt", added: 1, removed: 0, binary: false },
    { path: "logo.png", added: 0, removed: 0, binary: true },
    { path: "résumé.md", added: 1, removed: 1, binary: false },
    { path: "a b/c.txt", added: 0, removed: 0, binary: false }]);
  assert.deepEqual(files[0]!.lines.map(line => line.kind), ["hunk", "context", "remove", "add", "add"]);
  const state = initialState();
  reduce(state, parseFrame(JSON.stringify({ type: "branches", request: "1", branches: [{ id: "child:1", name: "a", running: false, status: "done" }, { id: 4 }] }))!);
  assert.deepEqual(state.branches?.map(branch => branch.id), ["child:1"]);
  reduce(state, parseFrame(JSON.stringify({ type: "branch_diff", request: "2", agentId: "child:1", patch, truncated: false }))!);
  assert.equal(state.diff?.agentId, "child:1");
  reduce(state, parseFrame(JSON.stringify({ type: "branches", request: "3", branches: [] }))!);
  assert.equal(state.diff, undefined, "le diff d'une branche réglée est oublié");
  assert.equal(parseFrame(JSON.stringify({ type: "branch_diff", request: "4", agentId: "child:1", patch: 3, truncated: false })), undefined);
});
