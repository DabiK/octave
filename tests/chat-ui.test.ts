import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import { ChatUI, type ChatAgentEvent } from "../src/chat-ui.ts";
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
  assert.match(output, /Tour · 54 tokens · dont 18 pour les sous-agents/);
  assert.match(output, /Session · 54 tokens · dont 18 pour les sous-agents/);
  assert.match(output, /Entrée 39 \(hors cache 30 · cache lu 6 · écrit 3\) · sortie 15/);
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

test("TUI /login : interaction host, saisie OAuth éphémère, annulation locale et session encore utilisable", { timeout: 5000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const controller = new AbortController();
  const url = `https://example.invalid/offline-login?state=${"a".repeat(260)}&challenge=test`;
  const opened: string[] = [], copied: string[] = [];
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort(),
    openLoginUrl: async url => { opened.push(url); }, copyLoginUrl: async url => { copied.push(url); } });
  let ready!: () => void, finished!: () => void, response = "", attempts = 0;
  let promptReady = new Promise<void>(resolve => { ready = resolve; });
  let loginFinished = new Promise<void>(resolve => { finished = resolve; });
  const modelAccess = { ...access, async login(_provider: string, interaction: import("@earendil-works/pi-ai").AuthInteraction) {
    attempts++;
    interaction.notify({ type: "auth_url", url });
    const pending = interaction.prompt({ type: "manual_code", message: "Retour OAuth de test" });
    ready();
    try { response = await pending; }
    finally { finished(); }
  } };
  let calls = 0;
  const session = await AgentSession.start({ ...access, stream: model => { calls++; return reply(model, [], "stop"); } }, selector, undefined, { onTrace: ui.trace,
    onAgent(agent, id, runtime) { ui.attach(agent, id, runtime); } });
  t.after(async () => { controller.abort(); input.end(); ui.close(); await session.close(); });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui, modelAccess });
  chat.catch(() => {});
  terminal.input!("/login openai"); terminal.input!("\r");
  await promptReady;
  terminal.input!("\x0f"); // Ctrl+O
  terminal.input!("\x19"); // Ctrl+Y
  await delay(30);
  assert.deepEqual(opened, [url]);
  assert.deepEqual(copied, [url]);
  assert.doesNotMatch(ui.screenLines().join("\n"), /offline-login\?state=/);
  click(ui, terminal, "Copier (Ctrl+Y)");
  assert.deepEqual(copied, [url, url], "le clic copie aussi le lien entier");
  terminal.input!("CALLBACK-PRIVATE-URL"); terminal.input!("\r");
  await loginFinished; await delay(30);
  assert.equal(response, "CALLBACK-PRIVATE-URL");
  assert.doesNotMatch(ui.screenLines().join("\n"), /CALLBACK-PRIVATE-URL/);
  terminal.input!("\x1b[A"); await delay(30);
  assert.match(ui.screenLines().join("\n"), /\/login openai/);
  assert.doesNotMatch(ui.screenLines().join("\n"), /CALLBACK-PRIVATE-URL/, "callback not stored in input history");
  terminal.input!("\x1b");
  promptReady = new Promise(resolve => { ready = resolve; });
  loginFinished = new Promise(resolve => { finished = resolve; });
  terminal.input!("\r"); await promptReady;
  terminal.input!("\x1b");
  await loginFinished; await delay(30);
  assert.equal(controller.signal.aborted, false, "Escape cancels login without quitting the chat");
  terminal.input!("/effort low"); terminal.input!("\r"); await delay(30);
  assert.equal(session.thinking.requestedThinkingLevel, "low");
  assert.match(ui.screenLines().join("\n"), /effort low/);
  input.end(); await chat;
  assert.equal(attempts, 2); assert.equal(calls, 0); assert.equal(session.runtime.usable, false);
});

test("TUI /model : filtre, flèche bas, sélection et retour au chat", { timeout: 5000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const controller = new AbortController();
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort() });
  const models = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only" });
  const choices = [models.resolve("openai/gpt-6.2-sol"), models.resolve("openai/gpt-6.2-astra")];
  const session = await AgentSession.start(models, selector);
  t.after(async () => { controller.abort(); input.end(); ui.close(); await session.close(); });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal,
    onInterrupt: () => controller.abort(), ui, modelAccess: { ...models, list: () => choices } });
  chat.catch(() => {});
  terminal.input!("/model"); terminal.input!("\r"); await delay(30);
  terminal.input!("gpt-6.2"); terminal.input!("\x1b[B"); terminal.input!("\r"); await delay(30);
  assert.equal(session.agent.state.model.id, "gpt-6.2-astra");
  assert.match(ui.screenLines().join("\n"), /OCTAVE · openai\/gpt-6.2-astra/);
  terminal.input!("/model"); terminal.input!("\r"); await delay(30);
  terminal.input!("\x1b"); terminal.input!("/effort low"); terminal.input!("\r"); await delay(30);
  assert.equal(session.thinking.requestedThinkingLevel, "low");
  input.end(); await chat;
});

