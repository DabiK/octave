import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PassThrough, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { runChat } from "../src/chat.ts";
import { renderChatAnswer } from "../src/chat-answer.ts";
import { PIPED_HELP } from "../src/chat-commands.ts";
import { ChatUI } from "../src/chat-ui.ts";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

// Offline transports only, with the real Pi agent and Python process.
const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
const selector = "openai/gpt-4.1-mini";
function message(model: Parameters<StreamFn>[0], text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return { role: "assistant", content: [{ type: "text", text }], stopReason,
    api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
function textStream(waitMs = 0): StreamFn {
  return (model, context) => {
    const stream = createAssistantMessageEventStream();
    void delay(waitMs).then(() => {
      stream.push({ type: "done", reason: "stop", message: message(model, `réponse-${context.messages.filter(m => m.role === "user").length}`) });
      stream.end();
    });
    return stream;
  };
}
function io() {
  const input = new PassThrough();
  let stdout = "", stderr = "";
  const output = new Writable({ write(chunk, _encoding, done) { stdout += chunk.toString(); done(); } });
  const diagnostics = new Writable({ write(chunk, _encoding, done) { stderr += chunk.toString(); done(); } });
  const controller = new AbortController();
  return { input, output, diagnostics, controller, signal: controller.signal, onInterrupt: () => controller.abort(),
    stdout: () => stdout, stderr: () => stderr };
}
function closed(session: AgentSession) {
  assert.equal(session.runtime.usable, false);
  assert.throws(() => process.kill(session.runtime.process.pid!, 0), { code: "ESRCH" });
}

test("chat offline : lignes pipées conservées jusqu'à EOF ; fermeture après deux réponses", async () => {
  const session = await AgentSession.start({ ...access, stream: textStream(10) }, selector);
  const streams = io();
  const chat = runChat(session, streams);
  streams.input.end("premier\nsecond\n");
  await chat;
  assert.equal(streams.stdout(), "réponse-1\nréponse-2\n");
  assert.equal(session.agent.state.messages.filter(m => m.role === "user").length, 2);
  closed(session);
});

test("commandes modèle/effort : erreurs récupérables, aucun tour modèle, /new garde la sélection", async () => {
  const connected = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only" });
  let calls = 0, selected = selector, effort: "low" | "max" = "max";
  const sessions: AgentSession[] = [];
  const factory = async () => {
    const session = await AgentSession.start({ ...connected, stream: (...args) => { calls++; return textStream()(...args); } }, selected, undefined, { effort });
    sessions.push(session); return session;
  };
  const streams = io();
  const chat = runChat(await factory(), { ...streams, modelAccess: connected, createSession: factory,
    onConfigurationChange(session) { selected = `${session.agent.state.model.provider}/${session.agent.state.model.id}`; effort = session.thinking.requestedThinkingLevel as "low" | "max"; } });
  streams.input.end("/model\n/model opencode-go/deepseek-v4.1-flash\n/effort low\n/effort\n/effort wat\n/model openai/nope\n/login openai\n/new\n/exit\n");
  await chat;
  assert.equal(calls, 0);
  assert.match(streams.stdout(), /Connected models/); assert.match(streams.stdout(), /Requested effort: low/);
  assert.match(streams.stdout(), /Invalid effort level/); assert.match(streams.stdout(), /Unknown model/);
  assert.match(streams.stdout(), /requires the interactive TUI/);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1]!.agent.state.model.id, "deepseek-v4.1-flash");
  assert.equal(sessions[1]!.thinking.requestedThinkingLevel, "low");
  assert.ok(sessions.every(s => !s.runtime.usable));
});

