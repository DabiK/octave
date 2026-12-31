import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import "./fixtures/terminal.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { ChatUI, type ChatAgentEvent } from "../src/chat-ui.ts";
import { ChatTheme } from "../src/chat-theme.ts";
import { runChat } from "../src/chat.ts";
import type { PythonRuntime } from "../src/python-runtime.ts";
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
  assert.match(output, /You\ntester/);
  assert.match(output, /Main\nJe confie/);
  assert.match(output, /Delegating → lecture.*deepseek-v4.1-flash\nobjectif neutre exact/);
  assert.match(output, /Worker lecture · active/);
  assert.match(output, /Worker lecture\nRésultat utile/);
  assert.match(output, /Worker lecture · Python: cell running/);
  assert.match(output, /Worker lecture · result received · partial/);
  assert.match(output, /lacune visible/);
  assert.match(output, /Turn · 54 tokens · including 18 for subagents/);
  assert.match(output, /Session · 54 tokens · including 18 for subagents/);
  assert.match(output, /Input 39 \(uncached 30 · cache read 6 · written 3\) · output 15/);
  assert.doesNotMatch(output, /PRIVATE-|RAW-REPL|toolCallId|requested=|"artifact"/);
  assert.equal((output.match(/Résultat utile/g) ?? []).length, 2, "one body per role, no duplicate handoff body after toolUse text");
  const before = output;
  probe = true;
  for (const agent of agents) await agent.prompt("after-close probe");
  assert.equal(output, before, "all UI agent subscriptions were removed at close");
  const workerCell = ui.cells.list().find(row => row.agent.includes("lecture") && row.channels.includes("RAW-REPL-CAPTURE"));
  assert.ok(workerCell, "real worker cells were retained before cleanup");
  assert.equal(workerCell.closed, true);
  const mainCell = ui.cells.list().find(row => row.agent === "Main" && row.cellId === workerCell.cellId);
  assert.ok(mainCell);
  assert.notEqual(mainCell.key, workerCell.key);
  const modelCallsBeforeRead = calls;
  ui.showCells(workerCell.number);
  assert.match(output.slice(before.length), /RAW-REPL-CAPTURE/);
  assert.match(output.slice(before.length), /snapshot, runtime closed/);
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
  const shown = ui.screenLines().map(stripTerminalSequences).map(line => line.trimEnd());
  const first = shown.findIndex(line => line.startsWith("https://"));
  assert.equal(shown.slice(first, shown.indexOf("", first)).join(""), url, "l'adresse entière se lit et se sélectionne sans passer par le presse-papiers");
  assert.ok(ui.screenLines().join("\n").includes(`\x1b]8;;${url}\x1b\\`), "chaque ligne pointe vers l'adresse entière");
  click(ui, terminal, "Copy (Ctrl+Y)");
  assert.deepEqual(copied, [url, url], "le clic copie aussi le lien entier");
  terminal.input!("CALLBACK-PRIVATE-URL"); terminal.input!("\r");
  await loginFinished; await delay(30);
  assert.equal(response, "CALLBACK-PRIVATE-URL");
  assert.doesNotMatch(ui.screenLines().join("\n"), /offline-login\?state=/, "l'adresse quitte l'écran avec la connexion");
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
  assert.match(ui.screenLines().map(stripTerminalSequences).join("\n"), /deepseek-v4\.1-flash · low/, "la saisie porte le modèle et l'effort en cours");
  input.end(); await chat;
  assert.equal(attempts, 2); assert.equal(calls, 0); assert.equal(session.runtime.usable, false);
});

test("TUI /login : la complétion ne propose que les connexions que le mode accepte", { timeout: 5000 }, async () => {
  for (const [logins, copilot] of [[undefined, true], [["openai", "openai-codex"], false]] as const) {
    const terminal = new TestTerminal();
    const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {}, ...(logins ? { logins } : {}) });
    try {
      ui.start(selector);
      for (const character of "/login o") terminal.input!(character);
      await delay(60);
      const lines = ui.screenLines().join("\n");
      assert.match(lines, /openai-codex/);
      assert.equal(/github-copilot/.test(lines), copilot, lines);
    } finally { ui.close(); }
  }
});