test("TUI OAuth : callback navigateur et EOF annulent la saisie en attente et restaurent le brouillon", async () => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  ui.start(selector);
  terminal.input!("brouillon conservé");
  const flow = new AbortController(), callback = new AbortController();
  ui.beginLogin(() => flow.abort());
  const pending = ui.promptLogin({ type: "manual_code", message: "Attente du navigateur", signal: callback.signal }, flow.signal);
  const cancelled = assert.rejects(pending, /Connexion annulée/);
  callback.abort(); await cancelled; ui.endLogin();
  await delay(30);
  assert.match(ui.screenLines().join("\n"), /brouillon conservé/);
  const nextFlow = new AbortController();
  ui.beginLogin(() => nextFlow.abort());
  const next = ui.promptLogin({ type: "select", message: "Méthode", options: [{ id: "browser", label: "Navigateur" }] }, nextFlow.signal);
  const eof = assert.rejects(next, /Connexion annulée/);
  ui.endInput(); await eof; ui.endLogin(); ui.close();
  assert.equal(nextFlow.signal.aborted, true);
});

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
  assert.match(rendered, /OCTAVE/);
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

const screen = (ui: ChatUI) => ui.screenLines().map(stripTerminalSequences).join("\n");
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail("État attendu absent après 5 secondes");
}
function click(ui: ChatUI, terminal: TestTerminal, text: string): void {
  const rows = ui.screenLines().map(stripTerminalSequences), y = rows.findIndex(row => row.includes(text));
  assert.ok(y >= 0, `Cible visible : ${text}`);
  const x = visibleWidth(rows[y]!.slice(0, rows[y]!.indexOf(text)));
  terminal.input!(`\x1b[<0;${x + 1};${y + 1}M`); terminal.input!(`\x1b[<0;${x + 1};${y + 1}m`);
}

test("commandes locales busy : saisie caractère par caractère avec complétion native", async () => {
  const terminal = new TestTerminal(); terminal.columns = 80; terminal.rows = 24;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  try {
    ui.start(selector); ui.beginTurn("recherche longue");
    ui.trace({ type: "cell_start", agentId: "main", cellId: "cell-busy", code: "print('busy')" });
    for (const command of ["/cells", "/vars"]) {
      terminal.input!("\x1b");
      for (const char of command) { terminal.input!(char); await delay(15); }
      terminal.input!("\r");
      await until(() => screen(ui).includes(command === "/cells" ? "CELLULES" : "VARIABLES"));
    }
  } finally { ui.close(); }
});

test("molette : fil et zone de saisie pendant le travail", async () => {
  const terminal = new TestTerminal(); terminal.columns = 80; terminal.rows = 24;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  try {
    ui.start(selector); ui.beginTurn("travail");
    ui.note(Array.from({ length: 100 }, (_, i) => `wheel-row-${i}`).join("\n"));
    await until(() => screen(ui).includes("wheel-row-99"));
    const first = () => ui.screenLines().map(stripTerminalSequences).find(s => s.includes("wheel-row-"))!;
    const before = first();
    terminal.input!("\x1b[<64;30;7M");
    await until(() => first() !== before);
    const afterText = first();
    const rows = ui.screenLines().map(stripTerminalSequences), border = rows.findIndex(s => s.includes("Message au Principal"));
    terminal.input!(`\x1b[<64;30;${border + 3}M`);
    await until(() => first() !== afterText);
    terminal.input!("\x1b[B");
    await until(() => screen(ui).includes("←→ changer d’agent"));
    const beforePage = first(); terminal.input!("\x1b[5~");
    await until(() => first() !== beforePage);
    terminal.input!("\x1b[A");
    ui.trace({ type: "cell_start", agentId: "main", cellId: "cell-scroll", code: Array.from({ length: 60 }, (_, i) => `inspect-row-${i}`).join("\n") });
    ui.showCells(); await until(() => screen(ui).includes("inspect-row-0"));
    const pane = ui.screenLines().map(stripTerminalSequences), y = pane.findIndex(s => s.includes("inspect-row-0"));
    terminal.input!(`\x1b[<65;30;${y + 1}M`);
    await until(() => !screen(ui).includes("inspect-row-0"));
  } finally { ui.close(); }
});