test("commande /advisor : affiche, change et coupe l'advisor sans appel, et /new garde le choix", async () => {
  const connected = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only" });
  let calls = 0, advisor: string | undefined;
  const sessions: AgentSession[] = [];
  const factory = async () => {
    const session = await AgentSession.start({ ...connected, stream: (...args) => { calls++; return textStream()(...args); } }, selector, undefined, { advisor });
    sessions.push(session); return session;
  };
  const streams = io();
  const chat = runChat(await factory(), { ...streams, modelAccess: connected, createSession: factory, onConfigurationChange(session) { advisor = session.advisor; } });
  streams.input.end("/advisor\n/advisor openai/nope\n/advisor off\n/advisor openai/gpt-4.1-mini\n/new\n/advisor\n/exit\n");
  await chat;
  assert.equal(calls, 0);
  assert.match(streams.stdout(), /Current: openai\/gpt-6\.3-astra/); assert.match(streams.stdout(), /Unknown model in the Pi catalog: openai\/nope/);
  assert.match(streams.stdout(), /Advisor off\. Workers inherit this setting/); assert.match(streams.stdout(), /Advisor: openai\/gpt-4\.1-mini\. Workers inherit it/);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1]!.advisor, "openai/gpt-4.1-mini");
  assert.match(streams.stdout(), /Current: openai\/gpt-4\.1-mini/);
});

test("chat sans identifiants : /login et /model restent accessibles et un message ne part pas au fournisseur", async () => {
  const empty = createModelAccess();
  let calls = 0;
  const session = await AgentSession.start({ ...empty, stream: (...args) => { calls++; return textStream()(...args); } }, selector, undefined, { allowUnconfiguredModel: true });
  const streams = io();
  const chat = runChat(session, { ...streams, modelAccess: empty });
  streams.input.end("bonjour\n/model\n/effort low\n/exit\n");
  await chat;
  assert.equal(calls, 0); assert.equal(session.agent.state.messages.filter(m => m.role === "user").length, 0);
  assert.match(streams.stdout(), /OPENAI_API_KEY is missing/); assert.match(streams.stdout(), /No provider connected/);
  closed(session);
});

test("chat offline : aide/commandes locales, /quit et /exit ferment sans nouvel appel", async () => {
  for (const exit of ["/exit", "/quit"]) {
    let calls = 0;
    const session = await AgentSession.start({ ...access, stream: (...args) => { calls++; return textStream()(...args); } }, selector);
    const streams = io();
    const chat = runChat(session, streams);
    streams.input.end(`\n/help\n/inconnue\nbonjour\n${exit}\nignoré\n`);
    await chat;
    assert.equal(calls, 1);
    assert.match(streams.stdout(), /With piped input, each line sends a message/);
    assert.doesNotMatch(streams.stdout(), /Ctrl\+|PgUp/, "aucune touche ne sert hors terminal");
    assert.match(streams.stdout(), /réponse-1/);
    assert.match(streams.stderr(), /Unknown command/);
    closed(session);
  }
});

test("chat offline : délai renouvelé par message, aucune expiration pendant l'inactivité", { timeout: 5000 }, async () => {
  const session = await AgentSession.start({ ...access, stream: textStream(120) }, selector);
  const streams = io();
  const chat = runChat(session, { ...streams, requestMs: 200 });
  await delay(260); // Longer than the per-message deadline, before any input.
  assert.equal(session.runtime.usable, true);
  streams.input.end("un\ndeux\ntrois\n/exit\n");
  await chat; // Three 120ms messages exceed one 200ms conversation timer.
  assert.equal(streams.stdout(), "réponse-1\nréponse-2\nréponse-3\n");
  closed(session);
});

test("chat offline : timeout et annulation active ferment, sans réponse de secours", async () => {
  for (const mode of ["timeout", "interrupt"]) {
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const stream: StreamFn = (model, _context, options) => {
      const events = createAssistantMessageEventStream();
      options?.signal?.addEventListener("abort", () => {
        events.push({ type: "error", reason: "aborted", error: message(model, "", "aborted") }); events.end();
      }, { once: true });
      started();
      return events;
    };
    const session = await AgentSession.start({ ...access, stream }, selector);
    const streams = io();
    const chat = runChat(session, { ...streams, requestMs: mode === "timeout" ? 30 : 1000 });
    const rejected = assert.rejects(chat);
    streams.input.write("attendre\n");
    await ready;
    if (mode === "interrupt") streams.onInterrupt();
    await rejected;
    assert.equal(streams.stdout(), "");
    closed(session);
  }
});

