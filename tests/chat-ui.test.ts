import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import { ChatUI } from "../src/chat-ui.ts";
import { runChat } from "../src/chat.ts";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
function reply(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "stop" | "toolUse" = "toolUse") {
  const message: AssistantMessage = { role: "assistant", content, stopReason,
    api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, totalTokens: 18, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}
const cell = (code: string) => ({ type: "toolCall" as const, id: "cell", name: "python_repl", arguments: { code } });

test("projection offline : messages principal/worker, délégation/résultat/usage, sans captures ni pensée", async () => {
  let output = "", mainId: string | undefined, calls = 0, probe = false;
  const sink = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
  const controller = new AbortController();
  const ui = new ChatUI({ output: sink, terminal: false, onInterrupt: () => controller.abort() });
  const agents: Agent[] = [];
  const stream: StreamFn = (model, _context, options) => {
    if (probe) return reply(model, [{ type: "text", text: "after-close" }], "stop");
    if (options?.sessionId === mainId) {
      if (++calls === 1) return reply(model, [{ type: "text", text: "Je confie la lecture au worker." },
        cell("r = await task.run('objectif neutre exact', name='lecture')")]);
      return reply(model, [{ type: "text", text: "Résultat utile" }, cell("await task.finish(r)")]);
    }
    return reply(model, [{ type: "thinking", thinking: "PRIVATE-THOUGHT", thinkingSignature: "PRIVATE-SIGNATURE" },
      { type: "text", text: "Résultat utile" },
      cell("print('RAW-REPL-CAPTURE')\nawait task.finish(dict(status='partial',artifact={'answer':'Résultat utile'},checks=['lu'],remaining=['lacune visible']))")]);
  };
  const session = await AgentSession.start({ ...access, stream }, selector, undefined, { onTrace: ui.trace,
    onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; agents.push(agent); ui.attach(agent, id); } });
  const input = new PassThrough();
  const chat = runChat(session, { input, output: sink, diagnostics: sink, signal: controller.signal, onInterrupt: () => controller.abort(), ui });
  input.end("tester\n/exit\n");
  await chat;
  assert.match(output, /Vous\ntester/);
  assert.match(output, /Principal\nJe confie/);
  assert.match(output, /Délégation → lecture.*deepseek-v4.1-flash\nobjectif neutre exact/);
  assert.match(output, /Worker lecture · actif/);
  assert.match(output, /Worker lecture\nRésultat utile/);
  assert.match(output, /Worker lecture · Python : cellule en cours/);
  assert.match(output, /Worker lecture · résultat reçu · partial/);
  assert.match(output, /lacune visible/);
  assert.match(output, /Usage du message · entrée 30 · sortie 15 · cache lu 6 \/ écrit 3/);
  assert.doesNotMatch(output, /PRIVATE-|RAW-REPL|toolCallId|requested=|"artifact"/);
  assert.equal((output.match(/Résultat utile/g) ?? []).length, 2, "one body per role, no duplicate handoff body after toolUse text");
  const before = output;
  probe = true;
  for (const agent of agents) await agent.prompt("after-close probe");
  assert.equal(output, before, "all UI agent subscriptions were removed at close");
  const workerCell = ui.cells.list().find(row => row.agent.includes("lecture") && row.channels.includes("RAW-REPL-CAPTURE"));
  assert.ok(workerCell, "real worker cells were retained before cleanup");
  assert.equal(workerCell.closed, true);
  const mainCell = ui.cells.list().find(row => row.agent === "Principal" && row.cellId === workerCell.cellId);
  assert.ok(mainCell);
  assert.notEqual(mainCell.key, workerCell.key);
  const modelCallsBeforeRead = calls;
  ui.showCells(workerCell.number);
  assert.match(output.slice(before.length), /RAW-REPL-CAPTURE/);
  assert.match(output.slice(before.length), /copie, runtime fermé/);
  assert.equal(calls, modelCallsBeforeRead, "reading history never calls the model or the closed runtime");
});

class TestTerminal implements Terminal {
  columns = 72;
  rows = 24;
  kittyProtocolActive = false;
  output = "";
  input?: (data: string) => void;
  resize?: () => void;
  stopped = false;
  start(input: (data: string) => void, resize: () => void) { this.input = input; this.resize = resize; }
  stop() { this.stopped = true; }
  async drainInput() {}
  write(text: string) { this.output += text; }
  moveBy() {} hideCursor() {} showCursor() {} clearLine() {} clearFromCursor() {} clearScreen() {} setTitle() {} setProgress() {} setProgramStatus() {}
}

test("éditeur Pi : multiligne, historique, verrou d'envoi occupé et resize, sans transport réseau", async () => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  ui.start(selector);
  const messages = ui.messages();
  terminal.input!("première"); terminal.input!("\x1b\r"); terminal.input!("seconde"); terminal.input!("\r");
  assert.equal((await messages.next()).value, "première\nseconde");
  ui.beginTurn("première\nseconde");
  terminal.input!("brouillon"); terminal.input!("\r");
  ui.finishTurn("Réponse **Markdown** avec une phrase assez longue pour tester le retour à la ligne sur terminal étroit.");
  terminal.input!("\r");
  assert.equal((await messages.next()).value, "brouillon", "busy Enter did not submit or clear the draft");
  terminal.input!("\x1b[A"); terminal.input!("\r");
  assert.equal((await messages.next()).value, "brouillon", "previous submitted prompt can be recalled");
  terminal.columns = 34; terminal.resize!();
  await delay(30);
  const rendered = stripTerminalSequences(terminal.output);
  assert.match(rendered, /HARNESS/);
  assert.match(rendered, /Markdown/);
  ui.close();
  assert.equal(terminal.stopped, true);
  assert.equal((await messages.next()).done, true);
});

test("TTY offline : EOF natif du flux ferme l'éditeur et Python et retire ses listeners", { timeout: 3000 }, async () => {
  const input = new PassThrough(); input.resume();
  const output = new PassThrough();
  const controller = new AbortController();
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort() });
  const session = await AgentSession.start({ ...access, stream: model => reply(model, [], "stop") }, selector);
  try {
    const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui });
    input.end();
    await chat;
    assert.equal(terminal.stopped, true);
    assert.equal(session.runtime.usable, false);
    assert.equal(input.listenerCount("end"), 0);
    assert.equal(input.listenerCount("close"), 0);
  } finally { controller.abort(); await session.close(); ui.close(); }
});


test("panneau cellules busy : navigation et sortie Échap préservent le brouillon", async () => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  ui.start(selector);
  const messages = ui.messages();
  ui.beginTurn("travail");
  ui.trace({ type: "cell_start", agentId: "main", cellId: "cell-2", code: "print('OUTPUT-PANEL')" });
  terminal.input!("brouillon-protégé");
  terminal.input!("\x0f"); // Ctrl-O works during a run, while Enter stays disabled.
  terminal.input!("\r");
  ui.trace({ type: "cell_end", agentId: "main", cellId: "cell-2", result: { status: "ok", stdout: "OUTPUT-PANEL", stderr: "", result: "", truncated: false } });
  terminal.columns = 32; terminal.rows = 15; terminal.resize!();
  await delay(30);
  assert.match(stripTerminalSequences(terminal.output), /copie|Copie/);
  terminal.input!("\x1b");
  ui.finishTurn("fin");
  terminal.input!("\r");
  assert.equal((await messages.next()).value, "brouillon-protégé");
  ui.close();
});