test("workspace : chargement animé sans contenu privé, onglets bas et brouillons par agent", async () => {
  const terminal = new TestTerminal(); terminal.columns = 116; terminal.rows = 34;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  try {
    ui.start(selector);
    ui.trace({ type: "model_input", agentId: "main", context: "PRIVATE-CONTEXT" });
    await until(() => screen(ui).includes("Réflexion en cours"));
    const before = screen(ui).split("\n")[1]; await delay(150);
    assert.notEqual(screen(ui).split("\n")[1], before, "spinner moves without new model events");
    assert.doesNotMatch(terminal.output, /PRIVATE-CONTEXT/);
    ui.trace({ type: "child_admitted", agentId: "child:1", name: "calcul", model: selector, objective: "MISSION-CALCUL" });
    ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
    terminal.input!("brouillon principal"); terminal.input!("\x1b[B"); terminal.input!("\x1b[C"); terminal.input!("\x1b[A");
    await until(() => screen(ui).includes("MISSION-CALCUL"));
    terminal.input!("brouillon worker"); terminal.input!("\x1b[B"); terminal.input!("\x1b[D"); terminal.input!("\x1b[A");
    await until(() => screen(ui).includes("brouillon principal"));
    terminal.input!("\x15"); terminal.input!("ligne1"); terminal.input!("\x1b\r"); terminal.input!("ligne2"); terminal.input!("\x01"); terminal.input!("\x1b[A"); terminal.input!("\x1b[B");
    await delay(20); assert.doesNotMatch(screen(ui), /←→ changer d’agent/);
    terminal.input!("\x1b[B"); await until(() => screen(ui).includes("←→ changer d’agent"));
    terminal.input!("\x1b[A"); terminal.input!("\r"); terminal.input!("x".repeat(89)); terminal.input!("\x1b[B");
    await until(() => screen(ui).includes("←→ changer d’agent"));
    terminal.input!("\x1b[A");
    ui.note(Array.from({ length: 80 }, (_, i) => `history-row-${i}`).join("\n"));
    await until(() => screen(ui).includes("history-row-79"));
    terminal.input!("\x1b[5~"); await delay(30);
    const reading = () => ui.screenLines().slice(2, 8).map(stripTerminalSequences).map(s => s.slice(25));
    const position = reading();
    ui.note(Array.from({ length: 20 }, (_, i) => `new-event-${i}`).join("\n")); await delay(30);
    assert.deepEqual(reading(), position, "new agent output must not move a scrolled reading position");
    terminal.input!("\x1b[6~"); await delay(30);
    const first = Number(position[0]!.match(/history-row-(\d+)/)![1]);
    assert.match(reading()[0]!, new RegExp(`history-row-${first + 10}\\b`), "PageDown advances one page after incoming output");
    assert.ok(ui.screenLines().every(row => visibleWidth(row) <= terminal.columns));
  } finally { ui.close(); }
});

