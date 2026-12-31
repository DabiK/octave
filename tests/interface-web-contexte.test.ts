import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { WebSocket as WsClient } from "ws";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { compactionChoices, contextRows, formatTokens, gaugeLabel } from "../gui/src/lib/context.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { interactiveCompaction } from "../src/cli-options.ts";
import { contextSize } from "../src/compaction/context.ts";
import { CompactionService, MIN_COMPACT_AT } from "../src/compaction/service.ts";
import { contextParts } from "../src/context-breakdown.ts";
import { createEngineControl } from "../src/engine/control.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { readPreferences, writePreferences } from "../src/preferences.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

// Aucun réseau : la vérification d'accès est remplacée.
const catalog = { ...createModelAccess({ OPENAI_API_KEY: "test-only" }), async verifyAccess() { return { state: "verified" as const }; } };
const selector = "openai/gpt-4.1-mini";
const timeout = { timeout: 60000 };
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(check: () => boolean): Promise<void> { for (let tries = 0; !check(); tries++) { if (tries > 400) throw new Error("Attente dépassée."); await tick(); } }

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  send(json: string): void { this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
  ack(id: string) { return this.frames.find((frame): frame is Extract<EngineMessage, { type: "ack" }> => frame.type === "ack" && frame.id === id); }
}

function respond(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], tokens: number, stopReason: "stop" | "toolUse") {
  const part = Math.floor(tokens / 4);
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: part, cacheRead: part, cacheWrite: part, output: tokens - 3 * part, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  events.push({ type: "done", message, reason: stopReason });
  events.end();
  return events;
}
const hello = (sessionId = "s1") => ({ type: "hello", protocol: 1, schemaVersion: 1, sessionId, model: "openai/gpt-essai", activity: "idle" }) as Frame;
const event = (seq: number, type: string, data: Record<string, unknown>, agentId = "main") =>
  ({ type: "event", event: { seq, at: "", turnId: "s1:1", type, agentId, data } }) as Frame;
const partsOf = (parts: { id: string; tokens: number; count: number }[]) => Object.fromEntries(parts.map(part => [part.id, part]));

test("la zone de saisie dit les jetons utilisés et la fenêtre du modèle", () => {
  const state = initialState();
  reduce(state, hello());
  assert.equal(gaugeLabel(state.session!), "Context");
  reduce(state, event(1, "context_gauge", { tokens: 117_900, window: 400_000, percent: 29, source: "usage" }));
  assert.deepEqual(state.session?.gauge, { tokens: 117_900, window: 400_000, percent: 29, source: "usage" });
  assert.equal(state.session?.contextPercent, 29);
  assert.equal(gaugeLabel(state.session!), "117.9 k / 400 k · 29%");
  reduce(state, event(2, "context_gauge", { tokens: 9_000, window: 128_000, percent: 7, source: "estimate" }, "child:1"));
  assert.equal(state.session?.gauge?.tokens, 117_900, "la jauge d'un worker ne change rien");
  reduce(state, event(3, "compaction_finished", { trigger: "net", before: { tokens: 340_000, window: 400_000, percent: 85, source: "usage" },
    after: { tokens: 21_400, window: 400_000, percent: 5, source: "estimate" } }));
  assert.deepEqual(state.session?.gauge, { tokens: 21_400, window: 400_000, percent: 5, source: "estimate" });
  assert.equal(gaugeLabel(state.session!), "21.4 k / 400 k · 5%");
  // Un journal qui ne porte que le pourcentage garde l'ancien affichage.
  const old = initialState();
  reduce(old, hello());
  reduce(old, event(1, "context_gauge", { percent: 62 }));
  assert.equal(old.session?.gauge, undefined);
  assert.equal(gaugeLabel(old.session!), "Context 62%");
  assert.deepEqual([850, 1_000, 117_949, 400_000, 1_000_000, 1_048_576].map(formatTokens), ["850", "1 k", "117.9 k", "400 k", "1 M", "1.05 M"]);
  assert.equal(state.dropped + old.dropped, 0);
});