test("TUI /login github-copilot : le code et la page de GitHub, puis un message qui nomme Copilot", { timeout: 5000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const controller = new AbortController(), opened: string[] = [], asked: string[] = [];
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort(), openLoginUrl: async url => { opened.push(url); } });
  let shown!: () => void, authorize!: (failure?: Error) => void;
  let codeShown = new Promise<void>(resolve => { shown = resolve; });
  const modelAccess = { ...access, async login(provider: string, interaction: import("@earendil-works/pi-ai").AuthInteraction) {
    asked.push(provider);
    interaction.notify({ type: "device_code", userCode: "ABCD-1234", verificationUri: "https://github.example.invalid/login/device" });
    shown();
    await new Promise<void>((resolve, reject) => { authorize = failure => failure ? reject(failure) : resolve(); });
  } };
  const session = await AgentSession.start(access, selector, undefined, { onTrace: ui.trace, onAgent(agent, id, runtime) { ui.attach(agent, id, runtime); } });
  t.after(async () => { controller.abort(); input.end(); ui.close(); await session.close(); });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui, modelAccess });
  chat.catch(() => {});
  const lines = () => ui.screenLines().join("\n");
  terminal.input!("/login github-copilot"); terminal.input!("\r");
  await codeShown; await delay(30);
  assert.match(lines(), /ABCD-1234/);
  assert.match(lines(), /Sign in to GitHub Copilot/);
  terminal.input!("\x0f"); await delay(30);
  assert.deepEqual(opened, ["https://github.example.invalid/login/device"]);
  authorize(); await delay(30);
  assert.match(lines(), /Connected to GitHub Copilot \(github-copilot\)/);
  codeShown = new Promise(resolve => { shown = resolve; });
  terminal.input!("/login github-copilot"); terminal.input!("\r");
  await codeShown; authorize(new Error("refus d'essai")); await delay(30);
  terminal.input!("/login cohere"); terminal.input!("\r"); await delay(30);
  assert.match(lines(), /Usage: \/login[^]*\[openai\|openai-codex\|github-copilot\|ollama\|anthropic\|opencode-go/);
  // Le mode ChatGPT accepte moins de connexions : son message ne nomme pas les autres.
  Object.assign(modelAccess, { logins: ["openai", "openai-codex"] });
  terminal.input!("/login github-copilot"); terminal.input!("\r"); await delay(30);
  assert.match(lines(), /Usage: \/login[^]*\[openai\|openai-codex\]/);
  assert.match(screen(ui).replace(/\s+/g, " "), /your GitHub account has GitHub Copilot, then retry \/login github-copilot/);
  assert.deepEqual(asked, ["github-copilot", "github-copilot"]);
  input.end(); await chat;
});

/** Attend qu'un texte paraisse à l'écran, deux secondes au plus. */
const seen = (ui: ChatUI) => async (text: RegExp) => {
  const lines = () => stripTerminalSequences(ui.screenLines().join("\n"));
  for (let i = 0; i < 400 && !text.test(lines()); i++) await delay(5);
  assert.match(lines(), text);
};

test("TUI /login ollama : sans clé ni page à ouvrir, puis le choix d'un modèle installé, et /logout", { timeout: 5000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const controller = new AbortController(), base = createModelAccess(), asked: string[] = [];
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort() });
  const local = { ...base.resolve("ollama/qwen-essai:27b", { requireAuth: false }), reasoning: false };
  let off = true, connected = false;
  const modelAccess = { ...base,
    async login(provider: string) { asked.push(provider); if (off) throw new AgentRunError("Ollama does not answer at http://127.0.0.1:11434. Start it, then try again."); connected = true; },
    async forget(provider: string) { asked.push(`logout ${provider}`); connected = false; },
    async providers() { return (await base.providers(controller.signal)).map(item => item.id === "ollama" && connected ? { ...item, connection: "local" as const } : item); },
    list: () => connected ? [local] : [],
    resolve(selector: string, options?: { requireAuth?: boolean }) {
      if (selector === "ollama/qwen-essai:27b" && connected) return local;
      return base.resolve(selector, options);
    } };
  const session = await AgentSession.start(modelAccess, selector, undefined, { allowUnconfiguredModel: true, onTrace: ui.trace, onAgent(agent, id, runtime) { ui.attach(agent, id, runtime); } });
  t.after(async () => { controller.abort(); input.end(); ui.close(); await session.close(); });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui, modelAccess });
  chat.catch(() => {});
  const shown = () => ui.screenLines().join("\n"), see = seen(ui);
  // La liste nomme Ollama et dit ce qu'il demande.
  terminal.input!("/login"); terminal.input!("\r");
  await see(/Ollama[^\n]*use the models you installed, no key/);
  terminal.input!("\x1b"); await delay(30);
  terminal.input!("/login ollama"); terminal.input!("\r");
  await see(/Ollama does not answer at http:\/\/127\.0\.0\.1:11434/);
  assert.doesNotMatch(shown(), /subscription/);
  off = false;
  terminal.input!("/login ollama"); terminal.input!("\r");
  await see(/Connected to Ollama \(ollama\)/);
  await see(/Choose a model/);
  terminal.input!("\r");
  await see(/Model: ollama\/qwen-essai:27b/);
  assert.equal(session.agent.state.model.id, "qwen-essai:27b");
  terminal.input!("/logout ollama"); terminal.input!("\r");
  await see(/Disconnected \(ollama\)/);
  assert.deepEqual(asked, ["ollama", "ollama", "logout ollama"]);
  input.end(); await chat;
});

