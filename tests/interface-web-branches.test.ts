import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { parsePatch } from "../gui/src/format.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { EngineHub } from "../src/engine/hub.ts";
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
assert (await task.wait(a)).status == "done" and (await task.wait(b)).status == "done"
Path("pret").write_text("oui")
while not Path("feu-vert").exists():
    await asyncio.sleep(0.02)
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
    const branch = request === "a" ? `Path("base.txt").write_text("départ\\nbranche a\\n")\nPath("ajout.txt").write_text("contenu-" + "du-diff\\n")` : `Path("base.txt").write_text("branche b\\n")`;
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
    [{ running: false, status: "done" }, { running: false, status: "done" }]);
  const [a, b] = listed.branches.map(branch => branch.id);

  hub.handle(peer, JSON.stringify({ type: "branch_diff", id: "d", agentId: a }));
  await until(() => peer.ack("d") !== undefined);
  const diff = peer.frames.find((frame): frame is Extract<EngineMessage, { type: "branch_diff" }> => frame.type === "branch_diff")!;
  assert.equal(diff.truncated, false);
  assert.deepEqual(parsePatch(diff.patch).map(({ path, added, removed }) => ({ path, added, removed })),
    [{ path: "ajout.txt", added: 1, removed: 0 }, { path: "base.txt", added: 1, removed: 0 }]);

  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "m", agentId: a, action: "merge" }));
  hub.handle(peer, JSON.stringify({ type: "branch_settle", id: "r", agentId: b, action: "discard" }));
  await until(() => peer.ack("m") !== undefined && peer.ack("r") !== undefined);
  assert.deepEqual([peer.ack("m")?.ok, peer.ack("r")?.ok], [true, true], JSON.stringify([peer.ack("m"), peer.ack("r")]));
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
  assert.deepEqual(settled.map(event => [event.agentId, event.data.action, event.data.source]), [[a, "merge", "interface"], [b, "discard", "interface"]]);
  // Le code des cellules est journalisé en extrait ; le texte assemblé n'apparaît que dans le fichier et le diff.
  assert.ok(diff.patch.includes("contenu-du-diff") && !journal.includes("contenu-du-diff"), "le journal ne garde pas le contenu du diff");
});

test("la page découpe le diff d'une branche en fichiers", () => {
  const patch = [
    "diff --git a/src/a.py b/src/a.py", "index 1..2 100644", "--- a/src/a.py", "+++ b/src/a.py", "@@ -1,3 +1,3 @@", " def f():", "-    return 1", "+    return 2", "+# fin",
    "diff --git a/neuf.txt b/neuf.txt", "new file mode 100644", "--- /dev/null", "+++ b/neuf.txt", "@@ -0,0 +1 @@", "+bonjour",
    "diff --git a/logo.png b/logo.png", "new file mode 100644", "GIT binary patch", "literal 3", "Kc${N", "",
  ].join("\n");
  const files = parsePatch(patch);
  assert.deepEqual(files.map(({ path, added, removed, binary }) => ({ path, added, removed, binary })), [
    { path: "src/a.py", added: 2, removed: 1, binary: false },
    { path: "neuf.txt", added: 1, removed: 0, binary: false },
    { path: "logo.png", added: 0, removed: 0, binary: true }]);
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
