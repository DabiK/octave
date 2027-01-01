import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { Terminal } from "@earendil-works/pi-tui";
import { runChat } from "../src/chat.ts";
import { ChatUI } from "../src/chat-ui.ts";
import { createModelAccess } from "../src/models.ts";
import type { ReplObserver } from "../src/repl-tool.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only" });
const selector = "openai/gpt-4.1-mini";
const providerSelector = "opencode-go/deepseek-v4.1-flash";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function message(model: Model<Api>, content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"]): AssistantMessage {
  return { role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}

function reply(model: Model<Api>, text: string) {
  const events = createAssistantMessageEventStream();
  events.push({ type: "done", reason: "stop", message: message(model, [{ type: "text", text }], "stop") });
  events.end();
  return events;
}

function cell(model: Model<Api>, code: string, id: string) {
  const events = createAssistantMessageEventStream();
  events.push({ type: "done", reason: "toolUse", message: message(model, [{ type: "toolCall", id, name: "python_repl", arguments: { code } }], "toolUse") });
  events.end();
  return events;
}

function providerError(model: Model<Api>, code: number) {
  const events = createAssistantMessageEventStream();
  events.push({ type: "error", reason: "error", error: { ...message(model, [], "error"), errorMessage: `${code} diagnostic fournisseur privé` } });
  events.end();
  return events;
}

function waitForInterrupt(model: Model<Api>, signal: AbortSignal) {
  const events = createAssistantMessageEventStream();
  const abort = () => { events.push({ type: "error", reason: "aborted", error: message(model, [], "aborted") }); events.end(); };
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  return events;
}

async function start(t: TestContext, stream: StreamFn, options: SessionOptions = {}, model = selector) {
  const session = await AgentSession.start({ ...catalog, stream }, model, undefined, { resourceDiscovery: "none", ...options });
  t.after(() => session.close());
  return session;
}

async function pythonPid(session: AgentSession, code = ""): Promise<number> {
  const result = await session.runtime.execute(`${code}\nprint(__import__('os').getpid())`, undefined, { internal: true });
  assert.equal(result.status, "ok", result.error?.traceback.join(""));
  const pid = Number(result.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.equal(pid, session.runtime.process.pid);
  return pid;
}

function assertGone(pid: number): void {
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}

function assertStopTime(t: TestContext, started: number): void {
  const elapsed = performance.now() - started;
  t.diagnostic(`Arrêt en ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 5000, `L'arrêt a pris ${elapsed.toFixed(1)} ms`);
}

function onStdout(agentId: string, marker: string, ready: () => void): ReplObserver {
  return event => {
    const runtime = event.event as { event?: string; text?: string } | undefined;
    if (event.agentId === agentId && event.type === "runtime_event" && runtime?.event === "stdout" && runtime.text?.includes(marker)) ready();
  };
}

function journal(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-session-reprise-"));
  const log = new SessionLog({ root, mode: "chat", model: selector });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  return { onAgent: log.onAgent, onTrace: log.onTrace,
    events: () => readFileSync(log.path, "utf8").trim().split("\n").map(line => JSON.parse(line) as SessionEvent),
    activity: () => JSON.parse(readFileSync(join(log.directory, "presence.json"), "utf8")).activity as string };
}

test("une clé expirée n'arrête que le tour", { timeout: 10000 }, async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const body = String(init.body);
    requests.push(body);
    if (requests.length === 1) return Response.json({ error: { message: "api_key_expired diagnostic privé" } }, { status: 401 });
    const chunk = { id: "offline", object: "chat.completion.chunk", created: 0, model: JSON.parse(body).model,
      choices: [{ index: 0, delta: { role: "assistant", content: "clé renouvelée" }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  let calls = 0;
  const session = await start(t, (model, context, options) => {
    if (++calls === 1) return cell(model, "saved = 42", "save");
    if (calls === 2) return reply(model, "variable initialisée");
    return catalog.stream(model, context, options);
  }, {}, providerSelector);
  const pid = await pythonPid(session);
  assert.equal(await session.runTurn("initialiser"), "variable initialisée");
  await assert.rejects(session.runTurn("clé expirée"), /OpenCode Go API key has expired/);
  assert.equal(session.agent.state.isStreaming, false);
  assert.equal(session.agent.state.messages.at(-1)?.role, "assistant");
  const failed = session.agent.state.messages.at(-1);
  assert.ok(failed?.role === "assistant" && failed.stopReason === "error");
  assert.equal(failed.errorMessage, "api_key_expired");
  assert.doesNotMatch(JSON.stringify(failed), /diagnostic privé/);
  // Un ancien historique peut encore porter le diagnostic brut : il ne doit pas repartir au fournisseur non plus.
  failed.errorMessage += " diagnostic privé";
  assert.ok(session.agent.state.messages.some(m => m.role === "assistant" && m.stopReason === "error" && m.errorMessage?.includes("diagnostic privé")));
  assert.equal(await pythonPid(session, "assert saved == 42"), pid);
  assert.equal(await session.runTurn("reprendre après renouvellement"), "clé renouvelée");
  assert.equal(await pythonPid(session, "assert saved == 42"), pid);
  assert.equal(requests.length, 2);
  assert.match(requests[1]!, /initialiser.*variable initialisée.*clé expirée.*reprendre après renouvellement/);
  assert.doesNotMatch(requests[1]!, /api_key_expired|diagnostic privé/);
});

test("un quota dépassé ou une erreur 5xx n'arrête que le tour", { timeout: 10000 }, async t => {
  const log = journal(t), first = deferred(), second = deferred();
  let calls = 0, settled = 0, rendered = "";
  const codes = [429, 503];
  // Sans nouvel essai : le test porte sur la fin du tour.
  const session = await start(t, model => providerError(model, codes[calls++]!), { ...log, modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 0 }, onTrace(event) {
    log.onTrace(event);
    if (event.type === "turn_settled") (++settled === 1 ? first : second).resolve();
  } });
  const input = new PassThrough(), output = new Writable({ write(chunk, _encoding, done) { rendered += chunk.toString(); done(); } });
  const controller = new AbortController();
  const chat = runChat(session, { input, output, diagnostics: new PassThrough(), signal: controller.signal, onInterrupt: () => controller.abort() });
  void chat.catch(() => {});
  t.after(async () => { input.end(); await chat.catch(() => {}); });
  const pid = await pythonPid(session);
  input.write("quota\n");
  await Promise.race([first.promise, chat]);
  assert.equal(await pythonPid(session), pid);
  input.write("indisponibilité\n");
  await Promise.race([second.promise, chat]);
  assert.equal(await pythonPid(session), pid);
  assert.equal(calls, 2);
  assert.equal(rendered.match(/Provider error/g)?.length, 2);
  assert.doesNotMatch(rendered, /diagnostic fournisseur privé/);
  const events = log.events();
  const failures = events.filter(event => event.type === "assistant_message" && event.data.stopReason === "error");
  assert.equal(failures.length, 2);
  for (const failure of failures) {
    assert.ok(failure.turnId);
    assert.equal(events.find(event => event.turnId === failure.turnId && event.type === "turn_settled")?.data.reusable, true);
  }
  input.end(); await chat;
});

test("un kernel Python mort ferme toujours la session", { timeout: 10000 }, async t => {
  const ready = deferred();
  let calls = 0;
  const session = await start(t, model => ++calls === 1
    ? cell(model, "import asyncio\nprint('cellule prête', flush=True)\nawait asyncio.sleep(60)", "fatal")
    : reply(model, "fin du tour"),
    { onTrace: onStdout("main", "cellule prête", ready.resolve) });
  const pid = await pythonPid(session);
  const turn = assert.rejects(session.runTurn("tuer pendant la cellule"), /Python is unavailable/);
  await ready.promise;
  assert.ok(session.runtime.activeCellId);
  const started = performance.now();
  assert.equal(session.runtime.process.kill("SIGKILL"), true);
  await turn;
  assertStopTime(t, started);
  assert.equal(session.closed, true);
  assert.equal(session.runtime.process.pid, pid);
  assertGone(pid);
  await assert.rejects(session.runTurn("réessayer"), /Session closed/);
});

test("arrêter un tour pendant une longue cellule Python garde le contexte", { timeout: 10000 }, async t => {
  const ready = deferred();
  let calls = 0;
  const session = await start(t, model => {
    switch (++calls) {
      case 1: return cell(model, "saved = 42", "save");
      case 2: return reply(model, "variable initialisée");
      case 3: return cell(model, "import asyncio\nprint('sommeil en cours', flush=True)\nawait asyncio.sleep(60)\nsaved = -1", "sleep");
      default: return reply(model, "tour suivant");
    }
  }, { onTrace: onStdout("main", "sommeil en cours", ready.resolve) });
  const pid = await pythonPid(session);
  assert.equal(await session.runTurn("initialiser"), "variable initialisée");
  const history = structuredClone(session.agent.state.messages);
  const turn = assert.rejects(session.runTurn("cellule longue"), /Turn interrupted/);
  await ready.promise;
  assert.ok(session.runtime.activeCellId);
  const started = performance.now();
  session.interrupt();
  await turn;
  assertStopTime(t, started);
  assert.equal(await pythonPid(session, "assert saved == 42"), pid);
  assert.deepEqual(session.agent.state.messages.slice(0, history.length), history);
  assert.equal(session.agent.state.isStreaming, false);
  assert.equal(await session.runTurn("poursuivre"), "tour suivant");
});

test("arrêter un tour pendant qu'un worker travaille annule le worker et garde le principal", { timeout: 10000 }, async t => {
  const workerReady = deferred(), parentWaiting = deferred();
  const observeWorker = onStdout("child:1", "travail en cours", workerReady.resolve);
  let workerPid: number | undefined, workerStatus: unknown, mainId: string | undefined;
  const session = await start(t, (model, _context, options) => options?.sessionId === mainId
    ? cell(model, "h = await task.spawn('attendre', name='long')\nawait task.wait(h, timeout=30)", "collect")
    : cell(model, "import asyncio\nprint('travail en cours', flush=True)\nawait asyncio.sleep(60)", "worker"),
  { onAgent(agent, id, runtime) { if (id === "main") mainId = agent.sessionId; else workerPid = runtime.process.pid; },
    onTrace(event) {
      observeWorker(event);
      const runtime = event.event as { event?: string; data?: { type?: string } } | undefined;
      if (event.agentId === "main" && event.type === "runtime_event" && runtime?.event === "host_request" && runtime.data?.type === "task.wait") parentWaiting.resolve();
      if (event.agentId === "child:1" && event.type === "agent_settled") workerStatus = event.status;
    } });
  const pid = await pythonPid(session);
  const turn = assert.rejects(session.runTurn("attendre le worker"), /Turn interrupted/);
  await Promise.all([workerReady.promise, parentWaiting.promise]);
  assert.ok(workerPid);
  assert.equal(session.runtime.hasActiveHostRequest, true);
  assert.doesNotThrow(() => process.kill(workerPid!, 0));
  const started = performance.now();
  session.interrupt();
  await turn;
  assertStopTime(t, started);
  assert.equal(workerStatus, "cancelled");
  assertGone(workerPid);
  assert.equal(await pythonPid(session), pid);
});

class TestTerminal implements Terminal {
  columns = 100;
  rows = 30;
  kittyProtocolActive = false;
  input!: (data: string) => void;
  onWrite?: (text: string) => void;
  stopped = false;
  start(input: (data: string) => void) { this.input = input; }
  stop() { this.stopped = true; }
  async drainInput() {}
  write(text: string) { this.onWrite?.(text); }
  moveBy() {} hideCursor() {} showCursor() {} clearLine() {} clearFromCursor() {} clearScreen() {} setTitle() {} setProgress() {} setProgramStatus() {}
}

test("Ctrl+C arrête le tour, un second Ctrl+C rapproché quitte", { timeout: 10000 }, async t => {
  const terminal = new TestTerminal(), input = new PassThrough(), output = new PassThrough();
  const controller = new AbortController(), ready = deferred<AbortSignal>();
  const returned = deferred(), resumed = deferred(), exitHint = deferred();
  terminal.onWrite = text => {
    if (text.includes("Turn interrupted.")) returned.resolve();
    if (text.includes("conversation reprise")) resumed.resolve();
    if (text.includes("Ctrl+C again to quit")) exitHint.resolve();
  };
  let exitCode: number | undefined, calls = 0;
  const onInterrupt = (code: number) => { exitCode = code; controller.abort(); };
  const ui = new ChatUI({ terminal: true, terminalAdapter: terminal, output, onInterrupt });
  const session = await start(t, (model, _context, options) => {
    if (++calls > 1) return reply(model, "conversation reprise");
    const signal = options!.signal!;
    ready.resolve(signal);
    return waitForInterrupt(model, signal);
  }, { onAgent: (agent, id, runtime) => ui.attach(agent, id, runtime), onTrace: ui.trace });
  const pid = await pythonPid(session);
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: controller.signal, ui, onInterrupt: () => onInterrupt(130) });
  void chat.catch(() => {});
  t.after(async () => { controller.abort(); input.end(); await chat.catch(() => {}); });
  terminal.input("attendre"); terminal.input("\r");
  const signal = await ready.promise;
  const started = performance.now();
  terminal.input("\x03");
  await returned.promise;
  assertStopTime(t, started);
  assert.equal(signal.aborted, true);
  assert.equal(exitCode, undefined);
  assert.equal(await pythonPid(session), pid);
  assert.match(ui.screenLines().join("\n"), /Turn interrupted\./);
  terminal.input("reprendre"); terminal.input("\r");
  await resumed.promise;
  assert.equal(await pythonPid(session), pid);
  assert.match(ui.screenLines().join("\n"), /conversation reprise/);
  const firstIdlePress = performance.now();
  terminal.input("\x03");
  assert.equal(exitCode, undefined);
  await exitHint.promise;
  assert.match(ui.screenLines().join("\n"), /Ctrl\+C again to quit/);
  const exitStarted = performance.now();
  terminal.input("\x03");
  assert.ok(exitStarted - firstIdlePress < 2000);
  await chat;
  assertStopTime(t, exitStarted);
  assert.equal(exitCode, 130);
  assert.equal(terminal.stopped, true);
  assertGone(pid);
});

test("le journal distingue l'arrêt du tour de l'annulation de la session", { timeout: 10000 }, async t => {
  const log = journal(t), ready = deferred();
  let calls = 0;
  const session = await start(t, (model, _context, options) => {
    if (++calls > 1) return reply(model, "message suivant");
    ready.resolve();
    return waitForInterrupt(model, options!.signal!);
  }, log);
  const pid = await pythonPid(session);
  session.interrupt();
  const turn = assert.rejects(session.runTurn("à arrêter"), /Turn interrupted/);
  await ready.promise;
  assert.equal(log.activity(), "running");
  const started = performance.now();
  session.interrupt(); session.interrupt();
  await turn;
  assertStopTime(t, started);
  assert.equal(log.activity(), "idle");
  assert.equal(await session.runTurn("continuer"), "message suivant");
  assert.equal(await pythonPid(session), pid);
  assert.equal(log.activity(), "idle");
  const events = log.events(), interruptions = events.filter(event => event.type === "turn_interrupted");
  assert.equal(interruptions.length, 1);
  const [interruption] = interruptions;
  assert.equal(interruption?.turnId, events.find(event => event.type === "turn_started")?.turnId);
  assert.deepEqual(interruption?.data.reason, { text: "Interruption requested.", truncated: false, redactedChars: 23 });
  assert.equal(events.find(event => event.seq === interruption!.seq + 1)?.type, "turn_settled");
  assert.equal(events.some(event => event.type === "session_cancelled"), false);
});