test("le moteur répartit le contexte du principal en compteurs seulement", timeout, async t => {
  // La mesure est pure : chaque portion compte ses caractères, la somme rejoint l'estimation du dépôt.
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const assistant = (content: AssistantMessage["content"]): AgentMessage => ({ role: "assistant", content, api: "openai-responses", provider: "openai", model: "m", stopReason: "stop", timestamp: 1, usage });
  const summary: AgentMessage = { role: "user", content: "[Synthèse] " + "s".repeat(300), timestamp: 0 };
  const messages: AgentMessage[] = [
    { role: "system", content: "I".repeat(4000), toolsAdded: [{ name: "python_repl", description: "D".repeat(800), parameters: { type: "object" } }], timestamp: 1 } as AgentMessage,
    { role: "user", content: "U".repeat(400), timestamp: 1 },
    summary,
    assistant([{ type: "thinking", thinking: "T".repeat(1200) }, { type: "text", text: "A".repeat(200) }, { type: "toolCall", id: "c1", name: "python_repl", arguments: { code: "C".repeat(600) } }]),
    { role: "toolResult", toolCallId: "c1", toolName: "python_repl", content: [{ type: "text", text: "R".repeat(2000) }], isError: false, timestamp: 1 },
    assistant([{ type: "toolCall", id: "c2", name: "python_repl", arguments: { code: "C".repeat(100) } }]),
    { role: "toolResult", toolCallId: "c2", toolName: "python_repl", content: [{ type: "text", text: "R".repeat(100) }], isError: false, timestamp: 1 },
    assistant([{ type: "text", text: "A".repeat(300) }]),
  ];
  const measured = contextParts(messages, new Set([summary]));
  assert.deepEqual(measured.map(part => [part.id, part.count]), [["system", 1], ["tools", 1], ["user", 1], ["assistant", 2], ["thinking", 1],
    ["tool_calls", 2], ["tool_results", 2], ["summary", 1]]);
  const byId = partsOf(measured);
  assert.ok(byId.system!.tokens >= 1000 && byId.system!.tokens < 1050 && byId.tools!.tokens >= 200 && byId.tools!.tokens < 230);
  assert.ok(byId.thinking!.tokens >= 300 && byId.thinking!.tokens < 320 && byId.tool_results!.tokens > 525 && byId.summary!.tokens >= 75);
  const sum = measured.reduce((total, part) => total + part.tokens, 0);
  assert.ok(Math.abs(sum - contextSize(messages).estimatedTokens) <= measured.length, "les portions rejoignent l'estimation du contexte entier");

  const root = mkdtempSync(join(tmpdir(), "octave-contexte-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  let calls = 0;
  const stream: StreamFn = model => ++calls === 1
    ? respond(model, [{ type: "toolCall", id: "outil-1", name: "python_repl", arguments: { code: "print('SORTIE-PRIVEE-' + 'z' * 400)" } }], 900, "toolUse")
    : respond(model, [{ type: "text", text: "REPONSE-PRIVEE terminée." }], 1200, "stop");
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { resourceDiscovery: "none", onAgent: log.onAgent, onTrace: log.onTrace });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  assert.equal(await session.runTurn("DEMANDE-PRIVEE : lance la cellule."), "REPONSE-PRIVEE terminée.");

  let release = () => {};
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fini"); }) }, log);
  const asker = new Peer(), other = new Peer();
  hub.attach(asker);
  hub.attach(other);
  const replayed = other.frames.length;
  hub.handle(asker, JSON.stringify({ type: "context", id: "a" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "a", ok: false, reason: "The context breakdown is unavailable on this engine." });
  hub.bindContext(() => session.context());
  // Lecture de l'état JavaScript : elle reste possible pendant un tour.
  hub.handle(asker, JSON.stringify({ type: "send", id: "s", text: "encore" }));
  await tick();
  hub.handle(asker, JSON.stringify({ type: "context", id: "b" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "b", ok: true });
  const frame = asker.frames.at(-2) as Extract<EngineMessage, { type: "context" }>;
  assert.deepEqual([frame.type, frame.request], ["context", "b"]);
  const view = frame.context, parts = partsOf(view.parts);
  assert.deepEqual(view.parts.map(part => [part.id, part.count]), [["system", 1], ["tools", 1], ["user", 1], ["assistant", 1], ["thinking", 0],
    ["tool_calls", 1], ["tool_results", 1], ["summary", 0]]);
  assert.ok(parts.system!.tokens > 100 && parts.tools!.tokens > 20 && parts.tool_results!.tokens > 100 && parts.user!.tokens > 5);
  // Sans compaction, aucun usage n'est suivi : le total est l'estimation, dans la fenêtre du modèle.
  const estimated = view.parts.reduce((total, part) => total + part.tokens, 0), window = session.agent.state.model.contextWindow;
  assert.deepEqual([view.tokens, view.window, view.percent, view.source], [estimated, window, Math.round(estimated / window * 100), "estimate"]);
  assert.deepEqual(view.compaction, { enabled: false });
  const wire = JSON.stringify(frame);
  for (const secret of ["DEMANDE-PRIVEE", "REPONSE-PRIVEE", "SORTIE-PRIVEE", "python_repl", "print("]) assert.ok(!wire.includes(secret), `aucun contenu dans la trame : ${secret}`);
  assert.equal(other.frames.length, replayed + other.frames.slice(replayed).filter(item => item.type === "event").length, "l'autre client ne reçoit que le journal");
  assert.ok(!other.frames.some(item => item.type === "context"));
  release();
  await hub.waitForTurn();
  assert.deepEqual(parseCommand(JSON.stringify({ type: "context", id: "c" })), { type: "context", id: "c" });
});

test("la page range la répartition et la ramène au total mesuré", () => {
  const state = initialState();
  reduce(state, hello());
  const context = { tokens: 120_000, window: 400_000, percent: 30, source: "usage", compaction: { enabled: true, compactAt: 331_808, compacted: 12 },
    parts: [{ id: "system", tokens: 5_000, count: 1 }, { id: "tools", tokens: 1_000, count: 1 }, { id: "user", tokens: 2_000, count: 4 }, { id: "assistant", tokens: 8_000, count: 9 },
      { id: "thinking", tokens: 0, count: 0 }, { id: "tool_calls", tokens: 4_000, count: 20 }, { id: "tool_results", tokens: 78_000, count: 20 }, { id: "summary", tokens: 2_000, count: 1 },
      { id: "inconnue", tokens: 10, count: 1 }, { id: "user", tokens: -3, count: 1 }, "illisible"] };
  const frame = parseFrame(JSON.stringify({ type: "context", request: "r", context }))!;
  assert.equal(frame.type, "context");
  reduce(state, frame);
  const kept = state.context!;
  assert.deepEqual(kept.parts.map(part => part.id), ["system", "tools", "user", "assistant", "thinking", "tool_calls", "tool_results", "summary"]);
  assert.deepEqual(kept.compaction, { enabled: true, compactAt: 331_808, compacted: 12 });
  const view = contextRows(kept);
  // 100 000 jetons estimés pour 120 000 mesurés : chaque portion est ramenée au total, l'espace libre complète la fenêtre.
  assert.deepEqual(view.rows.map(row => [row.id, row.label, row.tokens, row.count]), [
    ["system", "System prompt", 6_000, 1], ["tools", "Tool definitions", 1_200, 1], ["user", "User messages", 2_400, 4],
    ["assistant", "Assistant responses", 9_600, 9], ["tool_calls", "Tool calls", 4_800, 20], ["tool_results", "Tool results (cells)", 93_600, 20],
    ["summary", "Compaction summary", 2_400, 1]]);
  assert.equal(view.rows.reduce((total, row) => total + row.tokens, 0), 120_000);
  assert.deepEqual([view.free, view.freePercent, view.scaled], [280_000, 70, true]);
  assert.equal(view.rows.find(row => row.id === "tool_results")?.percent, 23.4);
  assert.match(view.note, /estimate/);
  assert.match(view.note, /provider/);
  // Total lui-même estimé : rien n'est ramené, et la page le dit.
  const rough = contextRows({ ...kept, tokens: 100_000, percent: 25, source: "estimate" });
  assert.equal(rough.rows.find(row => row.id === "system")?.tokens, 5_000);
  assert.ok(!/provider/.test(rough.note) && /estimate/.test(rough.note));
  assert.equal(contextRows({ ...kept, tokens: 500_000 }).free, 0, "un total au-delà de la fenêtre ne donne pas d'espace négatif");

  assert.equal(parseFrame(JSON.stringify({ type: "context", request: "r", context: { tokens: "x", window: 1, parts: [] } })), undefined);
  assert.equal(parseFrame(JSON.stringify({ type: "context", context })), undefined);
  reduce(state, hello("s2"));
  assert.equal(state.context, undefined, "une autre session repart sans répartition");
  assert.equal(state.dropped, 0);
});

function compacting(t: TestContext, window: number) {
  const root = mkdtempSync(join(tmpdir(), "octave-seuil-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const events = (): SessionEvent[] => readFileSync(log.path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const access = (stream: StreamFn) => ({ ...catalog, stream, resolve: (name: string) => ({ ...catalog.resolve(name), contextWindow: window }) });
  // Les sessions se ferment avant le journal, et le journal avant la suppression de son dossier.
  const sessions: AgentSession[] = [];
  t.after(async () => {
    try { for (const session of sessions) await session.close(); log.finish("finished"); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  return { root, log, events, access, sessions };
}

test("le seuil de compactage automatique se règle pour la session", timeout, async t => {
  const window = 40_000, f = compacting(t, window);
  const summaries: number[] = [];
  const stream: StreamFn = (model, _context, options) => {
    if (options?.sessionId?.endsWith(":compaction")) { summaries.push(1); return respond(model, [{ type: "text", text: "Passation au seuil choisi." }], 100, "stop"); }
    return respond(model, [{ type: "text", text: "Tour terminé " + "x".repeat(40_000) }], 20_000, "stop");
  };
  const session = await AgentSession.start(f.access(stream), selector, undefined, { resourceDiscovery: "none",
    compaction: interactiveCompaction(true, f.log.directory, "on", {})!, onAgent: f.log.onAgent, onTrace: f.log.onTrace });
  f.sessions.push(session);
  const control = createEngineControl({ access: f.access(stream), session: () => session, authDirectory: join(f.root, "reglages"),
    signal: new AbortController().signal, check: { state: "verified" } });
  const automatic = 34_000;
  assert.deepEqual((await control.settings()).compaction, { enabled: true, window, compactAt: automatic, automatic });
  await session.runTurn("Premier tour.");
  assert.equal(summaries.length, 0, "20 000 jetons restent sous le seuil d'origine");

  await control.configure({ compactAt: 16_000 });
  assert.deepEqual((await control.settings()).compaction, { enabled: true, window, compactAt: 16_000, automatic, chosen: 16_000 });
  const gauge = session.compaction!.occupation();
  assert.deepEqual([gauge.window, gauge.source], [window, "usage"], "la jauge garde la fenêtre du modèle");
  assert.ok(gauge.tokens >= 16_000);
  const before = session.context();
  assert.deepEqual([before.tokens, before.window, before.source, before.compaction], [gauge.tokens, window, "usage", { enabled: true, compactAt: 16_000, compacted: 0 }]);
  await session.runTurn("Second tour.");
  assert.equal(summaries.length, 1);
  assert.equal(f.events().find(item => item.type === "compaction_finished")?.data.trigger, "net", "le filet se déclenche dès le seuil choisi");
  const after = session.context(), parts = partsOf(after.parts);
  assert.deepEqual([parts.summary!.count >= 1, after.compaction.compacted! >= 1, after.compaction.compactAt], [true, true, 16_000]);
  assert.ok(parts.summary!.tokens > 5);

  await assert.rejects(control.configure({ compactAt: MIN_COMPACT_AT - 1 }), AgentRunError);
  await assert.rejects(control.configure({ compactAt: 1.5 }), AgentRunError);
  assert.equal(session.compaction!.thresholds.chosen, 16_000, "une valeur refusée ne change rien");
  // Un seuil au-delà de celui d'origine est borné par la fenêtre du modèle ; zéro rend le seuil d'origine.
  await control.configure({ compactAt: 900_000 });
  assert.deepEqual((await control.settings()).compaction, { enabled: true, window, compactAt: automatic, automatic, chosen: 900_000 });
  await control.configure({ compactAt: 0 });
  assert.deepEqual((await control.settings()).compaction, { enabled: true, window, compactAt: automatic, automatic });

  // Le moteur refuse le réglage pendant un tour, comme le modèle et l'effort.
  let release = () => {};
  const calls: unknown[] = [];
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fini"); }) }, f.log);
  hub.bindControl({ ...control, async configure(change) { calls.push(change); } });
  const peer = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "configure", id: "a", compactAt: 20_000 }));
  await until(() => peer.ack("a") !== undefined);
  assert.deepEqual([peer.ack("a"), calls], [{ type: "ack", id: "a", ok: true }, [{ compactAt: 20_000 }]]);
  hub.handle(peer, JSON.stringify({ type: "configure", id: "mauvais", compactAt: "20000" }));
  assert.equal(peer.ack("mauvais")?.ok, false);
  hub.handle(peer, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  await tick();
  hub.handle(peer, JSON.stringify({ type: "configure", id: "b", compactAt: 20_000 }));
  assert.deepEqual(peer.ack("b"), { type: "ack", id: "b", ok: false, reason: "Wait for the turn to finish before changing the compaction threshold." });
  assert.equal(calls.length, 1);
  release();
  await hub.waitForTurn();

  // Sans compaction : la session l'annonce au lieu d'offrir un réglage sans effet.
  const model = catalog.resolve(selector);
  const plain = { closed: false, agent: { state: { model } }, thinking: session.thinking, compaction: undefined, async waitForResumeSave() {},
    configure: AgentSession.prototype.configure };
  const bare = createEngineControl({ access: catalog, session: () => plain as unknown as AgentSession, authDirectory: join(f.root, "reglages"),
    signal: new AbortController().signal, check: { state: "verified" } });
  assert.deepEqual((await bare.settings()).compaction, { enabled: false, window: model.contextWindow });
  const off = await AgentSession.start({ ...catalog, stream }, selector, undefined, { resourceDiscovery: "none" });
  f.sessions.push(off);
  assert.throws(() => off.configure({ compactAt: 20_000 }), /Compaction is disabled for this session/);
});

test("le seuil de compactage préféré vaut pour les sessions suivantes", timeout, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-seuil-prefere-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "reglages");
  const control = createEngineControl({ access: catalog, session: () => undefined, authDirectory: directory, signal: new AbortController().signal });
  await control.setDefault({ compactAt: 150_000 });
  assert.deepEqual(readPreferences(directory), { compactAt: 150_000 });
  await assert.rejects(control.setDefault({ compactAt: MIN_COMPACT_AT - 1 }), AgentRunError);
  await assert.rejects(control.setDefault({ compactAt: -5 }), AgentRunError);
  assert.deepEqual(writePreferences(directory, { model: "openai/gpt-4.1" }), { model: "openai/gpt-4.1", compactAt: 150_000 }, "les autres préférences restent");
  assert.deepEqual(parseCommand(JSON.stringify({ type: "set_default", id: "d", compactAt: 150_000 })), { type: "set_default", id: "d", compactAt: 150_000 });
  assert.equal(parseCommand(JSON.stringify({ type: "set_default", id: "d", compactAt: -1 })).type, "ack");

  // Une nouvelle session reçoit la préférence dans sa politique de compaction, bornée par la fenêtre de son modèle.
  const options = (compactAt?: number) => interactiveCompaction(true, join(root, "session"), "on", {}, compactAt)!;
  assert.equal(options(readPreferences(directory).compactAt).percentages?.compactAt, 150_000);
  assert.equal(options().percentages?.compactAt, undefined);
  const service = (window: number, compactAt?: number) => new CompactionService({ ...options(compactAt), directory: mkdtempSync(join(root, "archive-")), contextWindow: window });
  const wide = service(400_000, 150_000);
  assert.deepEqual(wide.thresholds, { adjustable: true, window: 400_000, compactAt: 150_000, automatic: 340_000, chosen: 150_000 });
  assert.equal(wide.occupation().window, 400_000);
  assert.deepEqual(service(400_000).thresholds, { adjustable: true, window: 400_000, compactAt: 340_000, automatic: 340_000 });
  const narrow = service(100_000, 150_000);
  assert.deepEqual([narrow.thresholds.compactAt, narrow.thresholds.automatic], [85_000, 85_000], "borné par la fenêtre du modèle");
  // Un changement de modèle garde le seuil choisi et le borne de nouveau.
  narrow.configureModel(400_000);
  assert.equal(narrow.thresholds.compactAt, 150_000);
  const fixed = new CompactionService({ directory: mkdtempSync(join(root, "archive-")), objective: "Essai", contextWindow: 100_000 });
  assert.equal(fixed.thresholds.adjustable, false);
  assert.throws(() => fixed.configureThreshold(50_000));

  // Un vrai moteur, sans réseau ni modèle appelé : il publie le seuil préféré et répond à la lecture du contexte.
  const cwd = mkdtempSync(join(root, "projet-"));
  const child = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "--serve"], { cwd, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, HARNESS_AUTH_DIR: directory, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", PI_MODEL: "" } });
  try {
    let out = "";
    child.stderr.on("data", () => {});
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Moteur muet.")), 40000);
      child.stdout.on("data", chunk => { out += chunk; if (/Connection file: .+\n/.test(out)) { clearTimeout(timer); resolve(); } });
      child.on("exit", () => { clearTimeout(timer); reject(new Error("Moteur arrêté avant d'écouter.")); });
    });
    const info = JSON.parse(readFileSync(/Connection file: (.+)\n/.exec(out)![1]!, "utf8")) as { url: string; token: string };
    const socket = new WsClient(`${info.url}?token=${info.token}`);
    const frames: EngineMessage[] = [];
    socket.on("message", data => { frames.push(JSON.parse(String(data)) as EngineMessage); });
    socket.on("error", () => {});
    try {
      await until(() => frames.some(frame => frame.type === "settings"));
      const published = frames.find(frame => frame.type === "settings")!.settings, window = published.compaction!.window;
      const origin = Math.floor(window * 0.85);
      assert.deepEqual([published.defaults.compactAt, published.compaction], [150_000, { enabled: true, window, compactAt: Math.min(150_000, origin), automatic: origin, chosen: 150_000 }]);
      socket.send(JSON.stringify({ type: "context", id: "c" }));
      await until(() => frames.some(frame => frame.type === "ack" && frame.id === "c"));
      const read = frames.find(frame => frame.type === "context")!;
      assert.deepEqual([read.request, read.context.window, read.context.source, read.context.compaction], ["c", window, "estimate", { enabled: true, compactAt: Math.min(150_000, origin), compacted: 0 }]);
      assert.ok(read.context.parts.find(part => part.id === "system")!.tokens > 100);
    } finally { socket.terminate(); }
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
  }

  await control.setDefault({ compactAt: 0 });
  assert.deepEqual(readPreferences(directory), { model: "openai/gpt-4.1" }, "une valeur nulle retire la préférence");
  for (const bad of ['{"compactAt":12}', '{"compactAt":"150000"}', '{"compactAt":1.5}', "{illisible"]) {
    writeFileSync(join(directory, "preferences.json"), bad);
    assert.deepEqual(readPreferences(directory), {}, bad);
  }

  // La page : paliers sous le seuil d'origine, et réglages publiés lus sans rien inventer.
  assert.deepEqual(compactionChoices(340_000), [50_000, 100_000, 150_000, 200_000, 300_000]);
  assert.deepEqual(compactionChoices(340_000, 120_000), [50_000, 100_000, 120_000, 150_000, 200_000, 300_000], "le seuil déjà choisi reste proposé");
  assert.deepEqual(compactionChoices(108_800), [50_000, 100_000]);
  assert.deepEqual(compactionChoices(34_000), []);
  const base = { model: "openai/gpt-essai", effort: "max", available: true, providers: [], models: [], storage: "~/.harness" };
  const published = (extra: object) => { const frame = parseFrame(JSON.stringify({ type: "settings", settings: { ...base, ...extra } })); return frame?.type === "settings" ? frame.settings : undefined; };
  const full = published({ defaults: { compactAt: 150_000 }, compaction: { enabled: true, window: 400_000, compactAt: 150_000, automatic: 340_000, chosen: 150_000 } })!;
  assert.deepEqual([full.defaults, full.compaction], [{ compactAt: 150_000 }, { enabled: true, window: 400_000, compactAt: 150_000, automatic: 340_000, chosen: 150_000 }]);
  assert.deepEqual(published({ defaults: {}, compaction: { enabled: false, window: 400_000 } })!.compaction, { enabled: false, window: 400_000 });
  assert.equal(published({ defaults: { compactAt: "x" } })!.compaction, undefined, "un moteur plus ancien ne publie pas la compaction");
  assert.deepEqual(published({ defaults: { compactAt: "x" } })!.defaults, {});
});

test("fenêtre et filet indépendants : le moteur reçoit le budget du modèle actif", timeout, async t => {
  const f = compacting(t, 272_000), calls: number[] = [];
  const astra = "openai/gpt-6.3-astra";
  const access = { ...catalog, stream: ((model) => {
    calls.push(model.contextWindow);
    return respond(model, [{ type: "text", text: "OK" }], 100, "stop");
  }) as StreamFn };
  const session = await AgentSession.start(access, astra, undefined, { resourceDiscovery: "none",
    compaction: interactiveCompaction(true, f.log.directory, "on", {})! });
  f.sessions.push(session);
  const authDirectory = join(f.root, "reglages");
  const control = createEngineControl({ access, session: () => session, authDirectory, signal: new AbortController().signal });
  assert.equal(session.context().window, 272_000);
  await control.setDefault({ model: astra, windowChoice: "max", compactTarget: "90%" });
  assert.equal((await control.settings()).defaultBudget?.window, 1_050_000);
  assert.equal(session.context().window, 272_000);
  await control.configure({ windowChoice: 500_000, compactTarget: "90%" });
  await session.runTurn("Bonjour");
  assert.deepEqual(calls, [500_000]);
  assert.equal(session.context().window, 500_000);
  assert.equal(session.compaction!.ceiling, 450_000);
  assert.equal((await control.settings()).budget?.compactAt, 450_000);
  assert.equal(catalog.resolve(astra).contextWindow, 272_000);
  await control.configure({ model: selector, windowChoice: "max" });
  assert.equal(session.context().window, catalog.resolve(selector).contextWindow);
  await control.configure({ model: astra });
  assert.equal(session.compaction!.ceiling, 922_000);
  await assert.rejects(control.configure({ windowChoice: 1, compactTarget: "90%" }), AgentRunError);
  assert.equal(session.context().window, 1_050_000);
  await control.configure({ windowChoice: 0, compactTarget: 250_000 });
  assert.equal(session.compaction!.ceiling, 250_000);
  await control.configure({ compactTarget: 0 });
  assert.equal(session.compaction!.ceiling, 231_200);
});

test("Astra par Codex : un changement de compte retire l’extension au tour suivant", timeout, async t => {
  const f = compacting(t, 272_000), credentials = new InMemoryCredentialStore();
  const provider = "openai-codex", slug = "gpt-6.3-astra";
  let account = "fixture-1";
  await credentials.modify(provider, async () => ({ type: "oauth", access: "test", refresh: "test", expires: Date.now() + 600_000 }));
  const access = createModelAccess({}, { credentials, account: () => account, catalogFetch: async () => Response.json({ models: account === "fixture-1"
    ? [{ slug, context_window: 272_000, max_context_window: 872_000, effective_context_window_percent: 95 }] : [] }) });
  await access.initialize();
  const stream: StreamFn = model => respond(model, [{ type: "text", text: String(model.contextWindow) }], 100, "stop");
  const session = await AgentSession.start({ ...access, stream }, `${provider}/${slug}`, undefined, { resourceDiscovery: "none",
    budget: { windowChoice: "max", compactTarget: "90%" }, onTrace: f.log.onTrace, compaction: interactiveCompaction(true, f.log.directory, "on", {}) });
  f.sessions.push(session);
  assert.equal(await session.runTurn("Un"), "872000");
  assert.equal(session.compaction!.ceiling, 784_800);
  const hub = new EngineHub(session, f.log), peer = new Peer();
  t.after(() => hub.close("done"));
  hub.bindControl(createEngineControl({ access, session: () => session, authDirectory: join(f.root, "settings"),
    check: { state: "verified" }, signal: new AbortController().signal }));
  hub.attach(peer);
  await until(() => peer.frames.some(frame => frame.type === "settings" && frame.settings.budget?.window === 872_000));
  account = "fixture-2";
  hub.handle(peer, JSON.stringify({ type: "send", id: "two", text: "Deux" }));
  await hub.waitForTurn();
  await until(() => peer.frames.some(frame => frame.type === "settings" && frame.settings.budget?.compactAt === 244_800));
  const state = initialState();
  for (const wire of peer.frames) {
    const frame = parseFrame(JSON.stringify(wire));
    if (frame) reduce(state, frame);
  }
  assert.equal(state.session?.gauge?.window, 272_000);
  assert.equal(state.settings?.budget?.window, 272_000);
  assert.equal(state.settings?.budget?.compactAt, 244_800);
  assert.equal(session.compaction!.ceiling, 244_800);
  assert.match(session.budget.windowReason!, /No verified/);
});

test("Stop pendant la relecture du catalogue interdit tout envoi", timeout, async t => {
  let release!: () => void;
  const f = compacting(t, 272_000), gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0, waiting = false;
  const access = { ...f.access(model => { ++calls; return respond(model, [], 0, "stop"); }),
    async prepareContext() { if (waiting) await gate; } };
  const session = await AgentSession.start(access, selector, undefined, { resourceDiscovery: "none", budget: { windowChoice: 90_000 } });
  f.sessions.push(session);
  waiting = true;
  const turn = session.runTurn("Ne rien envoyer");
  assert.throws(() => session.configure({ windowChoice: 0 }), /Wait/);
  session.interrupt();
  release();
  await assert.rejects(turn, /Turn interrupted/);
  assert.equal(calls, 0);
});