test("chat offline : Ctrl-C readline pendant l'inactivité quitte proprement", async () => {
  const session = await AgentSession.start({ ...access, stream: textStream() }, selector);
  const streams = io();
  const chat = runChat(session, { ...streams, terminal: true });
  streams.input.write("\x03");
  await chat;
  assert.equal(streams.signal.aborted, true);
  assert.equal(session.agent.state.messages.filter(m => m.role === "user").length, 0);
  closed(session);
});

test("rendu : statut et lacunes déclarés, texte/source lisibles, aucun JSON deviné", () => {
  assert.equal(renderChatAnswer('{"status":"done"}'), '{"status":"done"}');
  for (const status of ["partial", "blocked"] as const) {
    assert.equal(renderChatAnswer("ignored", { status, artifact: { answer: "utile" }, checks: ["lu"], remaining: ["manque"] }),
      `[${status}]\nutile\nChecks: lu\nRemaining: manque`);
  }
  assert.equal(renderChatAnswer("ignored", { status: "done", artifact: { source: "print(42)" }, checks: [], remaining: [] }), "[done]\nprint(42)");
});

test("chat /new : fermeture avant factory, nouveau PID/identité, historique et namespace réellement neufs", async () => {
  const sessions: AgentSession[] = [];
  let factoryCalls = 0, namespaceWasFresh = false;
  let current: AgentSession;
  const stream: StreamFn = (model, context) => {
    assert.equal(context.messages.filter(m => m.role === "user").length, 1, "history starts empty for each session");
    const events = createAssistantMessageEventStream();
    void current.runtime.execute("print('marker' in globals())").then(cell => {
      namespaceWasFresh ||= cell.stdout === "False\n";
      events.push({ type: "done", reason: "stop", message: message(model, "réponse-unique") }); events.end();
    });
    return events;
  };
  current = await AgentSession.start({ ...access, stream }, selector);
  sessions.push(current);
  await current.runtime.execute("marker = 'old-namespace'");
  const streams = io();
  const chat = runChat(current, { ...streams, createSession: async signal => {
    ++factoryCalls;
    closed(current);
    current = await AgentSession.start({ ...access, stream }, selector, signal);
    sessions.push(current);
    return current;
  } });
  streams.input.end("avant\n/new\naprès\n/exit\n");
  await chat;
  assert.equal(factoryCalls, 1);
  assert.notEqual(sessions[0]!.agent.sessionId, sessions[1]!.agent.sessionId);
  assert.notEqual(sessions[0]!.runtime.process.pid, sessions[1]!.runtime.process.pid);
  assert.equal(namespaceWasFresh, true);
  assert.match(streams.stdout(), /New context/);
  for (const session of sessions) closed(session);
});

test("chat commandes locales : /new sans factory, /compact absent, /vars sans appel modèle", async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...access, stream: (...args) => { ++calls; return textStream()(...args); } }, selector);
  await session.runtime.execute("answer = 42");
  const streams = io();
  const chat = runChat(session, streams);
  streams.input.end("/new\n/vars\n/compact\n/compact status\nbonjour\n/exit\n");
  await chat;
  assert.equal(calls, 1);
  assert.match(streams.stdout(), /No session factory/);
  assert.match(streams.stdout(), /answer · int · 42/);
  assert.match(streams.stdout(), /Compaction disabled/);
  assert.match(streams.stdout(), /réponse-1/);
  closed(session);
});