test("workspace réel : principal/worker, clic cellules, /vars navigable, erreurs récupérables", { timeout: 20000 }, async () => {
  const terminal = new TestTerminal(); terminal.columns = 116; terminal.rows = 36;
  const controller = new AbortController(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort() });
  let mainId: string | undefined, calls = 0, total = 0;
  const transport: StreamFn = (model, _context, options) => {
    total++;
    const main = options?.sessionId === mainId, turn = main ? ++calls : 0;
    const content: AssistantMessage["content"] = main && turn > 1 ? [{ type: "text", text: "RÉPONSE-PRINCIPALE-RÉELLE" }]
      : [cell(main ? "data = {'numbers': list(range(60)), 'text': 'a' * 2500}\nr = await task.run('MISSION-WORKER', name='lecture')"
        : "worker_value = 7\nprint('SORTIE-WORKER')\nawait task.finish(dict(status='done', artifact={'answer':'REMISE-WORKER'}, checks=[], remaining=[]))")];
    const events = createAssistantMessageEventStream();
    const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason: main && turn > 1 ? "stop" : "toolUse", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    setTimeout(() => { events.push({ type: "done", reason: message.stopReason as "stop" | "toolUse", message }); events.end(); }, 120);
    return events;
  };
  const session = await AgentSession.start({ ...access, stream: transport }, selector, undefined, { onTrace: ui.trace,
    onWorkerClosing: (agent, id, runtime) => ui.captureWorkerVariables(agent, id, runtime, AbortSignal.timeout(5000)),
    onAgent(agent, id, runtime) { if (id === "main") mainId = agent.sessionId; ui.attach(agent, id, runtime); } });
  let releaseDetail: () => void = () => {};
  const detailGate = new Promise<void>(resolve => { releaseDetail = resolve; });
  const execute = session.runtime.execute.bind(session.runtime);
  let firstDetail = true;
  session.runtime.execute = async (code, signal) => {
    if (firstDetail && code.includes(".emit_detail(")) { firstDetail = false; await detailGate; }
    return execute(code, signal);
  };
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui });
  try {
    terminal.input!("demande réelle"); terminal.input!("\r");
    await until(() => screen(ui).includes("Réflexion en cours"));
    terminal.input!("/cells"); terminal.input!("\r");
    await until(() => screen(ui).includes("CELLULES"));
    await until(() => screen(ui).includes("RÉPONSE-PRINCIPALE-RÉELLE"));
    const beforeInspection = total;
    terminal.input!("/chat"); terminal.input!("\r"); terminal.input!("/vars data"); terminal.input!("\r");
    await until(() => screen(ui).includes('"numbers"'));
    assert.doesNotMatch(screen(ui), /▸ "numbers"/, "the list preview may precede the detail response");
    releaseDetail();
    await until(() => screen(ui).includes('▸ "numbers"'));
    click(ui, terminal, '▸ "numbers"');
    await until(() => screen(ui).includes("Page suivante"));
    click(ui, terminal, "Page suivante");
    await until(() => screen(ui).includes("[25]"));
    assert.equal(total, beforeInspection, "variable pages don't call a model");
    terminal.input!("/chat"); terminal.input!("\r"); terminal.input!("/agent lecture"); terminal.input!("\r");
    await until(() => screen(ui).includes("REMISE-WORKER"));
    const worker = ui.cells.list().find(c => c.agent.includes("lecture") && c.outputs.stdout?.includes("SORTIE-WORKER"))!;
    assert.equal(worker.closed, true);
    await until(() => screen(ui).includes("SORTIE-WORKER"));
    ui.showCells(worker.number); await until(() => screen(ui).includes("[Résultat]"));
    terminal.input!("\t"); terminal.input!("\x1b[D");
    await until(() => screen(ui).includes("[stdout]") && screen(ui).includes("SORTIE-WORKER"));
    terminal.input!("\x1b[D"); terminal.input!("\t");
    await until(() => screen(ui).includes("[Code]") && screen(ui).includes("worker_value"));
    click(ui, terminal, `#${worker.number} ·`); await until(() => screen(ui).includes("Cellule repliée"));
    click(ui, terminal, `#${worker.number} ·`); await until(() => screen(ui).includes("worker_value"));
    terminal.input!("/vars worker_value"); terminal.input!("\r"); await until(() => screen(ui).includes("kernel fermé"));
    assert.match(screen(ui), /worker_value/);
    assert.equal(session.runtime.usable, true, "closed worker inspection doesn't terminate principal");
    terminal.columns = 55; terminal.rows = 20; terminal.resize!(); await delay(30);
    assert.ok(ui.screenLines().every(row => visibleWidth(row) <= terminal.columns));
    assert.equal(total, beforeInspection);
  } catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}\nDernier écran :\n${screen(ui)}`); }
  finally { releaseDetail(); controller.abort(); input.end(); await chat.catch(() => {}); ui.close(); }
});

test("le retour au direct préserve le brouillon pendant une réponse", async t => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.start(selector);
  ui.beginTurn("Mission longue");
  for (let i = 1; i <= 100; i++) ui.note(`ligne-${i}`);
  await until(() => screen(ui).includes("ligne-100"));
  terminal.input!("brouillon du tour suivant");
  terminal.input!("\x1b[5~");
  await until(() => screen(ui).includes("Ctrl+L direct"));
  ui.finishTurn("Dernier résultat");
  await until(() => screen(ui).includes("Prêt"));
  assert.doesNotMatch(screen(ui), /Dernier résultat/);
  terminal.input!("\x0c");
  await until(() => screen(ui).includes("Dernier résultat"));
  assert.doesNotMatch(screen(ui), /Ctrl\+L direct/);
  terminal.input!("\r");
  assert.equal((await ui.messages().next()).value, "brouillon du tour suivant");
});

test("l’aide défile au clavier sans déplacer le fil", async t => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.start(selector);
  for (let i = 1; i <= 30; i++) ui.note(`étape-${i}`);
  terminal.input!("texte préservé");
  terminal.input!("\x1bOP");
  await until(() => screen(ui).includes("Aide Octave"));
  assert.match(screen(ui), /Entrée : envoyer/);
  assert.match(screen(ui), /étape-30/);
  terminal.input!("\x1b[6~");
  await until(() => !screen(ui).includes("Entrée : envoyer"));
  assert.match(screen(ui), /étape-30/);
  assert.match(screen(ui), /\/login/);
  terminal.input!("\x1b");
  await until(() => !screen(ui).includes("Aide Octave"));
  terminal.input!("\r");
  assert.equal((await ui.messages().next()).value, "texte préservé");
});

test("la flèche bas restaure le brouillon après un rappel", async t => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.start(selector);
  const messages = ui.messages();
  terminal.input!("texte précédent"); terminal.input!("\r");
  assert.equal((await messages.next()).value, "texte précédent");
  terminal.input!("nouvelle demande"); terminal.input!("\x01"); terminal.input!("\x1b[A");
  await until(() => screen(ui).includes("texte précédent"));
  terminal.input!("\x1b[B");
  await until(() => screen(ui).includes("nouvelle demande"));
  terminal.input!("\r");
  assert.equal((await messages.next()).value, "nouvelle demande");
});

test("le principal voit les actions et la fin des workers", async t => {
  const terminal = new TestTerminal();
  terminal.columns = 96; terminal.rows = 32;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  let emit!: (event: import("../src/chat-ui.ts").ChatAgentEvent) => void;
  ui.attach({ state: { model: { provider: "test", id: "local" } },
    subscribe(listener: typeof emit) { emit = listener; return () => {}; } }, "main");
  ui.start(selector);
  ui.beginTurn("Calculer");
  emit({ type: "tool_execution_start", toolName: "python_repl" });
  ui.trace({ type: "cell_start", cellId: "cell-1", code: "n = 10" });
  ui.trace({ type: "cell_end", cellId: "cell-1", result: { status: "ok", stdout: "capture locale" } });
  emit({ type: "tool_execution_end", toolName: "python_repl", isError: false });
  await until(() => screen(ui).includes("n = 10"));
  assert.doesNotMatch(screen(ui), /AGENTS|cellule en cours|cellule terminée/);
  assert.match(screen(ui), /Sortie +capture locale/);
  assert.match(screen(ui), /Python #1 · ok · \d+ ms/);
  terminal.input!("\x0f"); terminal.input!("\x1b");
  ui.trace({ type: "child_admitted", agentId: "child:1", name: "calcul", model: selector, objective: "Revoir le calcul" });
  ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
  emit({ type: "tool_execution_start", toolName: "python_repl" });
  ui.trace({ type: "cell_start", cellId: "cell-2", code: "n / 0" });
  ui.note("Retour du worker pendant le calcul");
  ui.trace({ type: "cell_end", cellId: "cell-2", result: { status: "error", errorType: "ZeroDivisionError" } });
  emit({ type: "tool_execution_end", toolName: "python_repl", isError: true });
  ui.trace({ type: "cell_start", cellId: "cell-3", code: "# Inspection locale TUI /vars" });
  ui.trace({ type: "cell_end", cellId: "cell-3", result: { status: "ok" } });
  await until(() => screen(ui).includes("Worker calcul · résultat reçu · /agent calcul"));
  assert.match(screen(ui), /AGENTS/);
  assert.match(screen(ui), /Erreur +ZeroDivisionError/);
  assert.doesNotMatch(screen(ui), /erreur de cellule/);
  terminal.input!("\x0f");
  await until(() => screen(ui).includes("[Erreur]"));
  assert.match(screen(ui), /CELLULES #2/);
});

test("Ctrl+C ferme le sélecteur ou la connexion sans armer la sortie du chat", async t => {
  const terminal = new TestTerminal();
  let exits = 0, cancelled = false;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() { ++exits; } });
  t.after(() => ui.close());
  ui.start(selector);
  terminal.input!("ma saisie");
  const picker = ui.chooseModel([{ provider: "test", id: "local", name: "Essai" }], "test/local");
  terminal.input!("\x03");
  assert.equal(await picker, undefined);
  ui.beginLogin(() => { cancelled = true; });
  terminal.input!("\x03");
  assert.equal(cancelled, true);
  ui.endLogin();
  terminal.input!("\x03");
  assert.equal(exits, 0);
  await until(() => screen(ui).includes("Ctrl+C encore pour quitter"));
  assert.match(screen(ui), /ma saisie/);
});

test("le fil garde le journal et les préparations hors des actions du modèle", async t => {
  const terminal = new TestTerminal();
  terminal.columns = 96; terminal.rows = 30;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.trace({ type: "cell_start", cellId: "boot", phase: "bootstrap", code: "import interne" });
  ui.trace({ type: "cell_end", cellId: "boot", result: { status: "ok" } });
  ui.showJournal("12345678-1234", "/dossier/prive");
  ui.start(selector);
  await until(() => screen(ui).includes("Session 12345678"));
  assert.doesNotMatch(screen(ui), /import interne|dossier\/prive/);
  terminal.input!("/session"); terminal.input!("\r");
  await until(() => screen(ui).includes("/dossier/prive"));
  assert.equal(ui.cells.list().length, 1);
});

test("l’usage du tour inclut la synthèse une fois et signale les expirations", () => {
  let text = "";
  const ui = new ChatUI({ terminal: false, output: new Writable({ write(chunk, _, done) { text += chunk; done(); } }), onInterrupt() {} });
  ui.beginTurn("travail");
  const usage = { input: 7, output: 13, cacheRead: 2, cacheWrite: 1 };
  ui.trace({ type: "compaction_usage", usage, durationMs: 200 });
  ui.trace({ type: "compaction_finished", usage, durationMs: 200 });
  ui.trace({ type: "compaction_refused", reason: "summary_timeout", usage: null, durationMs: 60000 });
  ui.finishTurn("fin");
  ui.close();
  assert.match(text, /délai dépassé · contexte précédent conservé/);
  assert.match(text, /Tour · 23 tokens · partiel/);
  assert.match(text, /Entrée 10 \(hors cache 7 · cache lu 2 · écrit 1\) · sortie 13/);
});

test("une longue réponse reprise laisse le bilan Python visible près de la saisie", async t => {
  const terminal = new TestTerminal();
  terminal.columns = 76; terminal.rows = 20;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.showResume({ turns: 4, restored: 2, failed: ["archive"], python: "python",
    lastUser: { text: "Revoir le calcul" }, lastAssistant: { text: "résultat\n".repeat(65) } });
  ui.showJournal("01234567-1234", "/journal");
  ui.start(selector);
  await until(() => screen(ui).includes("Session reprise · 4 tour(s) · 2 variable(s) restaurée(s)"));
  assert.match(screen(ui), /Variables non restaurées · archive/);
});

test("La TUI locale corrige le travail sans interrompre la cellule", async t => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  let calls = 0;
  const session = await AgentSession.start({ ...access, stream(model, context) {
    if (++calls === 1) return reply(model, [cell("valeur = 12")]);
    assert.match(JSON.stringify(context.messages.at(-1)), /conserver douze/);
    return reply(model, [{ type: "text", text: "douze" }], "stop");
  } }, selector, undefined, { resourceDiscovery: "none", onTrace(event) {
    if (event.type === "repl_start") { terminal.input!("/steer conserver douze"); terminal.input!("\r"); }
  } });
  t.after(async () => { ui.close(); await session.close(); });
  ui.setSession(session);
  ui.start(selector);
  ui.beginTurn("calculer");
  assert.equal(await session.runTurn("calculer"), "douze");
  ui.finishTurn("douze");
  assert.equal((await session.runtime.execute("print(valeur)")).stdout.trim(), "12");
});

function usageAgent(ui: ChatUI, id: string) {
  let emit!: (event: ChatAgentEvent) => void;
  ui.attach({ state: { model: { provider: "test", id } }, subscribe(listener: typeof emit) { emit = listener; return () => {}; } }, id);
  return emit;
}

test("le bilan distingue les entrées totales du cache et cumule les tours de la session", () => {
  let text = "";
  const ui = new ChatUI({ terminal: false, output: new Writable({ write(chunk, _, done) { text += chunk; done(); } }), onInterrupt() {} });
  const main = usageAgent(ui, "main"), worker = usageAgent(ui, "worker"), child = usageAgent(ui, "worker/enfant");
  const message = { role: "assistant" as const, content: [], stopReason: "stop" as const,
    usage: { input: 166, cacheRead: 3712, cacheWrite: 0, output: 77, reasoning: 35, totalTokens: 3955,
      cost: { input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0, total: 0.006 } } };
  ui.beginTurn("premier");
  main({ type: "message_update", message });
  main({ type: "message_end", message });
  ui.finishTurn("réponse");
  assert.match(text, /Tour · 3\s955 tokens · ≈ 0,006 USD/);
  assert.match(text, /Entrée 3\s878 \(hors cache 166 · cache lu 3\s712 · écrit 0\) · sortie 77/);
  text = "";
  ui.beginTurn("deuxième");
  worker({ type: "message_end", message });
  child({ type: "message_end", message });
  ui.trace({ type: "compaction_refused", reason: "superseded", durationMs: 15, usage: message.usage });
  ui.failTurn("Tour interrompu.");
  assert.match(text, /Tour · 11\s865 tokens · dont 7\s910 pour les sous-agents · ≈ 0,018 USD/);
  assert.match(text, /Session · 15\s820 tokens · dont 7\s910 pour les sous-agents · ≈ 0,024 USD/);
  ui.resetSession();
  text = "";
  ui.beginTurn("neuf");
  usageAgent(ui, "main")({ type: "message_end", message });
  ui.finishTurn("réponse");
  assert.match(text, /Session · 3\s955 tokens · ≈ 0,006 USD/);
  ui.close();
});

test("un usage absent ou incohérent reste visible dans le cumul", () => {
  let text = "";
  const ui = new ChatUI({ terminal: false, output: new Writable({ write(chunk, _, done) { text += chunk; done(); } }), onInterrupt() {} });
  const emit = usageAgent(ui, "main");
  const message = { role: "assistant" as const, content: [], stopReason: "aborted" as const,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  ui.beginTurn("interrompu");
  emit({ type: "message_end", message });
  ui.failTurn("Interrompu");
  assert.match(text, /Tour · usage inconnu/);
  text = "";
  ui.beginTurn("incohérent");
  emit({ type: "message_end", message: { ...message, usage: { ...message.usage, input: 5, output: 2, totalTokens: 9 } } });
  ui.finishTurn("ok");
  assert.match(text, /Tour · 7 tokens · partiel · coût inconnu/);
  text = "";
  ui.beginTurn("suite");
  ui.trace({ type: "compaction_finished", durationMs: 1, usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: { total: 0.07, totalFromProvider: true } } });
  ui.finishTurn("ok");
  assert.match(text, /Tour · 6 tokens · 0,07 USD/);
  assert.match(text, /Session · 13 tokens · partiel · coût partiel/);
  assert.doesNotMatch(text, /NaN|Infinity/);
  ui.close();
});

test("une réponse interrompue conserve ses compteurs provisoires et rend le bilan partiel", () => {
  let text = "";
  const ui = new ChatUI({ terminal: false, output: new Writable({ write(chunk, _, done) { text += chunk; done(); } }), onInterrupt() {} });
  const emit = usageAgent(ui, "worker");
  ui.beginTurn("travail");
  emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "aborted",
    usage: { input: 7, output: 1, cacheRead: 2, cacheWrite: 0, totalTokens: 10,
      cost: { input: 0.01, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 } } } });
  ui.finishTurn("fin");
  assert.match(text, /Tour · 10 tokens · partiel · dont 10 pour les sous-agents · coût partiel ≈ 0,01 USD/);
  assert.match(text, /Session · 10 tokens · partiel/);
  ui.close();
});

test("le fil affiche les sorties et la valeur de la cellule sans ouvrir le panneau", async t => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {},
    maskCellText: text => text.replaceAll("CLE-PRIVEE", "[masqué]") });
  t.after(() => ui.close());
  ui.start(selector);
  ui.beginTurn("Bilan");
  terminal.input!("mon brouillon");
  ui.trace({ type: "cell_start", cellId: "1", code: "# Total\ncalculer()" });
  ui.trace({ type: "cell_end", cellId: "1", result: { status: "ok", stdout: "\x1b[31m3 ventes\x1b[0m\nCLE-PRIVEE\n",
    stderr: "prix estimé\n", result: "42.50" } });
  ui.trace({ type: "repl_end", cellId: "1", output: { content: [{ type: "text", text: "MÉTADONNÉES-OUTIL" }] } });
  await until(() => screen(ui).includes("3 ventes"));
  assert.match(screen(ui), /Sortie +3 ventes/);
  assert.match(screen(ui), /stderr +prix estimé/);
  assert.match(screen(ui), /Résultat +42\.50/);
  assert.doesNotMatch(screen(ui), /CELLULES|calculer\(\)|MÉTADONNÉES-OUTIL|CLE-PRIVEE|\[31m/);
  terminal.input!("\x14");
  await until(() => screen(ui).includes("calculer()"));
  assert.match(screen(ui), /Résultat +42\.50/);
  terminal.input!("\x0f");
  await until(() => screen(ui).includes("[Résultat]"));
  terminal.input!("\t"); terminal.input!("\x1b[D");
  await until(() => screen(ui).includes("[masqué]"));
  assert.doesNotMatch(screen(ui), /CLE-PRIVEE/);
  terminal.input!("\x1b");
  await until(() => !screen(ui).includes("CELLULES"));
  assert.match(screen(ui), /mon brouillon/);
});

test("une sortie longue se consulte depuis son aperçu sans déplacer la saisie", async t => {
  const terminal = new TestTerminal();
  terminal.columns = 38;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.start(selector);
  ui.beginTurn("Lecture");
  terminal.input!("brouillon");
  ui.trace({ type: "cell_start", cellId: "1", code: "# Liste\nliste()" });
  ui.trace({ type: "cell_end", cellId: "1", result: { status: "ok", stdout: "début\nligne 2\nligne 3\nligne 4\n" + "界".repeat(500) } });
  ui.trace({ type: "cell_start", cellId: "2", code: "x = 3" });
  ui.trace({ type: "cell_end", cellId: "2", result: { status: "ok", stdout: "" } });
  await until(() => screen(ui).includes("x = 3"));
  assert.match(screen(ui), /Sortie +début/);
  assert.match(screen(ui), /ligne 3/);
  assert.doesNotMatch(screen(ui), /ligne 4|Aucune sortie|tronquée/);
  assert.equal(screen(ui).match(/Sortie/g)?.length, 1);
  click(ui, terminal, "/cells 1");
  await until(() => screen(ui).includes("[stdout]"));
  assert.match(screen(ui), /ligne 4/);
  terminal.input!("\x1b[6~");
  await until(() => screen(ui).includes("界"));
  assert.ok(ui.screenLines().every(line => visibleWidth(line) <= terminal.columns));
  terminal.input!("\x1b");
  await until(() => !screen(ui).includes("CELLULES"));
  assert.match(screen(ui), /brouillon/);
  assert.doesNotMatch(screen(ui), /liste\(\)|ligne 4/);
});

test("une exception reste lisible après une sortie tronquée", async t => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.start(selector);
  ui.trace({ type: "cell_start", cellId: "1", code: "lire()" });
  ui.trace({ type: "cell_end", cellId: "1", outputTruncated: true, result: { status: "error", stdout: "x".repeat(4000),
    stderr: "diagnostic\n".repeat(50), errorType: "ValueError", error: { evalue: "format inconnu", traceback: ["trace détaillée"] } } });
  await until(() => screen(ui).includes("format inconnu"));
  assert.match(screen(ui), /Erreur +ValueError: format inconnu/);
  assert.match(screen(ui), /tronquée/);
  assert.doesNotMatch(screen(ui), /trace détaillée/);
  terminal.input!("\x0f");
  await until(() => screen(ui).includes("trace détaillée"));
  assert.match(screen(ui), /\[Erreur\]/);
});

test("La TUI locale répond pendant la cellule sans démarrer un nouveau tour", { timeout: 10000 }, async t => {
  const terminal = new TestTerminal();
  terminal.rows = 48;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  let calls = 0;
  const session = await AgentSession.start({ ...access, stream(model) {
    if (++calls === 1) return reply(model, [cell(`await user.notify("Analyse terminée")
q = await user.ask("Version ?", options=["V2", "V3"])
choix = await q.wait()`)]);
    return reply(model, [{ type: "text", text: "fini" }], "stop");
  } }, selector, undefined, { subagents: "disabled" });
  t.after(async () => { ui.close(); await session.close(); });
  ui.setSession(session);
  ui.start(selector);
  ui.beginTurn("choisir");
  const turn = session.runTurn("choisir");
  await until(() => screen(ui).includes("/answer q1"));
  assert.match(screen(ui), /Analyse terminée/);
  terminal.input!("/answer q1 2"); terminal.input!("\r");
  assert.equal(await turn, "fini");
  assert.equal(calls, 2);
  assert.equal((await session.runtime.execute("print(choix)")).stdout.trim(), "V3");
});