test("TUI /login : taper un nom retrouve un fournisseur hors de la partie visible", { timeout: 5000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const controller = new AbortController(), base = createModelAccess(), saved: string[][] = [];
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort() });
  const modelAccess = { ...base, async probeKey() { return "unverified" as const; }, async setKey(provider: string, key: string) { saved.push([provider, key]); } };
  const session = await AgentSession.start(modelAccess, selector, undefined, { allowUnconfiguredModel: true, onTrace: ui.trace, onAgent(agent, id, runtime) { ui.attach(agent, id, runtime); } });
  t.after(async () => { controller.abort(); input.end(); ui.close(); await session.close(); });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui, modelAccess });
  chat.catch(() => {});
  const see = seen(ui);
  terminal.input!("/login"); terminal.input!("\r");
  await see(/Connect a provider/);
  assert.doesNotMatch(ui.screenLines().join("\n"), /Xiaomi/);
  for (const character of "xiaomi") terminal.input!(character);
  await see(/Xiaomi MiMo[^\n]*paste an API key/);
  terminal.input!("\r");
  await see(/Paste your Xiaomi MiMo API key/);
  await see(/separately from a MiMo Token Plan/);
  for (const character of "cle-d-essai-0123456789") terminal.input!(character);
  terminal.input!("\r");
  await see(/Connected to Xiaomi MiMo \(xiaomi\)/);
  assert.deepEqual(saved, [["xiaomi", "cle-d-essai-0123456789"]]);
  terminal.input!("\x1b"); input.end(); await chat;
});

test("TUI : un message écrit pendant qu'Ollama est éteint revient, puis part une fois Ollama démarré", { timeout: 5000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  input.resume();
  const controller = new AbortController();
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt: () => controller.abort() });
  let off = true, calls = 0;
  const verifyAccess = async () => off ? { state: "missing" as const, note: "Ollama does not answer." } : { state: "verified" as const };
  const local = createModelAccess({ OLLAMA_HOST: "127.0.0.1:9" });
  const session = await AgentSession.start({ ...local, stream: model => { calls++; return reply(model, [{ type: "text", text: "réponse" }], "stop"); } }, "ollama/qwen-essai:27b", undefined, { onTrace: ui.trace, onAgent(agent, id, runtime) { ui.attach(agent, id, runtime); } });
  t.after(async () => { controller.abort(); input.end(); ui.close(); await session.close(); });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, onInterrupt: () => controller.abort(), ui, modelAccess: local, verifyAccess });
  chat.catch(() => {});
  const see = seen(ui);
  await see(/Ollama does not answer/);
  terminal.input!("bonjour"); terminal.input!("\r");
  await see(/│ +bonjour +│/);
  assert.equal(calls, 0);
  off = false;
  terminal.input!("\r");
  await see(/réponse/);
  assert.equal(calls, 1);
  input.end(); await chat;
});