test("chat /vars : un Python retenu par une tâche de fond garde la conversation et ses variables", { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-chat-vars-")), free = join(root, "libre"), held = join(root, "pris");
  const traces: { type: string; cellId?: unknown }[] = [];
  const session = await AgentSession.start({ ...access, stream: textStream() }, selector, undefined, { onTrace: event => { traces.push(event); } });
  t.after(async () => { writeFileSync(free, ""); await session.close(); rmSync(root, { recursive: true, force: true }); });
  // Aucune cellule n'est active : seule une tâche asyncio, dans un appel synchrone, retient la boucle de Python. Ses tours à vide laissent finir la cellule qui la lance.
  await session.runtime.execute(`import asyncio, os, time\nanswer = 42\nasync def retenir():\n    for _ in range(50): await asyncio.sleep(0)\n    open(${JSON.stringify(held)}, "w").close()\n    while not os.path.exists(${JSON.stringify(free)}): time.sleep(0.02)\ntache = asyncio.create_task(retenir())`);
  while (!existsSync(held)) await delay(5);
  const streams = io(), cells = () => traces.filter(event => event.cellId !== undefined).length, before = cells();
  const chat = runChat(session, streams);
  streams.input.write("/vars\nbonjour\n");
  while (!/réponse-1/.test(streams.stdout())) { assert.equal(session.runtime.usable, true, "Python est vivant"); await delay(5); }
  assert.match(streams.stdout(), /Python is busy with background work\. Try again later\./);
  writeFileSync(free, "");
  while (session.runtime.hasBackground) await delay(5);
  assert.equal(cells(), before, "la lecture ne montre aucune cellule");
  streams.input.end("/vars\n/exit\n");
  await chat;
  assert.match(streams.stdout(), /answer · int · 42/);
  closed(session);
});

test("chat /new échoué : ancien kernel fermé, aucun repli sur le vieux contexte", async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...access, stream: (...args) => { ++calls; return textStream()(...args); } }, selector);
  const streams = io();
  const chat = runChat(session, { ...streams, createSession: async () => { closed(session); throw new Error("factory-failed"); } });
  streams.input.end("/new\nmessage-interdit\n");
  await assert.rejects(chat, /factory-failed/);
  assert.equal(calls, 0);
  closed(session);
});

test("chat /compact configuré : demande pending vraie, aucun appel de synthèse hors d'une requête", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const path = await mkdtemp(join(tmpdir(), "harness-tui-compact-"));
  let calls = 0;
  const session = await AgentSession.start({ ...access, stream: (...args) => { ++calls; return textStream()(...args); } }, selector,
    undefined, { compaction: { directory: join(path, "archive"), objective: "test local" } });
  try {
    const streams = io();
    const chat = runChat(session, streams);
    streams.input.end("/compact\n/compact status\n/exit\n");
    await chat;
    assert.equal(calls, 0);
    assert.equal(session.compaction!.status().status, "pending");
    assert.equal(session.compaction!.status().current, null);
    assert.match(streams.stdout(), /Compaction requested for the next request/);
    assert.match(streams.stdout(), /Compaction · pending · \d+%/);
  } finally { await session.close(); await rm(path, { recursive: true, force: true }); }
});

test("chat sans délai par défaut : horloge avancée au-delà de 180s, puis réponse et EOF propres", async t => {
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let requestSignal: AbortSignal | undefined;
  const stream: StreamFn = (model, _context, options) => {
    requestSignal = options?.signal;
    const events = createAssistantMessageEventStream();
    release = () => { events.push({ type: "done", reason: "stop", message: message(model, "après-180s") }); events.end(); };
    started();
    return events;
  };
  const session = await AgentSession.start({ ...access, stream }, selector);
  const streams = io();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const chat = runChat(session, streams);
    streams.input.end("attendre\n");
    await ready;
    t.mock.timers.tick(180_001);
    assert.equal(requestSignal?.aborted, false);
    // Restore native lifecycle timers before closing Python.
    t.mock.timers.reset();
    release();
    await chat;
    assert.equal(streams.stdout(), "après-180s\n");
    closed(session);
  } finally { t.mock.timers.reset(); await session.close(); }
});

test("délai explicite invalide refusé sans appel et avec nettoyage", async () => {
  for (const requestMs of [0, -1, 0.5, NaN, Infinity, 2_147_483_648]) {
    let calls = 0;
    const session = await AgentSession.start({ ...access, stream: (...args) => { calls++; return textStream()(...args); } }, selector);
    await assert.rejects(runChat(session, { ...io(), requestMs }), /requestMs/);
    assert.equal(calls, 0);
    closed(session);
  }
});

test("chat /compact status distingue la demande de sortie de l’usage observé et des annulations", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "octave-summary-usage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const cancelled of [false, true]) {
    const session = await AgentSession.start({ ...access, stream: textStream() }, selector, undefined, {
      compaction: { directory: join(root, String(cancelled)), objective: "Contrôle", keepRecentTokens: 1, timeoutMs: 40 },
    });
    try {
      const service = session.compaction!;
      await service.handle({ type: "compaction.compact" });
      await service.transform([
        { role: "user", content: "Bonjour", timestamp: 0 },
        message(session.agent.state.model, "a".repeat(20000)),
        { role: "user", content: "Suite", timestamp: 1 },
      ], undefined, async () => {
        if (cancelled) return new Promise<AssistantMessage>(() => {});
        const result = message(session.agent.state.model, "PRIVE-NE-PAS-AFFICHER");
        result.usage = { ...result.usage, input: 128, output: 6697, reasoning: 4785, totalTokens: 6825 };
        return result;
      });
      const streams = io();
      const chat = runChat(session, streams);
      streams.input.end("/compact status\n/exit\n");
      await chat;
      assert.match(streams.stdout(), /4096 tokens requested/);
      assert.match(streams.stdout(), cancelled ? /unknown output/ : /6697 tokens observed.*exceeded requested length/);
      assert.doesNotMatch(streams.stdout(), /PRIVE-NE-PAS-AFFICHER/);
      assert.equal(service.status().status, cancelled ? "refused" : "published");
    } finally { await session.close(); }
  }
});

test("hors terminal, les cellules gardent leur numéro et un refus n'affiche que sa raison", async () => {
  const streams = io(), ui = new ChatUI({ output: streams.output, terminal: false, onInterrupt() {} });
  ui.trace({ type: "cell_start", cellId: "boot", phase: "bootstrap", code: "import interne" });
  ui.trace({ type: "cell_start", cellId: "1", code: "valeur = 1" });
  ui.showCells(); ui.showCells(1);
  ui.refused("message de la personne", "Access not configured.");
  assert.match(streams.stdout(), /2\/128 retained[^]*#1 · Main · boot[^]*#2 · Main · 1/);
  assert.match(streams.stdout(), /\[code\]\nimport interne/);
  assert.match(streams.stdout(), /Access not configured\.\n$/);
  assert.doesNotMatch(streams.stdout(), /message de la personne/);
  ui.close();
});

test("hors terminal, /logout du fournisseur courant revérifie l'accès", async () => {
  let checks = 0;
  const modelAccess = { ...access, async logout() {} };
  const session = await AgentSession.start({ ...modelAccess, stream: textStream() }, selector);
  const streams = io(), ui = new ChatUI({ output: streams.output, terminal: false, onInterrupt() {} });
  const chat = runChat(session, { ...streams, ui, modelAccess, async verifyAccess() { checks++; return { state: "missing", note: `contrôle ${checks}` }; } });
  streams.input.end("/logout openai\n/exit\n");
  await chat;
  assert.match(streams.stdout(), /Disconnected \(openai\)\.[^]*contrôle 2/);
  closed(session);
});

test("hors terminal, l'aide ne cite que des commandes qui répondent", async () => {
  const session = await AgentSession.start({ ...access, stream: textStream() }, selector);
  const streams = io(), ui = new ChatUI({ output: streams.output, terminal: false, onInterrupt() {} });
  const chat = runChat(session, { ...streams, ui, modelAccess: access });
  const names = PIPED_HELP.match(/^\/\w+/gm)!;
  assert.ok(names.length > 8);
  streams.input.end(`${names.slice(0, -1).join("\n")}\n/settings\n${names.at(-1)}\n`);
  await chat;
  assert.match(streams.stdout(), /Display settings require the TUI/);
  assert.doesNotMatch(streams.stdout(), /Unknown command/);
  assert.match(streams.stdout(), /\/effort off\|minimal/);
  closed(session);
});