test("TUI /model et /advisor : filtre, flèche bas, sélection et retour au chat", { timeout: 5000 }, async t => {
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
  assert.match(screen(ui), /╰.*gpt-6\.2-astra/, "la saisie porte le nouveau modèle");
  terminal.input!("/model"); terminal.input!("\r"); await delay(30);
  terminal.input!("\x1b"); terminal.input!("/effort low"); terminal.input!("\r"); await delay(30);
  assert.equal(session.thinking.requestedThinkingLevel, "low");
  terminal.input!("/advisor"); terminal.input!("\r"); await delay(30);
  terminal.input!("astra"); terminal.input!("\r"); await delay(30);
  assert.equal(session.advisor, "openai/gpt-6.2-astra");
  terminal.input!("/advisor"); terminal.input!("\r"); await delay(30);
  terminal.input!("off"); terminal.input!("\r"); await delay(30);
  assert.equal(session.advisor, "off");
  assert.equal(session.agent.state.model.id, "gpt-6.2-astra", "le modèle du principal ne change pas");
  input.end(); await chat;
});

test("l’animation du terminal ne tourne que pendant une activité", t => {
  const start = t.mock.method(globalThis, "setInterval"), stop = t.mock.method(globalThis, "clearInterval");
  const live = () => start.mock.calls.filter(call => !stop.mock.calls.some(end => end.arguments[0] === call.result));
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: new TestTerminal(), onInterrupt() {} });
  try {
    ui.start(selector);
    assert.equal(live().length, 0);
    ui.beginTurn("travail");
    assert.equal(live().length, 1);
    ui.settings(["motion", "off"]);
    assert.deepEqual(live().map(call => call.arguments[1]), [1000], "la durée reste à jour sans animation rapide");
    ui.finishTurn("fin");
    ui.settings(["motion", "on"]);
    assert.equal(live().length, 0);
    ui.beginLogin(() => {});
    assert.equal(live().length, 1);
    ui.endLogin();
    assert.equal(live().length, 0);
    ui.beginTurn("autre tour");
    assert.equal(live().length, 1);
  } finally { ui.close(); }
  assert.equal(live().length, 0);
});

test("TUI OAuth : callback navigateur et EOF annulent la saisie en attente et restaurent le brouillon", async () => {
  const terminal = new TestTerminal();
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  ui.start(selector);
  terminal.input!("brouillon conservé");
  const flow = new AbortController(), callback = new AbortController();
  ui.beginLogin(() => flow.abort());
  const pending = ui.promptLogin({ type: "manual_code", message: "Attente du navigateur", signal: callback.signal }, flow.signal);
  const cancelled = assert.rejects(pending, /Login cancelled/);
  callback.abort(); await cancelled; ui.endLogin();
  await delay(30);
  assert.match(ui.screenLines().join("\n"), /brouillon conservé/);
  const nextFlow = new AbortController();
  ui.beginLogin(() => nextFlow.abort());
  const next = ui.promptLogin({ type: "select", message: "Méthode", options: [{ id: "browser", label: "Navigateur" }] }, nextFlow.signal);
  const eof = assert.rejects(next, /Login cancelled/);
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
  assert.match(rendered, /octave/);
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
  terminal.input!("\x0f"); // Ctrl-O works during a run, and the open panel receives Enter.
  terminal.input!("\r");
  ui.trace({ type: "cell_end", agentId: "main", cellId: "cell-2", result: { status: "ok", stdout: "OUTPUT-PANEL", stderr: "", result: "", truncated: false } });
  terminal.columns = 32; terminal.rows = 15; terminal.resize!();
  await delay(30);
  assert.match(screen(ui), /\[Code\]/);
  assert.match(screen(ui), /OUTPUT-PANEL/);
  terminal.input!("\x1b");
  ui.finishTurn("fin");
  terminal.input!("\r");
  assert.equal((await messages.next()).value, "brouillon-protégé");
  ui.close();
});

const screen = (ui: ChatUI) => ui.screenLines().map(stripTerminalSequences).join("\n");
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail(`État attendu absent après 5 secondes : ${check}`);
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
      await until(() => screen(ui).includes(command === "/cells" ? "[Cells]" : "[Vars]"));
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
    const rows = ui.screenLines().map(stripTerminalSequences), input = rows.findIndex(s => s.includes("Steer this turn"));
    terminal.input!(`\x1b[<64;30;${input + 1}M`);
    await until(() => first() !== afterText);
    const beforePage = first(); terminal.input!("\x1b[5~");
    await until(() => first() !== beforePage);
    ui.trace({ type: "cell_start", agentId: "main", cellId: "cell-scroll", code: ["# Relevé", ...Array.from({ length: 60 }, (_, i) => `inspect-row-${i}`)].join("\n") });
    ui.showCells(); await until(() => screen(ui).includes("inspect-row-0"));
    const pane = ui.screenLines().map(stripTerminalSequences), y = pane.findIndex(s => s.includes("inspect-row-0"));
    for (let i = 0; i < 2; i++) terminal.input!(`\x1b[<65;30;${y + 1}M`);
    await until(() => !screen(ui).includes("inspect-row-0"));
  } finally { ui.close(); }
});

test("workspace : chargement animé sans contenu privé, fil et brouillon par agent", async () => {
  const terminal = new TestTerminal(); terminal.columns = 116; terminal.rows = 34;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {}, theme: new ChatTheme({ TERM: "xterm-256color" }) });
  try {
    ui.start(selector);
    ui.trace({ type: "model_input", agentId: "main", context: "PRIVATE-CONTEXT" });
    await until(() => screen(ui).includes("Thinking"));
    const activity = () => screen(ui).split("\n").find(row => row.includes("Thinking"));
    const before = activity(); await delay(300);
    assert.notEqual(activity(), before, "le signe d'activité tourne sans nouvel événement du modèle");
    assert.doesNotMatch(terminal.output, /PRIVATE-CONTEXT/);
    ui.trace({ type: "child_admitted", agentId: "child:1", name: "calcul", model: selector, objective: "MISSION-CALCUL" });
    ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
    terminal.input!("brouillon principal"); terminal.input!("\t");
    await until(() => screen(ui).includes("[Agents]"));
    terminal.input!("\x1b[B"); terminal.input!("\r");
    await until(() => screen(ui).includes("Main › calcul"));
    assert.match(screen(ui), /MISSION-CALCUL/);
    assert.doesNotMatch(screen(ui), /brouillon principal/);
    terminal.input!("brouillon worker"); terminal.input!("\x1b");
    await until(() => screen(ui).includes("brouillon principal"));
    assert.doesNotMatch(screen(ui), /brouillon worker|MISSION-CALCUL/);
    ui.note(Array.from({ length: 80 }, (_, i) => `history-row-${i}`).join("\n"));
    await until(() => screen(ui).includes("history-row-79"));
    terminal.input!("\x1b[5~"); await delay(30);
    const reading = () => ui.screenLines().slice(2, 8).map(stripTerminalSequences).map(s => s.trim());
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
    await until(() => screen(ui).includes("Thinking"));
    terminal.input!("/cells"); terminal.input!("\r");
    await until(() => screen(ui).includes("[Cells]"));
    await until(() => screen(ui).includes("RÉPONSE-PRINCIPALE-RÉELLE"));
    const beforeInspection = total;
    terminal.input!("/chat"); terminal.input!("\r"); terminal.input!("/vars data"); terminal.input!("\r");
    await until(() => screen(ui).includes('"numbers"'));
    assert.doesNotMatch(screen(ui), /"numbers" · list/, "the list preview may precede the detail response");
    releaseDetail();
    await until(() => screen(ui).includes('"numbers" · list'));
    click(ui, terminal, '"numbers" · list');
    await until(() => screen(ui).includes("Next page"));
    click(ui, terminal, "Next page");
    await until(() => screen(ui).includes("[25]"));
    assert.equal(total, beforeInspection, "variable pages don't call a model");
    terminal.input!("/chat"); terminal.input!("\r"); terminal.input!("/agent lecture"); terminal.input!("\r");
    await until(() => screen(ui).includes("REMISE-WORKER"));
    const worker = ui.cells.list().find(c => c.agent.includes("lecture") && c.outputs.stdout?.includes("SORTIE-WORKER"))!;
    assert.equal(worker.closed, true);
    await until(() => screen(ui).includes("SORTIE-WORKER"));
    ui.showCells(worker.number); await until(() => screen(ui).includes("[Result]"));
    terminal.input!("\x1b[D");
    await until(() => screen(ui).includes("[Output]") && screen(ui).includes("SORTIE-WORKER"));
    terminal.input!("\x1b[D");
    await until(() => screen(ui).includes("[Code]") && screen(ui).includes("worker_value"));
    terminal.input!("/vars worker_value"); terminal.input!("\r"); await until(() => screen(ui).includes("kernel closed"));
    assert.match(screen(ui), /worker_value/);
    assert.equal(session.runtime.usable, true, "closed worker inspection doesn't terminate principal");
    terminal.columns = 55; terminal.rows = 20; terminal.resize!(); await delay(30);
    assert.ok(ui.screenLines().every(row => visibleWidth(row) <= terminal.columns));
    terminal.input!("/chat"); terminal.input!("\r"); terminal.input!("/agent Principal"); terminal.input!("\r");
    await until(() => ui.variableTarget()?.runtime === session.runtime);
    assert.equal(ui.variableTarget()?.agent, session.agent, "legacy /agent Principal selects Main");
    assert.equal(total, beforeInspection);
  } catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}\nDernier écran :\n${screen(ui)}`); }
  finally { releaseDetail(); controller.abort(); input.end(); await chat.catch(() => {}); ui.close(); }
});

test("une vue terminée ou archivée garde son instantané, plus son agent ni son Python", async t => {
  const terminal = new TestTerminal(); terminal.columns = 116; terminal.rows = 30;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  const agent = () => ({ prompt() {}, state: { model: { provider: "p", id: "m" }, isStreaming: false }, subscribe: () => () => {} }) as unknown as Agent;
  const python = { usable: true, execute: async () => ({ status: "ok", truncated: false,
    stdout: JSON.stringify({ variables: [{ name: "worker_value", type: "int", preview: "7" }], omitted: 0 }) }) };
  const runtime = python as unknown as PythonRuntime;
  const command = (text: string) => { terminal.input!(text); terminal.input!("\r"); };
  ui.attach(agent(), "main", { usable: true } as PythonRuntime);
  ui.start(selector); ui.beginTurn("déléguer");
  for (const [agentId, name] of [["child:1", "lecture"], ["child:2", "attente"]]) ui.trace({ type: "child_admitted", agentId, name, model: "m", objective: "lire" });
  const worker = agent();
  ui.attach(worker, "child:1", runtime);
  command("/agent attente"); command("/vars");
  await until(() => screen(ui).includes("Agent busy")); // son Python démarre encore
  command("/agent lecture");
  assert.equal(ui.variableTarget()?.agent, worker);

  await ui.captureWorkerVariables(worker, "child:1", runtime, AbortSignal.timeout(5000));
  python.usable = false;
  ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
  assert.equal(ui.variableTarget(), undefined, "worker terminé");
  command("/vars");
  await until(() => screen(ui).includes("Snapshot saved · kernel closed.") && screen(ui).includes("worker_value"));

  ui.finishTurn("fin"); ui.resetSession();
  // Avant la nouvelle session, /vars attend son Python au lieu d'annoncer un kernel fermé.
  command("/vars");
  assert.equal((await ui.messages().next()).value, "/vars");
  for (const [up, name, title] of [[1, "attente", "attente"], [2, "lecture", "lecture"], [3, "Main", "Earlier session"]] as const) {
    command("/agents");
    for (let i = 0; i < up; i++) terminal.input!("\x1b[A");
    await until(() => new RegExp(`› .*${name} · archive`).test(screen(ui)));
    terminal.input!("\r");
    await until(() => screen(ui).includes(`Main › ${title}`));
    assert.equal(ui.variableTarget(), undefined, `${name} archivé`);
    // Échap ferme d'abord le panneau resté ouvert dans ce fil, puis revient à la conversation en cours.
    if (screen(ui).includes("[Vars]")) terminal.input!("\x1b");
    terminal.input!("\x1b");
    await until(() => !screen(ui).includes("Main ›"));
  }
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
  await until(() => screen(ui).includes("Ctrl+L latest"));
  ui.finishTurn("Dernier résultat");
  await until(() => screen(ui).includes("ready"));
  assert.doesNotMatch(screen(ui), /Dernier résultat/);
  terminal.input!("\x0c");
  await until(() => screen(ui).includes("Dernier résultat"));
  assert.doesNotMatch(screen(ui), /Ctrl\+L latest/);
  terminal.input!("\r");
  assert.equal((await ui.messages().next()).value, "brouillon du tour suivant");
});

test("l’aide défile au clavier sans déplacer le fil", async t => {
  const terminal = new TestTerminal();
  terminal.columns = 120;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  ui.start(selector);
  for (let i = 1; i <= 30; i++) ui.note(`étape-${i}`);
  terminal.input!("texte préservé");
  terminal.input!("\x1bOP");
  await until(() => screen(ui).includes("Octave help"));
  assert.match(screen(ui), /Alt\+Enter +new line/);
  assert.match(screen(ui), /étape-30/);
  terminal.input!("\x1b[6~");
  await until(() => !screen(ui).includes("Alt+Enter"));
  assert.match(screen(ui), /étape-30/);
  assert.match(screen(ui), /\/login/);
  terminal.input!("\x1b");
  await until(() => !screen(ui).includes("Octave help"));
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
  assert.doesNotMatch(screen(ui), /Agents|cell running|cell finished/);
  assert.match(screen(ui), /Cell 1 · n = 10/);
  assert.match(screen(ui), /capture locale/);
  terminal.input!("\x0f"); terminal.input!("\x1b");
  ui.trace({ type: "child_admitted", agentId: "child:1", name: "calcul", model: selector, objective: "Revoir le calcul" });
  ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
  emit({ type: "tool_execution_start", toolName: "python_repl" });
  ui.trace({ type: "cell_start", cellId: "cell-2", code: "n / 0" });
  ui.note("Retour du worker pendant le calcul");
  ui.trace({ type: "cell_end", cellId: "cell-2", result: { status: "error", errorType: "ZeroDivisionError" } });
  emit({ type: "tool_execution_end", toolName: "python_repl", isError: true });
  ui.trace({ type: "cell_start", cellId: "cell-3", code: "# Local TUI inspection /vars" });
  ui.trace({ type: "cell_end", cellId: "cell-3", result: { status: "ok" } });
  await until(() => screen(ui).includes("calcul finished"));
  assert.match(screen(ui), /Delegated to calcul/);
  assert.match(screen(ui), /Cell 2 · n \/ 0 +failed/);
  assert.match(screen(ui), /Error +ZeroDivisionError/);
  assert.doesNotMatch(screen(ui), /cell error/);
  terminal.input!("\x0f");
  await until(() => screen(ui).includes("[Error]"));
  assert.match(screen(ui), /› . 2 n \/ 0/);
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
  await until(() => screen(ui).includes("Press Ctrl+C again to quit"));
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
  await until(() => screen(ui).includes("What would you like to do?"));
  assert.doesNotMatch(screen(ui), /import interne|dossier\/prive|12345678/);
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
  assert.match(text, /timed out · previous context retained/);
  assert.match(text, /Turn · 23 tokens · partial/);
  assert.match(text, /Input 10 \(uncached 7 · cache read 2 · written 1\) · output 13/);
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
  await until(() => screen(ui).includes("Session resumed · turns 4 · variables restored 2"));
  assert.match(screen(ui), /Variables not restored · archive/);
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

test("un message écrit avant toute connexion revient dans la saisie", async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  terminal.columns = 100; terminal.rows = 30; input.resume();
  const modelAccess = createModelAccess({});
  const session = await AgentSession.start({ ...modelAccess, stream() { throw new Error("Inférence inattendue"); } }, selector, undefined, { allowUnconfiguredModel: true });
  const ui = new ChatUI({ output, terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: new AbortController().signal, onInterrupt() {}, ui, modelAccess, verifyAccess: modelAccess.verifyAccess });
  t.after(async () => { input.end(); await chat; });
  await until(() => screen(ui).includes("Connect a provider to start"));
  terminal.input!("Corrige la reprise"); terminal.input!("\r");
  await until(() => /│ +Corrige la reprise/.test(screen(ui)) && /⠭/.test(screen(ui)));
  assert.match(screen(ui), /access not configured/);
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
  assert.match(text, /Turn · 3,955 tokens · ≈ 0\.006 USD/);
  assert.match(text, /Input 3,878 \(uncached 166 · cache read 3,712 · written 0\) · output 77/);
  text = "";
  ui.beginTurn("deuxième");
  worker({ type: "message_end", message });
  child({ type: "message_end", message });
  ui.trace({ type: "compaction_refused", reason: "superseded", durationMs: 15, usage: message.usage });
  ui.failTurn("Tour interrompu.");
  assert.match(text, /Turn · 11,865 tokens · including 7,910 for subagents · ≈ 0\.018 USD/);
  assert.match(text, /Session · 15,820 tokens · including 7,910 for subagents · ≈ 0\.024 USD/);
  ui.resetSession();
  text = "";
  ui.beginTurn("neuf");
  usageAgent(ui, "main")({ type: "message_end", message });
  ui.finishTurn("réponse");
  assert.match(text, /Session · 3,955 tokens · ≈ 0\.006 USD/);
  ui.close();
});

test("le bilan compte les synthèses des enfants sans les annoncer dans le fil", () => {
  let text = "";
  const ui = new ChatUI({ terminal: false, output: new Writable({ write(chunk, _, done) { text += chunk; done(); } }), onInterrupt() {} });
  const usage = { input: 7, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 10, cost: { total: 0.01, totalFromProvider: true } };
  const gauge = { tokens: 1, window: 2, percent: 50, source: "usage" };
  ui.beginTurn("délègue");
  ui.trace({ type: "compaction_finished", agentId: "child:1", trigger: "net", before: gauge, after: gauge, durationMs: 5, usage });
  ui.trace({ type: "compaction_refused", agentId: "child:1", trigger: "net", reason: "summary_size_refused", durationMs: 5, usage });
  ui.trace({ type: "compaction_refused", agentId: "child:1", trigger: "net", reason: "no_compactable_groups" });
  ui.finishTurn("fin");
  assert.match(text, /Turn · 20 tokens · including 20 for subagents · 0\.02 USD/);
  assert.doesNotMatch(text, /Compaction ·/);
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
  assert.match(text, /Turn · unknown usage/);
  text = "";
  ui.beginTurn("incohérent");
  emit({ type: "message_end", message: { ...message, usage: { ...message.usage, input: 5, output: 2, totalTokens: 9 } } });
  ui.finishTurn("ok");
  assert.match(text, /Turn · 7 tokens · partial · unknown cost/);
  text = "";
  ui.beginTurn("suite");
  ui.trace({ type: "compaction_finished", durationMs: 1, usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: { total: 0.07, totalFromProvider: true } } });
  ui.finishTurn("ok");
  assert.match(text, /Turn · 6 tokens · 0\.07 USD/);
  assert.match(text, /Session · 13 tokens · partial · partial cost/);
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
  assert.match(text, /Turn · 10 tokens · partial · including 10 for subagents · partial cost ≈ 0\.01 USD/);
  assert.match(text, /Session · 10 tokens · partial/);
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
  assert.match(screen(ui), /Output +3 ventes/);
  assert.match(screen(ui), /stderr +prix estimé/);
  assert.match(screen(ui), /Result +42\.50/);
  assert.doesNotMatch(screen(ui), /\[Cells\]|calculer\(\)|MÉTADONNÉES-OUTIL|CLE-PRIVEE|\[31m/);
  terminal.input!("\x14");
  await until(() => screen(ui).includes("calculer()"));
  assert.match(screen(ui), /Result +42\.50/);
  terminal.input!("\x0f");
  await until(() => screen(ui).includes("[Result]"));
  terminal.input!("\x1b[D");
  await until(() => screen(ui).includes("[masqué]"));
  assert.doesNotMatch(screen(ui), /CLE-PRIVEE/);
  terminal.input!("\x1b");
  await until(() => !screen(ui).includes("[Cells]"));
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
  assert.match(screen(ui), /début/);
  assert.match(screen(ui), /ligne 3/);
  assert.doesNotMatch(screen(ui), /ligne 4|No output|cut|\/cells 2/);
  click(ui, terminal, "/cells 1");
  await until(() => screen(ui).includes("[Output]"));
  assert.match(screen(ui), /ligne 4/);
  terminal.input!("\x1b[6~");
  await until(() => screen(ui).includes("界"));
  assert.ok(ui.screenLines().every(line => visibleWidth(line) <= terminal.columns));
  terminal.input!("\x1b");
  await until(() => !screen(ui).includes("[Cells]"));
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
  assert.match(screen(ui), /Error +ValueError: format inconnu/);
  assert.match(screen(ui), /cut, more in \/cells 1/);
  assert.doesNotMatch(screen(ui), /trace détaillée/);
  terminal.input!("\x0f");
  await until(() => screen(ui).includes("trace détaillée"));
  assert.match(screen(ui), /\[Error\]/);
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
  await until(() => screen(ui).includes("needs your answer"));
  assert.match(screen(ui), /Analyse terminée/);
  assert.match(screen(ui), /Version \?/);
  terminal.input!("/answer q1 2"); terminal.input!("\r");
  assert.equal(await turn, "fini");
  assert.equal(calls, 2);
  assert.equal((await session.runtime.execute("print(choix)")).stdout.trim(), "V3");
});
