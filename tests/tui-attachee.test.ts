import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Agent, AgentEvent, StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Screen } from "./fixtures/terminal.ts";
import { askBots } from "../gui/server/service-client.ts";
import type { ServiceInfo } from "../gui/server/service-client.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import type { EngineControl, EngineSettings } from "../src/engine/control.ts";
import { EnginePythons } from "../src/engine/pythons.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { EngineLiveRelay } from "../src/engine/live-relay.ts";
import type { EngineCommand, EngineLiveMessage, EngineMessage } from "../src/engine/protocol.ts";
import { runEngineTui } from "../src/engine/tui-client.ts";
import type { Sessions } from "../src/engine/sessions.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

const selector = "openai/gpt-4.1-mini";
const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
const secret = "secret-de-cellule-confidentiel";
const timeout = { timeout: 15000 };
const cell = (code: string) => ({ type: "toolCall" as const, id: "cell", name: "python_repl", arguments: { code } });
const text = (value: string) => ({ type: "text" as const, text: value });
const usage: AssistantMessage["usage"] = { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, totalTokens: 18,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const last = (model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage =>
  ({ role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), usage });
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], reason: "stop" | "toolUse" = "stop") {
  const events = createAssistantMessageEventStream();
  const message = last(model, content, reason);
  events.push({ type: "start", partial: message });
  for (const [contentIndex, block] of content.entries()) if (block.type === "text") {
    events.push({ type: "text_delta", contentIndex, delta: block.text, partial: message });
  }
  events.push({ type: "done", reason, message });
  events.end();
  return events;
}

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  readonly updatesAt: number[] = [];
  closed?: { code: number; reason: string };
  bytes = 0;
  draining = true;
  send(json: string): void {
    if (!this.draining) this.bytes += Buffer.byteLength(json);
    const frame = JSON.parse(json) as EngineMessage;
    if (frame.type === "agent" && frame.event.type === "message_update") this.updatesAt.push(performance.now());
    this.frames.push(frame);
  }
  close(code: number, reason: string): void { this.closed = { code, reason }; }
  buffered(): number { return this.bytes; }
}

class Socket extends EventTarget {
  readonly peer: EnginePeer;
  readonly frames: EngineMessage[] = [];
  readonly commands: EngineCommand[] = [];
  readyState: WebSocket["readyState"] = WebSocket.CONNECTING;
  private readonly hub: EngineHub;
  constructor(hub: EngineHub, url: URL) {
    super();
    this.hub = hub;
    this.peer = { send: json => this.deliver(JSON.parse(json) as EngineMessage), close: () => this.close(), buffered: () => 0 };
    queueMicrotask(() => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      this.readyState = WebSocket.OPEN;
      this.dispatchEvent(new Event("open"));
      hub.attach(this.peer, Number(url.searchParams.get("since") ?? 0));
    });
  }
  deliver(frame: EngineMessage): void {
    this.frames.push(frame);
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
  send(json: string): void {
    const command = JSON.parse(json) as EngineCommand;
    // Lu à chaque attache pour dire si un compte manque ; les essais comptent les gestes de la personne.
    if (command.type !== "settings") this.commands.push(command);
    this.hub.handle(this.peer, json);
  }
  close(): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.hub.detach(this.peer);
    this.dispatchEvent(new Event("close"));
  }
}

async function until(check: () => unknown, message: string): Promise<void> {
  const deadline = performance.now() + 5000;
  while (!check() && performance.now() < deadline) await delay(10);
  assert.ok(check(), message);
}

async function engine(t: TestContext, stream: StreamFn, trace?: SessionLog["onTrace"]) {
  const root = mkdtempSync(join(tmpdir(), "harness-attache-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {}, secrets: [secret] });
  const hub = new EngineHub(undefined, log);
  let session: AgentSession | undefined;
  t.after(async () => {
    hub.close("Fin de l’essai.");
    try { await session?.close(); await hub.waitForTurn(); }
    finally { log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
  });
  const current = session = await AgentSession.start({ ...access, stream }, selector, undefined, { resourceDiscovery: "none",
    onAgent(agent, id) { log.onAgent(agent, id); hub.onAgent(agent, id); },
    onTrace(event) { log.onTrace(event); hub.onTrace(event); trace?.(event); } });
  hub.bindSession(current);
  const connect = (since?: number) => { const peer = new Peer(); hub.attach(peer, since); return peer; };
  // Comme `octave --serve` : l'état de la session se lit par le protocole, même pendant un tour.
  hub.bindContext(() => current.context());
  hub.bindCoordination(() => current.coordination());
  hub.bindBranches(current);
  function tui(target: EngineHub | ((url: URL) => EngineHub) = hub, signals = new EventEmitter(), sessions?: Sessions) {
    const screen = new Screen(), input = new PassThrough();
    const sockets: { socket: Socket; url: URL }[] = [];
    const done = runEngineTui({ ...log.identity, url: "ws://127.0.0.1:49152/", token: secret }, {
      input, terminalAdapter: screen, signals, ...(sessions ? { sessions } : {}), createSocket(url) {
        const socket = new Socket(typeof target === "function" ? target(url) : target, url);
        sockets.push({ socket, url });
        return socket;
      } });
    // Un essai qui expire ferme sa TUI : le nettoyage ne l'attend pas sans fin.
    t.signal.addEventListener("abort", () => signals.emit("SIGTERM"));
    // Un client jamais raccordé n'entend pas le moteur fermer : le signal le ferme aussi.
    t.after(async () => { input.end(); signals.emit("SIGTERM"); await done; });
    return { screen, sockets, done, signals, ready: () => until(() => sockets.at(-1)?.socket.frames.some(f => f.type === "live"), "TUI raccordée") };
  }
  return { hub, log, session: current, connect, tui };
}

function send(hub: EngineHub, peer: EnginePeer, prompt: string): void {
  hub.handle(peer, JSON.stringify({ type: "send", id: "essai", text: prompt }));
}

test("la TUI rejoint un moteur et affiche l'historique puis le direct", timeout, async t => {
  let calls = 0;
  const full = "réponse ancienne " + "mot ".repeat(1100) + "fin intégrale";
  const { hub, log, session, connect, tui } = await engine(t, model => {
    if (++calls === 1) return response(model, [cell("rapport = await task.run('lire le dossier', name='lecture')")], "toolUse");
    if (calls === 2) return response(model, [text("lecture terminée")]);
    return response(model, [text(calls === 3 ? full : "réponse directe")]);
  });
  const sender = connect();
  send(hub, sender, "question ancienne " + "mot ".repeat(1050));
  await hub.waitForTurn();
  assert.ok(sender.frames.some(frame => frame.type === "agent" && frame.agentId !== "main" && frame.event.type === "message_end"));

  const client = tui();
  await client.ready();
  await until(() => client.screen.output.includes("fin intégrale"), "réponse au-delà de l’extrait");
  assert.match(client.screen.output, /question ancienne/);
  assert.match(client.screen.output, /Log excerpt/);
  assert.match(client.screen.output, /Delegated to lecture/);
  assert.match(client.screen.output, /lecture finished/, "la fin du worker se relit aussi");
  send(hub, sender, "nouvelle question");
  await hub.waitForTurn();
  await until(() => client.screen.output.includes("réponse directe"), "direct après historique");
  assert.match(client.screen.output, /nouvelle question/);
  client.screen.type("/context");
  await until(() => client.screen.output.includes("Session · 72 tokens"), "historique et direct comptés une fois");
  assert.match(client.screen.output, /Turn · 54 tokens · /);
  assert.match(client.screen.output, /Session · 72 tokens · including 18 for subagents/, "la part des workers se lit dans /context");
  assert.match(client.screen.output, /Turn · 18 tokens/);

  const restarted = new EngineHub(session, log);
  t.after(() => restarted.close("Fin de l’essai."));
  const resumed = tui(restarted);
  await resumed.ready();
  await until(() => resumed.screen.output.includes("réponse ancienne"), "secours du journal sans résultat en mémoire");
  assert.ok((resumed.screen.output.match(/Log excerpt/g) ?? []).length >= 3);
  assert.doesNotMatch(resumed.screen.output, /fin intégrale/);
  restarted.bindContext(() => session.context());
  resumed.screen.type("/context");
  await until(() => resumed.screen.output.includes("Used so far"), "cumul relu");
  assert.match(resumed.screen.output, /Session · 72 tokens · including 18 for subagents/);
});

test("la TUI attachée compte les synthèses des enfants, en direct comme à la relecture", timeout, async t => {
  let calls = 0;
  const { hub, log, session, connect, tui } = await engine(t, model => {
    if (++calls === 1) return response(model, [cell("r = await task.run('lire', name='lecture')")], "toolUse");
    if (calls === 2) {
      const event = { type: "compaction_finished", agentId: "child:1", trigger: "net", durationMs: 5, usage: { input: 70, output: 20, cacheRead: 10, cacheWrite: 0, totalTokens: 100, cost: { total: 0.01 } } };
      log.onTrace(event); hub.onTrace(event);
    }
    return response(model, [text("terminé")]);
  });
  const client = tui();
  await client.ready();
  send(hub, connect(), "délègue");
  await hub.waitForTurn();
  await until(() => client.screen.output.includes("Turn · "), "bilan en direct");
  client.screen.type("/context");
  await until(() => client.screen.output.includes("Session · "), "cumul en direct");
  assert.match(client.screen.output, /Session · 154 tokens · including 118 for subagents/);
  assert.doesNotMatch(client.screen.output, /Compaction ·/);
  const restarted = new EngineHub(session, log);
  t.after(() => restarted.close("Fin de l’essai."));
  restarted.bindContext(() => session.context());
  const resumed = tui(restarted);
  await resumed.ready();
  resumed.screen.type("/context");
  await until(() => resumed.screen.output.includes("Session · "), "bilan relu");
  assert.match(resumed.screen.output, /Session · 154 tokens · including 118 for subagents/);
});

test("la TUI rejoint un moteur pendant un tour", timeout, async t => {
  const { hub, connect, tui } = await engine(t, model => response(model, [cell("import asyncio\nawait asyncio.sleep(30)")], "toolUse"));
  const sender = connect();
  send(hub, sender, "cellule longue déjà en cours");
  await until(() => sender.frames.some(f => f.type === "trace" && f.event.type === "cell_start"), "début de la cellule");

  const client = tui();
  await client.ready();
  const socket = client.sockets[0]!.socket;
  assert.equal(socket.frames[0]?.type === "hello" && socket.frames[0].activity, "turn");
  await until(() => client.screen.output.includes("Ctrl+C stop"), "affichage du tour retrouvé");
  assert.match(client.screen.output, /cellule longue déjà en cours/);
  const observed = socket.frames.findLast(frame => frame.type === "event")!.event;
  socket.deliver({ type: "event", event: { ...observed, seq: observed.seq + 1, type: "user_message",
    data: { excerpt: { text: "consigne ajoutée au tour", truncated: false } } } });
  await until(() => client.screen.output.includes("consigne ajoutée au tour"), "consigne affichée pendant le tour");
  assert.match(client.screen.output, /Turn in progress/);
  socket.deliver({ type: "agent", agentId: "child:orphelin", event: { type: "message_update",
    message: { role: "assistant", content: [text("texte orphelin")], stopReason: "stop", usage } } });
  socket.deliver({ type: "trace", event: { type: "cell_end", agentId: "child:orphelin", cellId: "cell-absente", result: { stdout: "orpheline" } } });
  client.screen.ctrlC();
  await hub.waitForTurn();
  assert.deepEqual(socket.commands.map(c => c.type), ["interrupt"]);
  await until(() => client.screen.output.includes("Turn interrupted"), "interruption affichée");
  assert.equal(client.screen.stopped, false);
});

test("le texte en cours et les cellules arrivent en direct", timeout, async t => {
  let calls = 0, fragments = 0;
  const firstHalf = secret.slice(0, 10), secondHalf = secret.slice(10);
  const quote = (part: string) => "bytes.fromhex('" + Buffer.from(part).toString("hex") + "').decode()";
  const marker = "SORTIE-RUNTIME";
  const receivedChars = 48_890 + secret.length + marker.length + 2;
  const { hub, log, session, connect, tui } = await engine(t, model => ++calls === 1
    ? response(model, [text("Texte pendant la génération"),
      { type: "thinking", thinking: `PENSÉE LISIBLE ${secret}`, thinkingSignature: "SIGNATURE-PENSÉE" },
      { type: "thinking", thinking: "PENSÉE MASQUÉE", thinkingSignature: "CHIFFRÉ-PENSÉE", redacted: true },
      cell(`import sys\nsys.stdout.write(${quote(firstHalf)})\nsys.stdout.write(${quote(secondHalf)} + '\\n')\nprint('SORTIE-' + 'RUNTIME')\nfor i in range(10_000): print(i)`)], "toolUse")
    : response(model, [text("terminé")]),
  event => { if (event.type === "runtime_event" && (event.event as { event: string }).event === "stdout") fragments++; });
  const sender = connect(), slow = connect(), client = tui();
  slow.draining = false;
  await client.ready();
  send(hub, sender, "produire les sorties");
  await hub.waitForTurn();
  assert.ok(fragments >= 10_000);
  assert.equal(sender.closed, undefined);
  assert.equal(slow.closed, undefined);
  assert.ok(slow.bytes > 0 && slow.bytes < 1024 * 1024);
  const frames = client.sockets[0]!.socket.frames;
  assert.equal(frames.at(-1)?.type, "result");
  const wire = JSON.stringify(frames.filter(f => f.type !== "event"));
  assert.match(wire, /message_update.*Texte pendant la génération/);
  // La réflexion lisible part avec le texte en cours, masquée comme lui : ni secret, ni signature, ni bloc masqué,
  // ni copie dans les traces.
  assert.match(JSON.stringify(frames.filter(f => f.type === "agent")), /\{"type":"thinking","thinking":"PENSÉE LISIBLE \[REDACTED\]"\}/);
  assert.doesNotMatch(JSON.stringify(frames.filter(f => f.type !== "agent")), /PENSÉE/);
  assert.doesNotMatch(wire, /assistantMessageEvent|thinkingSignature|SIGNATURE-PENSÉE|CHIFFRÉ-PENSÉE|PENSÉE MASQUÉE/);
  for (const part of [secret, firstHalf, secondHalf]) assert.ok(!JSON.stringify(frames).includes(part));
  const streamed = frames.filter(f => f.type === "trace" && f.event.type === "runtime_event" && (f.event.event as { event: string }).event === "stdout");
  assert.ok(streamed.length > 0 && streamed.length < fragments / 10);
  const end = frames.findLast(f => f.type === "trace" && f.event.type === "cell_end");
  assert.equal(end?.type, "trace");
  const stdout = (end.event.result as { stdout: string }).stdout;
  assert.ok(stdout.length <= 4096);
  assert.match(stdout, /\[REDACTED\]/);
  assert.match(stdout, /UTF-16 code units not sent/);
  assert.ok(stdout.endsWith("\n9998\n9999\n"), "la fin de la sortie arrive aussi");
  const journal = readFileSync(log.path, "utf8");
  assert.doesNotMatch(journal, /"type":"(?:agent|trace)"|PENSÉE|SIGNATURE-PENSÉE|CHIFFRÉ-PENSÉE|secret-de-cellule-confidentiel|SORTIE-RUNTIME/);
  const events = journal.trimEnd().split("\n").map(line => JSON.parse(line) as SessionEvent);
  const activities = events.filter(e => e.type === "python_activity" && e.data.channel === "stdout");
  assert.ok(activities.length > 0 && activities.length < 200);
  assert.equal(activities.reduce((sum, e) => sum + Number(e.data.receivedChars), 0), receivedChars);
  assert.equal(activities.reduce((sum, e) => sum + Number(e.data.fragments), 0), fragments);
  const finished = events.find(e => e.type === "cell_finished" && e.data.cellId === end.event.cellId)!;
  assert.ok(activities.every(e => e.seq < finished.seq));
  assert.ok(activities.every(e => e.data.cellId === end.event.cellId));
  await until(() => client.screen.output.includes("terminé"), "direct rendu dans la TUI");
  await until(() => client.screen.output.includes(marker), "sortie de la cellule visible dans le fil");
  // La TUI reçoit la réflexion avec le texte en cours mais ne l'affiche pas.
  assert.doesNotMatch(client.screen.output, /PENSÉE/);
  client.screen.type("/cells 1");
  await until(() => client.screen.output.includes("[Output]"), "copie de la cellule consultable");

  const cycle: Record<string, unknown> = { error: new Error(secret), process: session.runtime.process, fn: () => {}, [secret]: secret };
  cycle.self = cycle;
  Object.defineProperty(cycle, "getter", { enumerable: true, get() { assert.fail("le getter doit rester inerte"); } });
  hub.onTrace({ type: "essai_sérialisation", cycle });
  assert.deepEqual(sender.frames.at(-1), { type: "trace", event: { type: "essai_sérialisation", cycle: {
    error: { message: "[REDACTED]" }, "[REDACTED]": "[REDACTED]" } } });
});

test("un message envoyé par un autre client s'affiche dans la TUI", timeout, async t => {
  let calls = 0;
  const { hub, connect, tui } = await engine(t, model => ++calls === 1
    ? response(model, [cell(`await task.finish(dict(status='partial', artifact={'answer': 'remise structurée'}, checks=['${secret}'], remaining=['suite visible']))`)], "toolUse")
    : response(model, [text("inattendu")]));
  const client = tui(), peer = connect();
  await client.ready();
  send(hub, peer, "demande de l'autre client");
  await hub.waitForTurn();
  await until(() => client.screen.output.includes("remise structurée"), "remise structurée affichée");
  assert.match(client.screen.output, /demande de l'autre client/);
  assert.match(client.screen.output, /Turn · \d+ tokens/);
  assert.match(client.screen.output, /suite visible/);
  assert.match(client.screen.output, /\[REDACTED\]/);
  assert.equal(calls, 1);
  const result = peer.frames.at(-1);
  assert.equal(result?.type === "result" && result.ok && result.task?.status, "partial");
  assert.deepEqual(connect().frames.find(f => f.type === "result"), result);
  assert.deepEqual(client.sockets[0]!.socket.commands, []);
});

test("un tour lancé par un widget s'affiche dans la TUI sans passer pour un message de la personne", timeout, async t => {
  const { hub, log, connect, tui } = await engine(t, model => response(model, [text("réponse au widget")]));
  const client = tui(), peer = connect();
  await client.ready();
  // Comme le moteur avant un tour réveillé : le premier message du tour vient de l'hôte, le journal le marque.
  log.markWake([{ id: "w1-abcd", events: 2 }]);
  send(hub, peer, "[Widget wake-up · w1-abcd (2)]");
  await hub.waitForTurn();
  await until(() => client.screen.output.includes("réponse au widget"), "réponse affichée");
  assert.match(client.screen.output, /A widget started this turn without a message from you\./);
  assert.match(client.screen.output, /Turn · \d+ tokens/);
  assert.doesNotMatch(client.screen.output, /Widget wake-up/);
});

test("un tour lancé par un événement s'affiche dans la TUI sans son texte", timeout, async t => {
  const { hub, log, connect, tui } = await engine(t, model => response(model, [text("réponse à l'événement")]));
  const client = tui(), peer = connect();
  await client.ready();
  log.markWake({ events: [{ id: "evt-1", source: "schedule" }] });
  send(hub, peer, "[Scheduled event · TEXTE-ÉVÉNEMENT]");
  await hub.waitForTurn();
  await until(() => client.screen.output.includes("réponse à l'événement"), "réponse affichée");
  assert.match(client.screen.output, /A scheduled or external event started this turn without a message from you\./);
  assert.match(client.screen.output, /Turn · \d+ tokens/);
  assert.equal(client.screen.output.match(/réponse à l'événement/g)?.length, 1, "la réponse n'est affichée qu'une fois");
  assert.doesNotMatch(client.screen.output, /TEXTE-ÉVÉNEMENT|A widget started/);
});

test("la TUI envoie un message puis arrête le tour", timeout, async t => {
  let calls = 0;
  const { hub, session, tui } = await engine(t, model => ++calls === 1
    ? response(model, [cell("import asyncio\nawait asyncio.sleep(30)")], "toolUse")
    : response(model, [text("reprise réussie")]));
  const client = tui();
  await client.ready();
  client.screen.type("message de la TUI");
  const socket = client.sockets[0]!.socket;
  await until(() => socket.frames.some(f => f.type === "trace" && f.event.type === "cell_start"), "exécution du message TUI");
  client.screen.ctrlC();
  await hub.waitForTurn();
  assert.match(socket.commands[0]!.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(socket.commands, [{ type: "send", id: socket.commands[0]!.id, text: "message de la TUI" }, { type: "interrupt", id: "1" }]);
  assert.equal(session.runtime.usable, true);
  await until(() => client.screen.output.includes("Turn interrupted"), "raison affichée");
  client.screen.type("autre message");
  await until(() => client.screen.output.includes("reprise réussie"), "session réutilisée");
});

test("fermer la TUI ne ferme pas la session", timeout, async t => {
  const { hub, session, connect, tui } = await engine(t, model => response(model, [text("toujours vivant")]));
  const first = tui();
  await first.ready();
  first.screen.type("/exit");
  assert.equal(await first.done, 0);
  assert.equal(first.screen.stopped, true);
  assert.match(first.screen.output, /Session still running\. Come back with: octave --attach\r\n$/, "la dernière ligne du terminal dit comment revenir");
  assert.equal(session.closed, false);
  const pid = session.runtime.process.pid;
  const second = tui(), sender = connect();
  await second.ready();
  send(hub, sender, "poursuivre après la fermeture");
  await hub.waitForTurn();
  await until(() => second.screen.output.includes("toujours vivant"), "même moteur");
  second.screen.ctrlC();
  assert.equal(second.screen.stopped, false);
  second.screen.ctrlC();
  assert.equal(await second.done, 130);
  assert.equal(session.closed, false);
  assert.equal(session.runtime.process.pid, pid);
});

/** Réglages d'un moteur, sans réseau : ce que chaque commande demande est noté dans `calls`. */
function controlled(hub: EngineHub, options: { login?: EngineControl["login"] } = {}) {
  const calls: string[] = [];
  const settings: EngineSettings = { model: "openai/gpt-4.1-mini", effort: "medium", effectiveEffort: "medium", efforts: ["low", "medium", "high"], advisor: "off", available: true,
    providers: [{ id: "openai", name: "ChatGPT", method: "oauth", connection: "none" }, { id: "anthropic", name: "Claude", method: "key", connection: "none" }, { id: "ollama", name: "Ollama", method: "local", connection: "none" }],
    models: [["openai/gpt-4.1-mini", "GPT 4.1 mini"], ["openai/gpt-6.2-astra", "GPT 6.2 Astra"], ["anthropic/claude-sonnet-5.6", "Claude Sonnet 5.6"], ["ollama/qwen-essai:27b", "qwen-essai:27b"]]
      .map(([id, name]) => ({ id: id!, name: name!, provider: id!.split("/")[0]!, connected: id!.startsWith("openai"), contextWindow: 200_000 })),
    defaults: {}, storage: "~/.octave" };
  const link = (id: string, connection: "oauth" | "key" | "local" | "none") => {
    settings.providers.find(provider => provider.id === id)!.connection = connection;
    for (const model of settings.models) if (model.provider === id) model.connected = connection !== "none";
  };
  hub.bindControl({
    settings: async () => structuredClone(settings),
    async configure({ model, effort, advisor }) {
      calls.push(`configure ${JSON.stringify({ model, effort, advisor })}`);
      if (model && !settings.models.some(item => item.id === model)) throw new AgentRunError(`Unknown model: ${model}`);
      if (model) { settings.model = model; settings.available = true; }
      if (effort) settings.effort = settings.effectiveEffort = effort;
      if (advisor) settings.advisor = advisor;
    },
    setDefault: async () => {},
    async login(provider, interaction) { calls.push(`login ${provider}`); await options.login?.(provider, interaction); link(provider, provider === "ollama" ? "local" : "oauth"); },
    async logout(provider) { calls.push(`logout ${provider}`); link(provider, "none"); },
    async setKey(provider, key) {
      if (key !== "cle-valide") throw new AgentRunError("The provider rejected the key. It was not saved.");
      calls.push(`set_key ${provider}`); link(provider, "key");
    },
  });
  return { calls, settings };
}

test("les réglages du moteur se changent depuis la TUI attachée", timeout, async t => {
  const { hub, tui } = await engine(t, () => assert.fail("aucun appel modèle"));
  const { calls } = controlled(hub);
  const client = tui();
  await client.ready();
  const { screen } = client;
  screen.type("/model openai/gpt-6.2-astra");
  await until(() => screen.output.includes("Model: openai/gpt-6.2-astra · effort medium"), "modèle changé et affiché");
  screen.type("/effort high");
  await until(() => screen.output.includes("effort high"), "effort changé et affiché");
  // Sans argument, la liste vient des réglages du moteur : flèche et Entrée suffisent.
  screen.type("/effort");
  await until(() => screen.output.includes("Choose the reasoning effort"), "liste des efforts");
  screen.input!("\x1b[A"); screen.input!("\r");
  await until(() => calls.length === 3, "choix envoyé");
  screen.type("/advisor openai/gpt-4.1-mini");
  await until(() => screen.output.includes("Advisor: openai/gpt-4.1-mini"), "conseiller choisi");
  screen.type("/advisor off");
  await until(() => screen.output.includes("Advisor off"), "conseiller coupé");
  assert.deepEqual(calls.map(call => call.replace("configure ", "")), ['{"model":"openai/gpt-6.2-astra"}', '{"effort":"high"}', '{"effort":"medium"}',
    '{"advisor":"openai/gpt-4.1-mini"}', '{"advisor":"off"}']);
  screen.type("/model openai/inconnu");
  await until(() => screen.output.includes("Unknown model: openai/inconnu"), "raison du moteur affichée");
});

test("un compte se connecte depuis la TUI attachée, sans navigateur sur le serveur", timeout, async t => {
  const { hub, log, tui } = await engine(t, () => assert.fail("aucun appel modèle"));
  let answer = "";
  const address = `https://example.invalid/connexion?state=${"b".repeat(200)}`;
  const { calls, settings } = controlled(hub, { async login(_provider, { notify, prompt }) {
    notify({ state: "url", url: address });
    answer = await prompt("Paste the final redirect URL here:");
  } });
  settings.available = false;
  const client = tui();
  await client.ready();
  const { screen } = client, { socket } = client.sockets[0]!;
  screen.type("/login openai");
  await until(() => screen.raw.includes(address), "adresse entière à l'écran");
  screen.input!("http://localhost:1455/RETOUR-PRIVE"); screen.input!("\r");
  await until(() => screen.output.includes("Connected to ChatGPT"), "connexion confirmée");
  assert.equal(answer, "http://localhost:1455/RETOUR-PRIVE");
  // Le modèle courant n'a pas d'accès : la liste des modèles s'ouvre sans commande à deviner.
  await until(() => screen.output.includes("Choose a model"), "choix du modèle proposé");
  screen.input!("\r");
  await until(() => calls.at(-1)?.startsWith("configure"), "modèle choisi");
  screen.type("/logout openai");
  await until(() => screen.output.includes("Disconnected (openai)."), "déconnexion confirmée");
  assert.doesNotMatch(readFileSync(log.path, "utf8"), /RETOUR-PRIVE|connexion\?state/);
  assert.equal(socket.commands.filter(({ type }) => type === "send").length, 0);
});

test("Ollama se connecte depuis la TUI attachée, sans clé ni page à ouvrir", timeout, async t => {
  const { hub, tui } = await engine(t, () => assert.fail("aucun appel modèle"));
  let off = true;
  const { calls, settings } = controlled(hub, { async login() { if (off) throw new AgentRunError("Ollama does not answer at http://127.0.0.1:11434. Start it, then try again."); } });
  settings.available = false;
  const client = tui();
  await client.ready();
  const { screen } = client, ollama = () => settings.providers.find(({ id }) => id === "ollama")!.connection;
  screen.type("/login ollama");
  await until(() => screen.output.includes("Ollama does not answer at http://127.0.0.1:11434"), "raison affichée");
  assert.equal(ollama(), "none");
  assert.doesNotMatch(screen.output, /Connected to Ollama|Paste your|subscription limits/);
  off = false;
  screen.type("/login ollama");
  await until(() => screen.output.includes("Connected to Ollama (ollama)"), "connexion confirmée");
  await until(() => screen.output.includes("Choose a model") && screen.output.includes("qwen-essai:27b"), "modèles installés proposés");
  screen.input!("\x1b");
  screen.type("/logout ollama");
  await until(() => screen.output.includes("Disconnected (ollama)."), "déconnexion confirmée");
  assert.deepEqual([ollama(), calls], ["none", ["login ollama", "login ollama", "logout ollama"]]);
});

test("un moteur sans compte connecté le dit dès l'attache et rend le message refusé", timeout, async t => {
  const { hub, session, tui } = await engine(t, model => response(model, [text("premier résultat")]));
  const { settings } = controlled(hub);
  // Comme `octave --serve` sur un serveur neuf : le moteur démarre, sans accès au modèle.
  Object.assign(settings, { available: false, reason: "Access not configured for openai. Check OPENAI_API_KEY or use /login openai." });
  hub.bindSession(session, "Model access unavailable. Use /login to connect a provider.");
  const client = tui();
  await client.ready();
  const { screen } = client;
  await until(() => /⠿ access not configured/.test(screen.output), "accès manquant dans l'en-tête");
  assert.match(screen.output, /Connect a provider to start/);
  screen.type("Corrige la reprise");
  await until(() => screen.output.includes("Use /login to connect a provider."), "refus expliqué");
  await until(() => /│ +Corrige la reprise/.test(screen.output), "message rendu à la saisie");
  Object.assign(settings, { available: true, reason: undefined });
  screen.input!("\x15");
  const before = screen.output.length;
  screen.type("/model openai/gpt-6.2-astra");
  await until(() => /⠶ ready/.test(screen.output.slice(before)), "accès retrouvé");
  screen.type("Corrige la reprise");
  await until(() => screen.output.includes("premier résultat"), "message accepté");
  await hub.waitForTurn();
});

test("une clé API collée dans la TUI ne paraît ni à l'écran ni dans l'historique", timeout, async t => {
  const { hub, log, tui } = await engine(t, () => assert.fail("aucun appel modèle"));
  const { calls } = controlled(hub);
  const client = tui();
  await client.ready();
  const { screen } = client;
  // Sans argument, la liste donne les fournisseurs et leur état.
  screen.type("/login");
  await until(() => screen.output.includes("Connect a provider"), "liste des fournisseurs");
  screen.input!("\x1b[B"); screen.input!("\r");
  await until(() => screen.output.includes("Paste your Claude API key"), "saisie de la clé");
  screen.input!("CLE-REFUSEE");
  await until(() => screen.output.includes("11 characters"), "longueur affichée");
  screen.input!("\r");
  await until(() => screen.output.includes("The provider rejected the key. It was not saved."), "refus affiché");
  screen.type("/login anthropic");
  await until(() => screen.output.split("Paste your Claude API key").length > 2, "seconde saisie");
  screen.input!("cle-valide"); screen.input!("\r");
  await until(() => screen.output.includes("Connected to Claude (anthropic)"), "clé acceptée");
  assert.deepEqual(calls, ["set_key anthropic"]);
  for (let i = 0; i < 4; i++) { screen.input!("\x1b[A"); await delay(20); }
  assert.doesNotMatch(screen.raw, /CLE-REFUSEE|cle-valide/);
  assert.doesNotMatch(readFileSync(log.path, "utf8"), /CLE-REFUSEE|cle-valide/);
});

test("les variables d'un agent se lisent depuis la TUI attachée", timeout, async t => {
  const pythons = new EnginePythons();
  const { hub, session, tui } = await engine(t, model => response(model, [text("prêt")]));
  pythons.attach("main", session.agent, session.runtime);
  hub.bindPythons(pythons);
  await session.runtime.execute("rapport = {'lignes': [1, 2, 3], 'titre': 'essai'}");
  const client = tui();
  await client.ready();
  client.screen.type("/vars");
  await until(() => /rapport · dict/.test(client.screen.output), "variables listées");
  // Le panneau ouvert a les touches, et les données passent avant les modules : Entrée ouvre la variable de l'agent.
  client.screen.input!("\r");
  await until(() => /titre/.test(client.screen.output) && client.sockets[0]!.socket.commands.some(({ type }) => type === "variable"), "contenu lu dans le moteur");
});

test("les commandes qui demandent le moteur local sont expliquées", timeout, async t => {
  let calls = 0;
  const { hub, session, tui } = await engine(t, model => { calls++; return response(model, [text("appel inattendu")]); });
  const client = tui();
  await client.ready();
  client.screen.type("/new");
  await until(() => /This screen follows a single engine\. Run octave to start, open and manage sessions/.test(client.screen.output), "marche à suivre pour une autre conversation");
  client.screen.type("/skills");
  await until(() => /skill list is shown in a local chat only/.test(client.screen.output), "explication pour /skills");
  client.screen.type("/cancel");
  await until(() => client.screen.output.includes("Unknown command"), "commande inconnue");
  client.screen.type("/help");
  await until(() => client.screen.output.includes("Octave help"), "aide attachée");
  assert.doesNotMatch(client.screen.output, /\/sessions/, "sans service, l'aide ne promet pas de liste");
  assert.deepEqual(client.sockets[0]!.socket.commands, []);
  // Un moteur sans réglages le dit au lieu de laisser la commande sans réponse.
  client.screen.type("/model openai/gpt-4.1-mini");
  await until(() => client.screen.output.includes("Settings are unavailable on this engine."), "refus du moteur affiché");
  hub.bindSession(session, "Message refusé pour l’essai.");
  client.screen.type("/chat");
  client.screen.type("essai de commande refusée");
  await until(() => client.screen.output.includes("Message refusé pour l’essai."), "refus du moteur affiché en note");
  assert.equal(calls, 0);
});

test("le premier texte de chaque réponse passe immédiatement puis le relais regroupe les mises à jour", t => {
  let now = 0, emit!: (event: AgentEvent) => void;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const advance = (ms: number) => { now += ms; t.mock.timers.tick(ms); };
  const frames: EngineLiveMessage[] = [];
  const relay = new EngineLiveRelay(value => value, () => frame => frames.push(frame));
  t.after(() => relay.close());
  relay.onAgent({ subscribe(listener: typeof emit) { emit = listener; return () => {}; } } as Agent, "main");
  const send = (type: "message_start" | "message_update" | "message_end", value: string, stopReason: AssistantMessage["stopReason"] = "stop") => {
    const message = { role: "assistant", content: [text(value)], usage, stopReason } as AssistantMessage;
    emit({ type, message } as AgentEvent);
  };
  const updates = () => frames.flatMap(frame => frame.type === "agent" && frame.event.type === "message_update"
    ? [frame.event.message.content.find(block => block.type === "text")?.text] : []);

  send("message_start", "");
  send("message_update", ""); // text_start
  send("message_update", " ");
  advance(4);
  send("message_update", " A");
  assert.deepEqual(updates(), ["", " A"]);
  send("message_update", " AB");
  send("message_update", " ABC");
  advance(96); // L’ancien créneau ne doit rien envoyer.
  assert.deepEqual(updates(), ["", " A"]);
  advance(4);
  assert.deepEqual(updates(), ["", " A", " ABC"]);
  for (const reason of ["aborted", "error", "stop"] as const) {
    send("message_update", "en attente");
    send("message_end", "fin", reason);
    send("message_start", "");
    send("message_update", reason);
    assert.equal(updates().at(-1), reason);
  }
  send("message_update", "dernier état en attente");
  send("message_end", "fin");
  advance(100);
  assert.deepEqual(updates(), ["", " A", " ABC", "aborted", "error", "stop"]);
  assert.equal(frames.at(-1)?.event.type, "message_end");
});

test("les mises à jour Pi sont espacées, complètes et supplantées par la fin", timeout, async t => {
  let update!: (value: string) => void, finish!: (value: string) => void;
  const { hub, connect } = await engine(t, model => {
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "start", partial: last(model, []) });
    update = value => stream.push({ type: "text_delta", contentIndex: 0, delta: value, partial: last(model, [text(value)]) });
    finish = value => { stream.push({ type: "done", reason: "stop", message: last(model, [text(value)]) }); stream.end(); };
    return stream;
  });
  const sender = connect();
  const updates = () => sender.frames.flatMap(frame => frame.type === "agent" && frame.event.type === "message_update" ? [frame.event.message.content.find(block => block.type === "text")?.text] : []);
  send(hub, sender, "cadencer");
  await until(() => update, "flux modèle ouvert");
  update("premier");
  await until(() => updates().length === 1, "premier delta");
  update("premier second"); update("premier second troisième");
  await delay(30);
  assert.deepEqual(updates(), ["premier"]);
  const newcomer = connect();
  assert.equal(newcomer.frames.some(f => f.type === "agent" || f.type === "trace"), false);
  await until(() => updates().length === 2, "dernier état regroupé");
  assert.deepEqual(updates(), ["premier", "premier second troisième"]);
  assert.ok(sender.updatesAt[1]! - sender.updatesAt[0]! >= 98, "intervalle de 100 ms entre deux envois");
  assert.equal(newcomer.frames.slice().find(f => f.type === "agent"), undefined);
  update("premier second troisième quatrième");
  finish("texte final");
  await hub.waitForTurn();
  const frames = sender.frames.filter(f => f.type === "agent");
  assert.equal(frames.at(-1)?.event.type, "message_end");
  assert.deepEqual(updates(), ["premier", "premier second troisième"]);
  await delay(120);
  assert.deepEqual(updates(), ["premier", "premier second troisième"]);
});

test("la reprise par since dédoublonne les résultats et ne rejoue que le journal", timeout, async t => {
  let calls = 0;
  const { hub, connect, tui } = await engine(t, model => ++calls === 1
    ? response(model, [text("avant la coupure")])
    : response(model, [cell("import asyncio\nawait asyncio.sleep(30)")], "toolUse"));
  const client = tui(), sender = connect();
  await client.ready();
  send(hub, sender, "premier tour");
  await hub.waitForTurn();
  const old = client.sockets[0]!.socket;
  const seq = old.frames.findLast(f => f.type === "event")!.event.seq;
  old.close();
  send(hub, sender, "demande reçue pendant la coupure");
  await until(() => client.sockets.length === 2, "reconnexion tentée");
  await client.ready();
  const { socket, url } = client.sockets[1]!;
  assert.equal(url.searchParams.get("since"), String(seq));
  assert.equal(socket.frames[0]?.type === "hello" && socket.frames[0].activity, "turn");
  const replay = socket.frames.slice(0, socket.frames.findIndex(f => f.type === "live"));
  assert.ok(replay.every(f => f.type !== "agent" && f.type !== "trace"));
  const duplicate = replay.find(f => f.type === "result");
  assert.equal(duplicate?.type, "result");
  socket.deliver({ type: "result", turnId: duplicate.turnId, ok: true, text: "FAUSSE RÉPONSE RÉPÉTÉE" });
  await until(() => client.screen.output.includes("Engine connection restored"), "retour signalé");
  assert.match(client.screen.output, /Connection lost/);
  assert.match(client.screen.output, /demande reçue pendant la coupure/);
  assert.doesNotMatch(client.screen.output, /FAUSSE RÉPONSE RÉPÉTÉE/);
  client.screen.ctrlC();
  await hub.waitForTurn();
  assert.deepEqual(socket.commands.map(c => c.type), ["interrupt"]);
  await until(() => client.screen.output.includes("Turn interrupted"), "fin du tour affichée");
  client.screen.type("/context");
  await until(() => client.screen.output.includes("Session · 36 tokens"), "tour interrompu inclus après reconnexion");
  assert.doesNotMatch(client.screen.output, /Session · 54 tokens/);
});

test("le journal groupe par agent, cellule et canal et vide les cumuls avant les fins", timeout, async t => {
  const root = mkdtempSync(join(tmpdir(), "harness-attache-journal-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const events: SessionEvent[] = [];
  log.subscribe(event => events.push(event));
  const activity = (agentId: string, cellId: string, channel: string, text: string) =>
    log.onTrace({ type: "runtime_event", agentId, cellId, event: { event: channel, text } });
  const sizes = () => events.filter(e => e.type === "python_activity")
    .map(e => [e.agentId, e.data.cellId, e.data.channel, e.data.receivedChars, e.data.fragments]);
  activity("main", "cell-1", "stdout", "a");
  activity("main", "cell-1", "stdout", "bc");
  activity("main", "cell-1", "stdout", "def");
  activity("main", "cell-1", "stderr", "g");
  activity("main", "cell-2", "stdout", "h");
  activity("child:1", "cell-1", "stdout", "i");
  assert.deepEqual(sizes(), [
    ["main", "cell-1", "stdout", 1, 1], ["main", "cell-1", "stderr", 1, 1],
    ["main", "cell-2", "stdout", 1, 1], ["child:1", "cell-1", "stdout", 1, 1],
  ]);
  await until(() => sizes().length === 5, "cumul écrit à la fin de la fenêtre");
  assert.deepEqual(sizes().at(-1), ["main", "cell-1", "stdout", 5, 2]);

  const boundaries: { trace: Parameters<SessionLog["onTrace"]>[0]; type: string; agentId: string; cellId: string }[] = [
    { trace: { type: "cell_end" }, type: "cell_finished", agentId: "main", cellId: "cell-3" },
    { trace: { type: "cell_failure" }, type: "cell_error", agentId: "main", cellId: "cell-4" },
    { trace: { type: "runtime_event", event: { event: "error" } }, type: "python_error", agentId: "main", cellId: "cell-5" },
    { trace: { type: "agent_settled" }, type: "agent_settled", agentId: "child:1", cellId: "cell-6" },
  ];
  for (const { trace, type, agentId, cellId } of boundaries) {
    for (const part of ["a", "bc", "def"]) activity(agentId, cellId, "stdout", part);
    log.onTrace({ ...trace, agentId, ...(type === "agent_settled" ? {} : { cellId }) });
    assert.equal(events.at(-1)?.type, type);
    assert.equal(events.at(-2)?.type, "python_activity");
    assert.deepEqual(sizes().at(-1), [agentId, cellId, "stdout", 5, 2]);
  }
  for (const part of ["a", "bc", "def"]) activity("main", "cell-7", "stdout", part);
  log.finish("finished");
  assert.equal(events.at(-1)?.type, "session_finished");
  assert.equal(events.at(-2)?.type, "python_activity");
  assert.deepEqual(sizes().at(-1), ["main", "cell-7", "stdout", 5, 2]);
});

test("les traces bornent le code, filtrent les requêtes hôte et résument les trames de plus de 64 Kio", () => {
  const frames: EngineLiveMessage[] = [];
  const relay = new EngineLiveRelay(value => value, () => frame => frames.push(frame));
  const locator = { agentId: "main", cellId: "cell-1" };
  const hostRequest = (type: string, value: string) =>
    relay.onTrace({ ...locator, type: "runtime_event", event: { event: "host_request", id: "req-1", data: { type, value } } });
  hostRequest("shared.commit", "x".repeat(1024 * 1024));
  assert.equal(frames.length, 0);
  for (const type of ["task.run", "task.wait", "task.collect", "rlm.collect", "rlm.wait"]) {
    hostRequest(type, "charge ignorée");
    assert.deepEqual(frames.at(-1), { type: "trace", event: { ...locator, type: "runtime_event", event: { event: "host_request", data: { type } } } });
  }
  for (const type of ["cell_start", "repl_start"]) {
    relay.onTrace({ ...locator, type, code: "x".repeat(300_000) });
    const frame = frames.at(-1);
    assert.equal(frame?.type, "trace");
    const code = String(frame.event.code);
    assert.ok(code.length <= 4096);
    assert.match(code, /code truncated/);
  }
  const oversized = { type: "essai", ...locator, details: "é".repeat(33_000) };
  const bytes = Buffer.byteLength(JSON.stringify({ type: "trace", event: oversized }));
  assert.ok(JSON.stringify(oversized).length < 64 * 1024 && bytes > 64 * 1024);
  relay.onTrace(oversized);
  assert.deepEqual(frames.at(-1), { type: "trace", event: { type: "essai", ...locator, omitted: true, bytes } });
});

test("les traces gardent le début et la fin des sorties et de la trace d'erreur, dans la limite", () => {
  const frames: EngineLiveMessage[] = [];
  const relay = new EngineLiveRelay(value => value, () => frame => frames.push(frame));
  const relayed = (event: Record<string, unknown>) => {
    relay.onTrace({ agentId: "main", cellId: "cell-1", ...event } as never);
    const frame = frames.at(-1);
    assert.equal(frame?.type, "trace");
    return frame.event as any;
  };
  // Assez d'étapes pour qu'une part égale par étape ne laisse rien de lisible.
  const traceback = ["Traceback (most recent call last):\n", ...Array.from({ length: 300 }, (_, i) => `  File "<cell-1>", line ${i}, in etape_${i}\n`), "ValueError: CAUSE\n"];
  const stdout = "PREMIER\n" + "x".repeat(20_000) + "\nFAILED";
  const error = { ename: "ValueError", evalue: "CAUSE", traceback };
  const { result, outputTruncated } = relayed({ type: "cell_end", result: { status: "error", stdout, stderr: "alerte", result: "", errorType: "ValueError", error } });
  assert.equal(outputTruncated, true);
  assert.match(result.stdout, /^PREMIER\n[\s\S]*\n\[\.\.\. \d+ UTF-16 code units not sent \.\.\.\]\n[\s\S]*\nFAILED$/);
  assert.equal(result.stderr, "alerte");
  assert.equal(result.error.evalue, "CAUSE");
  assert.match(result.error.traceback.join(""), /^Traceback [\s\S]*etape_0\n[\s\S]*not sent[\s\S]*etape_299\nValueError: CAUSE\n$/);
  const size = [result.stdout, result.stderr, result.errorType, result.error.ename, result.error.evalue, ...result.error.traceback].join("").length;
  assert.ok(size <= 4096, String(size));
  const live = relayed({ type: "runtime_event", event: { event: "error", id: "cell-1", ...error } });
  assert.match(live.event.traceback.join(""), /^Traceback [\s\S]*ValueError: CAUSE\n$/);
  assert.ok(live.event.traceback.join("").length <= 4096);
  // Les données de l'hôte ne changent pas, et une trace courte part entière.
  assert.equal(error.traceback.length, 302);
  const short = relayed({ type: "cell_end", result: { status: "error", stdout: "", stderr: "", result: "", error: { ...error, traceback: ["a\n", "b\n"] } } });
  assert.equal(short.result.error.traceback.join(""), "a\nb\n");
  assert.equal(short.outputTruncated, undefined);
  relay.close();
});

test("les traces regroupent les compteurs des flux sans texte ni données MIME", timeout, async t => {
  const frames: EngineLiveMessage[] = [];
  const relay = new EngineLiveRelay(value => value, () => frame => frames.push(frame));
  t.after(() => relay.close());
  const stream = (cellId: string, event: Record<string, unknown>) =>
    relay.onTrace({ type: "runtime_event", agentId: "main", cellId, event });
  stream("cell-1", { event: "stdout", text: "première moitié" });
  assert.deepEqual(frames, [{ type: "trace", event: { type: "runtime_event", agentId: "main", cellId: "cell-1",
    event: { event: "stdout", receivedChars: 15, fragments: 1 } } }]);
  stream("cell-1", { event: "stdout", text: "seconde moitié" });
  stream("cell-1", { event: "stdout", text: "fin" });
  stream("cell-2", { event: "stderr", text: "diagnostic" });
  stream("cell-2", { event: "result", text: "résultat" });
  stream("cell-2", { event: "display", data: { "text/plain": "contenu", "image/png": "image" } });
  stream("cell-2", { event: "display", data: { "text/plain": "autre contenu", "application/json": {} } });
  assert.equal(frames.length, 1);
  await until(() => frames.length === 2, "cumul des flux envoyé");
  assert.deepEqual(frames[1], { type: "trace", event: { type: "runtime_event", agentId: "main", event: { event: "streams", streams: [
    { event: "stdout", cellId: "cell-1", receivedChars: 17, fragments: 2 },
    { event: "stderr", cellId: "cell-2", receivedChars: 10, fragments: 1 },
    { event: "result", cellId: "cell-2", receivedChars: 8, fragments: 1 },
    { event: "display", cellId: "cell-2", receivedChars: 0, fragments: 2, mimeTypes: ["text/plain", "image/png", "application/json"] },
  ] } } });
});

test("SIGTERM et SIGHUP ferment la TUI et détachent ses écouteurs de signaux", timeout, async t => {
  const { session, tui } = await engine(t, model => response(model, [text("inattendu")]));
  for (const [signal, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    const client = tui();
    await client.ready();
    assert.equal(client.signals.emit(signal), true);
    assert.equal(await client.done, code);
    assert.equal(client.screen.stopped, true);
    assert.equal(client.sockets[0]!.socket.readyState, WebSocket.CLOSED);
    assert.deepEqual(client.signals.eventNames(), []);
    assert.equal(session.closed, false);
  }
});

test("la relecture adopte l’identifiant d’un tour déjà ouvert sans identifiant", timeout, async t => {
  const { hub, session, connect, tui } = await engine(t, model => response(model, [cell("import asyncio\nawait asyncio.sleep(30)")], "toolUse"));
  let release!: () => void;
  const start = new Promise<void>(resolve => { release = resolve; });
  const runTurn = session.runTurn.bind(session);
  t.mock.method(session, "runTurn", async (...args: Parameters<typeof runTurn>) => { await start; return runTurn(...args); });
  const sender = connect();
  send(hub, sender, "question après la coupure");
  try {
    const client = tui();
    await client.ready();
    const old = client.sockets[0]!.socket;
    assert.equal(old.frames[0]?.type === "hello" && old.frames[0].activity, "turn");
    assert.ok(!old.frames.some(f => f.type === "event" && f.event.type === "turn_started"));
    old.close();
    release();
    await until(() => client.sockets.length === 2, "reconnexion tentée");
    await client.ready();
    const socket = client.sockets[1]!.socket;
    assert.ok(socket.frames.slice(0, socket.frames.findIndex(f => f.type === "live"))
      .some(f => f.type === "event" && f.event.type === "turn_started"));
    await until(() => client.screen.output.includes("Engine connection restored"), "retour signalé");
    assert.match(client.screen.output, /question après la coupure/);
    assert.doesNotMatch(client.screen.output, /Did not receive the end of the turn/);
    client.screen.ctrlC();
    await hub.waitForTurn();
    assert.deepEqual(socket.commands.map(c => c.type), ["interrupt"]);
  } finally { release(); }
});

test("la copie d’une mise à jour différée lit le dernier état au moment de l’envoi", timeout, async t => {
  const frames: EngineLiveMessage[] = [], masked: string[] = [];
  const relay = new EngineLiveRelay(value => { masked.push(value); return value; }, () => frame => frames.push(frame));
  t.after(() => relay.close());
  let emit!: (event: AgentEvent) => void;
  relay.onAgent({ subscribe(listener: typeof emit) { emit = listener; return () => {}; } } as Agent, "main");
  const message = { role: "assistant", content: [text("premier")], usage, stopReason: "stop" } as AssistantMessage;
  emit({ type: "message_update", message } as AgentEvent);
  message.content = [text("intermédiaire")];
  emit({ type: "message_update", message } as AgentEvent);
  message.content = [text("différé")];
  emit({ type: "message_update", message } as AgentEvent);
  assert.ok(!masked.includes("intermédiaire") && !masked.includes("différé"));
  message.content = [text("dernier état")];
  await until(() => frames.length === 2, "mise à jour différée envoyée");
  assert.ok(masked.includes("dernier état"));
  assert.ok(!masked.includes("intermédiaire") && !masked.includes("différé"));
});

test("la TUI attachée affiche le bilan d’une session reprise", timeout, async t => {
  const { log, tui } = await engine(t, model => response(model, [text("ok")]));
  log.onTrace({ type: "session_resumed", from: "ancienne", messages: 4, turns: 2, restored: 3, failed: ["gen"], python: "python", ms: 12,
    lastUser: "dernière question", lastAssistant: "dernière réponse" });
  const client = tui();
  await client.ready();
  await until(() => client.screen.output.includes("Session resumed"), "bilan affiché");
  assert.match(client.screen.output, /turns 2 · variables restored 3/);
  assert.match(client.screen.output, /Variables not restored · gen/);
  assert.match(client.screen.output, /› dernière question/, "le dernier échange reprend sa place dans le fil");
});

test("La TUI attachée transmet une correction au moteur actif", timeout, async t => {
  let calls = 0;
  let correct = () => {};
  const { hub, tui } = await engine(t, (model, context) => {
    if (++calls === 1) return response(model, [cell("valeur = 5")], "toolUse");
    assert.match(JSON.stringify(context.messages.at(-1)), /garder cinq/);
    return response(model, [text("correction respectée")]);
  }, event => { if (event.type === "repl_start") correct(); });
  const client = tui();
  await client.ready();
  correct = () => client.screen.type("/steer garder cinq");
  client.screen.type("total");
  await until(() => client.screen.output.includes("correction respectée"), "correction prise en compte");
  await hub.waitForTurn();
  assert.deepEqual(client.sockets[0]!.socket.commands.map(c => c.type), ["send", "steer"]);
});

test("Entrée oriente le tour en cours, et une consigne refusée revient dans la saisie", timeout, async t => {
  let calls = 0, sent = () => {};
  const { hub, session, tui } = await engine(t, (model, context) => {
    if (++calls % 2) return response(model, [cell("valeur = 5")], "toolUse");
    if (calls > 2) return response(model, [text("tour fini")]);
    assert.match(JSON.stringify(context.messages.at(-1)), /garder cinq/);
    return response(model, [text("correction respectée")]);
  }, event => { if (event.type === "repl_start") sent(); });
  const client = tui();
  await client.ready();
  sent = () => client.screen.type("garder cinq");
  client.screen.type("total");
  await until(() => client.screen.output.includes("correction respectée"), "consigne prise en compte");
  await hub.waitForTurn();
  const { socket } = client.sockets[0]!;
  assert.deepEqual(socket.commands.map(({ type }) => type), ["send", "steer"]);
  assert.equal(socket.frames.filter(frame => frame.type === "event" && frame.event.type === "user_message").length, 2);

  // Le tour peut finir pendant l'envoi : la consigne refusée ne doit ni se perdre ni passer pour envoyée.
  t.mock.method(session, "steer", () => { throw new AgentRunError("No active turn to steer. Send a new message."); });
  // Le réseau laisse le temps de commencer un autre message avant le refus.
  const deliver = socket.deliver.bind(socket);
  socket.deliver = frame => { if (frame.type === "ack") setTimeout(() => deliver(frame), 30); else deliver(frame); };
  sent = () => { client.screen.type("trop tard"); client.screen.input!("suite déjà commencée"); };
  const before = client.screen.output.length;
  client.screen.type("encore");
  await until(() => client.screen.output.slice(before).includes("Not sent: trop tard"), "consigne refusée lisible, car un autre message est commencé");
  await until(() => client.screen.output.slice(before).includes("suite déjà commencée"), "message en cours gardé");
  await hub.waitForTurn();
  client.screen.input!("\x15");
  sent = () => client.screen.type("bien trop tard");
  const again = client.screen.output.length;
  client.screen.type("encore une fois");
  await hub.waitForTurn();
  await until(() => /│ +bien trop tard/.test(client.screen.output.slice(again)), "consigne rendue à la saisie");
  assert.doesNotMatch(client.screen.output.slice(again), /Not sent: bien trop tard/);
});

test("Le moteur redonne la question en attente à la reconnexion et accepte une seule réponse", timeout, async t => {
  let calls = 0;
  const { hub, log, session, connect, tui } = await engine(t, model => ++calls === 1
    ? response(model, [cell(`await user.notify("Analyse prête")
q = await user.ask("Choix de version", options=["A","B"])
choix = await q.wait()`)], "toolUse")
    : response(model, [text("terminé")]));
  const sender = connect();
  send(hub, sender, "tester le dialogue");
  await until(() => sender.frames.some(f => f.type === "user" && f.event.type === "question"), "question ouverte");
  assert.ok(sender.frames.some(f => f.type === "user" && f.event.type === "notification"));
  const client = tui();
  await client.ready();
  await until(() => client.screen.output.includes("Choix de version"), "question en attente à l’attache");
  assert.ok(!client.sockets[0]!.socket.frames.some(f => f.type === "user" && f.event.type === "notification"));
  client.screen.type("/answer q1 valeur-confidentielle");
  hub.handle(sender, JSON.stringify({ type: "answer", id: "double", question: "q1", text: "B" }));
  await hub.waitForTurn();
  assert.equal((await session.runtime.execute("print(len(choix))")).stdout.trim(), String("valeur-confidentielle".length));
  assert.equal(calls, 2);
  assert.ok(sender.frames.some(f => f.type === "ack" && f.id === "double" && !f.ok));
  assert.ok(!connect().frames.some(f => f.type === "user"));
  assert.doesNotMatch(readFileSync(log.path, "utf8"), /valeur-confidentielle/);
  assert.doesNotMatch(JSON.stringify(sender.frames), /valeur-confidentielle/);
});

test("la perte du moteur rend le terminal après trois essais, avec la raison et le brouillon", { timeout: 20000 }, async t => {
  const { hub, tui } = await engine(t, model => response(model, [text("inattendu")]));
  let lost = false;
  const client = tui({ attach: (peer: EnginePeer, since?: number) => lost ? peer.close(1006, "") : hub.attach(peer, since),
    detach: (peer: EnginePeer) => hub.detach(peer) } as EngineHub);
  await client.ready();
  client.screen.input!("brouillon non envoyé");
  await until(() => client.screen.output.includes("brouillon non envoyé"), "brouillon affiché");
  lost = true;
  client.sockets[0]!.socket.close();
  assert.equal(await client.done, 1);
  assert.equal(client.sockets.length, 4);
  assert.equal(client.screen.stopped, true);
  assert.deepEqual(client.signals.eventNames(), []);
  // Ce qui reste à l'écran une fois l'écran secondaire quitté.
  const left = client.screen.raw.lastIndexOf("\x1b[?1049l");
  assert.ok(left >= 0);
  const remaining = client.screen.raw.slice(left);
  assert.match(remaining, /Could not reconnect to the engine after three attempts\./);
  assert.match(remaining, /brouillon non envoyé/);
});

test("la TUI garde la clé du message non confirmé après déconnexion", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("fin")]));
  const client = tui();
  await client.ready();
  const first = client.sockets[0]!.socket;
  first.send = json => { first.commands.push(JSON.parse(json)); first.close(); };
  client.screen.type("message incertain");
  await until(() => client.sockets.length === 2, "reconnexion");
  await client.ready();
  const again = client.sockets[1]!.socket;
  // Le message revient dans la saisie, et rien ne part sans la personne.
  await until(() => /│ +message incertain/.test(client.screen.output) && client.screen.output.includes("it will not run twice"), "message rendu");
  assert.equal(again.commands.length, 0);
  client.screen.input!("\r");
  await until(() => again.commands.length > 0, "renvoi explicite");
  assert.equal(again.commands[0]!.id, first.commands[0]!.id);
});

test("un message envoyé dès l'ouverture, avant les réglages du moteur, ne passe pas pour perdu", timeout, async t => {
  let end = () => {};
  const working = new Promise<void>(resolve => { end = resolve; });
  t.after(() => end());
  const { tui } = await engine(t, async model => { await working; return response(model, [text("fin")]); });
  const client = tui(), { socket } = client.sockets[0]!, { screen } = client, send = socket.send.bind(socket);
  // Les réglages se font attendre, le message non : son accusé n'est pas encore revenu quand ils arrivent.
  let settings: string | undefined, message: string | undefined;
  socket.send = json => { if ((JSON.parse(json) as EngineCommand).type === "settings") settings = json; else message = json; };
  await client.ready();
  await until(() => settings, "réglages demandés");
  screen.type("premier message");
  await until(() => message, "message parti");
  send(settings!);
  await until(() => socket.frames.some(frame => frame.type === "settings" || frame.type === "ack"), "réglages reçus");
  await delay(50);
  assert.doesNotMatch(screen.output, /connection dropped|will not run twice/);
  send(message!);
  end();
  await until(() => screen.output.includes("fin"), "réponse affichée");
});

test("un message tapé avant la fin du raccordement attend le moteur, et revient s'il ne répond jamais", { timeout: 20000 }, async t => {
  const { hub, tui } = await engine(t, model => response(model, [text("réponse au premier message")]));
  let attach = () => {};
  const slow = tui({ attach: (peer: EnginePeer, since?: number) => { attach = () => hub.attach(peer, since); }, detach: (_peer: EnginePeer) => {},
    handle: (peer: EnginePeer, json: string) => hub.handle(peer, json) } as EngineHub);
  slow.screen.type("premier message");
  await delay(50);
  assert.doesNotMatch(slow.screen.output, /Engine connection unavailable/);
  assert.equal(slow.sockets[0]!.socket.commands.length, 0, "rien ne part avant le raccordement");
  attach();
  await until(() => slow.screen.output.includes("réponse au premier message"), "message parti au raccordement");
  assert.deepEqual(slow.sockets[0]!.socket.commands.map(command => command.type), ["send"]);

  const lost = tui({ attach: (peer: EnginePeer) => peer.close(1006, ""), detach: (_peer: EnginePeer) => {} } as EngineHub);
  lost.screen.type("message sans moteur");
  lost.screen.type("et sa suite");
  assert.equal(await lost.done, 1);
  const remaining = lost.screen.raw.slice(lost.screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.match(remaining, /message sans moteur/);
  assert.match(remaining, /Engine connection unavailable\./);
  assert.match(remaining, /Not sent: et sa suite/, "le second message en file ne disparaît pas");
});

for (const cut of [false, true]) test(`un message sans accusé laissé dans une autre session${cut ? " pendant une coupure" : ""} est rendu une fois, comme non confirmé`, timeout, async t => {
  const { log, tui } = await engine(t, model => response(model, [text("inattendu")]));
  const sessions = { open: async () => ({ engine: { ...log.identity, sessionId: randomUUID(), url: "ws://127.0.0.1:49153/", token: secret }, folder: "/autre" }),
    leaveBlank: async () => false, listen() {} } as unknown as Sessions;
  const client = tui(undefined, undefined, sessions);
  await client.ready();
  const { socket } = client.sockets[0]!;
  let gone = false;
  socket.send = json => { gone ||= (JSON.parse(json) as EngineCommand).type === "send"; };
  client.screen.type("message incertain");
  await until(() => gone, "message parti, sans accusé");
  if (cut) { socket.close(); await until(() => client.screen.output.includes("reconnecting"), "coupure affichée"); }
  client.screen.type("/new ..");
  await until(() => client.sockets.some(({ url }) => url.port === "49153"), "autre session");
  await client.ready();
  client.screen.type("/exit");
  assert.equal(await client.done, 0);
  // Il a pu arriver : « Not sent » pousserait à l'envoyer deux fois. Il peut encore être confirmé en y revenant : rien n'est dit avant la fin.
  assert.match(client.screen.output, /Not confirmed in a new session:\r\nmessage incertain\r\n/);
  assert.doesNotMatch(client.screen.output, /Not sent in|Not confirmed by the engine/);
});

test("un second envoi avant confirmation reste dans la saisie, et quitter rend les deux textes", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui(), { screen } = client;
  await client.ready();
  const sent: EngineCommand[] = [];
  client.sockets[0]!.socket.send = json => { sent.push(JSON.parse(json)); };
  screen.type("message incertain");
  await until(() => sent.some(command => command.type === "send"), "premier envoi");
  const draft = Array.from({ length: 40 }, (_, index) => `ligne ${index}`).join("\n");
  screen.input!(`\x1b[200~${draft}\x1b[201~`);
  screen.input!("\r");
  await until(() => sent.length > 1 || screen.output.includes("Waiting for confirmation"), "second envoi traité");
  assert.deepEqual(sent.map(command => command.type), ["send"]);
  screen.columns = 80; screen.rows = 24;
  screen.input!("\x1bOP"); // F1 masque le fil sur cet écran.
  await until(() => screen.output.includes("Octave help"), "aide au premier plan");
  screen.ctrlC(); screen.ctrlC();
  assert.equal(await client.done, 130);
  const after = screen.raw.slice(screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.match(after, /Not confirmed by the engine: message incertain/);
  assert.doesNotMatch(after, /Not sent: message incertain/);
  assert.ok(after.includes(`Not sent: ${draft.replaceAll("\n", "\r\n")}`));
  assert.equal(after.split("ligne 39").length, 2);
});

test("un second message retenu pendant le raccordement survit à un troisième brouillon et à F1", timeout, async t => {
  const { hub, tui } = await engine(t, model => response(model, [text("inattendu")]));
  let connect: (() => void) | undefined;
  const client = tui({ attach(peer: EnginePeer) { connect = () => hub.attach(peer); }, detach(peer: EnginePeer) { hub.detach(peer); } } as unknown as EngineHub);
  const { screen } = client, sent: EngineCommand[] = [];
  screen.columns = 80; screen.rows = 24;
  client.sockets[0]!.socket.send = json => { const command = JSON.parse(json); if (command.type !== "settings") sent.push(command); };
  screen.type("message A"); screen.type("message B"); screen.input!("brouillon C"); screen.input!("\x1bOP");
  await until(() => !!connect && screen.output.includes("Octave help"), "aide ouverte pendant le raccordement");
  connect!();
  await until(() => sent.length > 0, "premier envoi");
  screen.ctrlC(); screen.ctrlC();
  assert.equal(await client.done, 130);
  assert.deepEqual(sent.map(command => command.type === "send" ? command.text : command.type), ["message A"]);
  const after = screen.raw.slice(screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.match(after, /Not confirmed by the engine: message A/);
  assert.match(after, /Not sent: message B/);
  assert.match(after, /Not sent: brouillon C/);
});

test("une consigne identique au message en attente ne le double pas et n’empêche pas le prochain envoi", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui(), { screen } = client;
  await client.ready();
  const { socket } = client.sockets[0]!, sent: EngineCommand[] = [];
  socket.send = json => { sent.push(JSON.parse(json)); };
  screen.type("premier");
  await until(() => sent.length === 1, "premier envoi");
  screen.type("/steer premier");
  socket.deliver({ type: "ack", id: sent[0]!.id, ok: true });
  screen.input!("\x15");
  screen.type("suite");
  await until(() => sent.length >= 2, "saisie libérée après l’accusé");
  assert.deepEqual(sent.map(command => command.type === "send" ? command.text : command.type), ["premier", "suite"]);
});

test("une consigne sans accusé reste lisible après un changement de session", timeout, async t => {
  const { log, tui } = await engine(t, model => response(model, [text("inattendu")]));
  const sessions = { open: async () => ({ engine: { ...log.identity, sessionId: randomUUID(), url: "ws://127.0.0.1:49153/", token: secret }, folder: "/autre" }),
    leaveBlank: async () => false, listen() {} } as unknown as Sessions;
  const client = tui(undefined, undefined, sessions);
  await client.ready();
  let sent = false;
  client.sockets[0]!.socket.send = json => { sent ||= JSON.parse(json).type === "steer"; };
  client.screen.type("/steer à vérifier");
  assert.ok(sent);
  client.screen.type("/new ..");
  await until(() => client.sockets.length === 2, "session suivante");
  await client.ready();
  client.screen.type("/exit");
  assert.equal(await client.done, 0);
  assert.match(client.screen.output, /Not confirmed in a new session:\r\nà vérifier\r\n/);
});

test("quitter pendant une coupure ne présente pas une consigne sans accusé comme non envoyée", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui(), { screen } = client;
  await client.ready();
  const { socket } = client.sockets[0]!;
  socket.send = () => socket.close();
  screen.type("/steer à vérifier");
  await until(() => screen.output.includes("reconnecting"), "coupure");
  screen.ctrlC(); screen.ctrlC();
  assert.equal(await client.done, 130);
  const after = screen.raw.slice(screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.match(after, /Not confirmed by the engine: à vérifier/);
  assert.doesNotMatch(after, /Not sent: à vérifier/);
});

test("quitter depuis le principal rend aussi le brouillon laissé dans la vue d’un worker", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui(), { screen } = client;
  await client.ready();
  const { socket } = client.sockets[0]!;
  socket.deliver({ type: "trace", event: { type: "child_admitted", agentId: "child:1", name: "lecture", objective: "lire les notes", model: selector } });
  screen.type("/agent lecture");
  screen.input!("depuis la vue lecture");
  screen.input!("\x1b");
  screen.input!("\x04");
  assert.equal(await client.done, 0);
  assert.deepEqual(socket.commands, []);
  assert.match(screen.raw.slice(screen.raw.lastIndexOf("\x1b[?1049l")), /Not sent: depuis la vue lecture/);
});

test("Ctrl+D avant le raccordement rend le message sans le transmettre", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui({ attach() {}, detach() {} } as unknown as EngineHub);
  client.screen.rows = 20;
  const draft = Array.from({ length: 40 }, (_, index) => `avant connexion ${index}`).join("\n");
  client.screen.input!(`\x1b[200~${draft}\x1b[201~`);
  client.screen.input!("\r");
  await delay(0); // La saisie a atteint la boucle des messages, le moteur n'a toujours pas répondu.
  client.screen.input!("\x04");
  assert.equal(await Promise.race([client.done, delay(500, "encore en attente", { ref: false })]), 0);
  assert.deepEqual(client.sockets[0]!.socket.commands, []);
  const after = client.screen.raw.slice(client.screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.ok(after.includes(`Not sent: ${draft.replaceAll("\n", "\r\n")}`));
});

test("une sauvegarde manquée ne promet pas une reprise à jour", timeout, t => failedSave(t, 2));
test("après un premier échec de sauvegarde, la fermeture propose le journal plutôt qu’une reprise inexistante", timeout, t => failedSave(t, 0));
test("un reçu avant le premier échec de sauvegarde permet de tenter une reprise prudente", timeout, t => failedSave(t, 0, true));
test("l’attache directe laisse visible le dernier tour sauvegardé si le moteur ferme en échec", timeout, t => failedSave(t, 2, false, true));

async function failedSave(t: TestContext, turns: number, receipt = false, direct = false) {
  const { tui, log } = await engine(t, model => response(model, [text("inattendu")]));
  const client = direct ? tui() : tui(undefined, undefined, { listen() {} } as unknown as Sessions);
  await client.ready();
  const { socket } = client.sockets[0]!;
  const event = { schemaVersion: 1, sessionId: log.identity.sessionId, turnId: null, at: new Date().toISOString(), agentId: "main" } as const;
  if (receipt) socket.deliver({ type: "event", event: { ...event, seq: 99, type: "request_accepted", data: { requestId: randomUUID() } } });
  socket.deliver({ type: "event", event: { ...event, seq: 100, type: "user_message", data: {} } });
  socket.deliver({ type: "event", event: { ...event, seq: 101, type: "resume_save_failed", data: { turns } } });
  client.screen.type("/session");
  await until(() => client.screen.output.includes("Engine process"), "état de la session");
  assert.ok(client.screen.output.includes(`Save failed. Last saved turn: ${turns}`));
  client.screen.columns = 80;
  client.screen.input!("\x1bOP");
  await until(() => client.screen.output.includes("Octave help"), "aide ouverte");
  socket.deliver({ type: "closing", reason: "Session closed." });
  assert.equal(await client.done, 0);
  assert.doesNotMatch(client.screen.output, /Session saved and closed/);
  const after = client.screen.raw.slice(client.screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.ok(after.includes(`Session closed. Save failed. Last saved turn: ${turns}`));
  if (direct) { assert.ok(after.endsWith(`Session closed. Save failed. Last saved turn: ${turns}.\r\n`)); return; }
  if (!turns) {
    assert.doesNotMatch(client.screen.output, /Come back with: octave --resume/);
    assert.ok(client.screen.output.includes(`octave --session ${log.identity.sessionId}`));
    assert.equal(client.screen.output.includes(`Try recovery: octave --resume ${log.identity.sessionId.slice(0, 8)}`), receipt);
  } else assert.ok(client.screen.output.includes(`octave --resume ${log.identity.sessionId.slice(0, 8)}`));
}

test("une commande tapée rapidement ne lance pas la suggestion précédente", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui(), { screen } = client;
  await client.ready();
  for (const key of "/e") screen.input!(key);
  await until(() => screen.output.includes("Choose the reasoning effort"), "suggestion /effort");
  for (const key of "xit\r") screen.input!(key);
  assert.equal(await Promise.race([client.done, delay(500, "encore ouvert", { ref: false })]), 0);
  assert.deepEqual(client.sockets[0]!.socket.commands, []);
});

test("Entrée ouvre le dossier saisi même si la liste de commandes est encore visible", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  let folder: string | undefined;
  const sessions = { listen() {}, async open(request: { folder: string }) { folder = request.folder; throw new Error("Fin de l’essai."); } } as unknown as Sessions;
  const client = tui(undefined, undefined, sessions), { screen } = client;
  await client.ready();
  for (const key of "/new") screen.input!(key);
  await until(() => screen.output.includes("Start another session"), "suggestion de commande");
  // Aucun tour de boucle entre la fin du nom, le chemin et Entrée : les suggestions n'ont pas été actualisées.
  for (const key of " ../autre\r") screen.input!(key);
  assert.equal(folder, join(process.cwd(), "../autre"));
  assert.deepEqual(client.sockets[0]!.socket.commands, []);
});

test("une session sans sauvegarde indique comment lire son historique sans quitter la conversation", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("toujours ici")]));
  const id = randomUUID(), folder = "/autre/projet";
  const sessions = { listen() {}, async list() { return { sessions: [{ id, folder, title: "Ancien fil", state: "saved", at: new Date().toISOString() }], archived: [], trashed: [] }; },
    async open() { throw new Error("No saved session found to resume."); } } as unknown as Sessions;
  const client = tui(undefined, undefined, sessions);
  await client.ready();
  client.screen.type("/sessions");
  await until(() => client.screen.output.includes("Ancien fil"), "liste ouverte");
  client.screen.type("Ancien");
  await until(() => client.screen.output.includes("No saved session"), "reprise refusée");
  assert.ok(client.screen.output.includes(`octave --session ${id}`));
  assert.ok(client.screen.output.includes(folder));
  client.screen.type("continue");
  await until(() => client.screen.output.includes("toujours ici"), "session courante disponible");
});

test("un moteur qui s'arrête rend le message qu'il n'a pas confirmé", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("inattendu")]));
  const client = tui();
  await client.ready();
  const { socket } = client.sockets[0]!, { screen } = client;
  let gone = false;
  socket.send = json => { gone ||= (JSON.parse(json) as EngineCommand).type === "send"; };
  screen.type("message incertain");
  await until(() => gone, "message parti, sans accusé");
  socket.deliver({ type: "closing", reason: "Session closed." });
  assert.equal(await client.done, 0);
  const remaining = screen.raw.slice(screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.match(remaining, /Not confirmed by the engine: message incertain/);
});

test("quitter pendant une coupure rend le message que le moteur n'a pas confirmé", timeout, async t => {
  const { tui } = await engine(t, model => response(model, [text("fin")]));
  const client = tui();
  await client.ready();
  const { socket } = client.sockets[0]!, { screen } = client;
  socket.send = () => { socket.close(); };
  screen.type("message incertain");
  await until(() => screen.output.includes("reconnecting"), "coupure affichée");
  screen.type("/exit");
  assert.equal(await client.done, 0);
  const remaining = screen.raw.slice(screen.raw.lastIndexOf("\x1b[?1049l"));
  assert.match(remaining, /Not confirmed by the engine: message incertain/);
});

test("quitter quand le service ne répond plus ne prétend pas que la session continue", timeout, async t => {
  const { log, tui } = await engine(t, model => response(model, [text("fin")]));
  const dead = { leaveBlank: async () => { throw new Error("fetch failed"); }, listen() {} } as unknown as Sessions;
  for (const said of ["message incertain", ""]) {
    const client = tui(undefined, undefined, dead), { screen } = client;
    await client.ready();
    const { socket } = client.sockets[0]!;
    if (said) { socket.send = () => { socket.close(); }; screen.type(said); } else socket.close();
    await until(() => screen.output.includes("reconnecting"), "coupure affichée");
    screen.type("/exit");
    assert.equal(await client.done, 0);
    assert.doesNotMatch(screen.output, /still running/);
    // Une session où rien n'a été dit n'a rien à reprendre.
    assert.equal(screen.output.endsWith(`Come back with: octave --resume ${log.identity.sessionId.slice(0, 8)}\r\n`), !!said);
    assert.equal(screen.output.includes("Come back with"), !!said);
  }
});

test("quitter avant le raccordement dit que la session continue si le service la garde", timeout, async t => {
  const { log, tui } = await engine(t, model => response(model, [text("fin")]));
  for (const closes of [false, true]) {
    const client = tui(undefined, undefined, { leaveBlank: async () => closes, listen() {} } as unknown as Sessions);
    client.screen.type("/exit");
    assert.equal(await client.done, 0);
    assert.ok(!client.sockets[0]?.socket.frames.some(frame => frame.type === "live"), "pas encore raccordée");
    const line = `Session still running. Come back with: octave --resume ${log.identity.sessionId.slice(0, 8)}\r\n`;
    if (closes) assert.doesNotMatch(client.screen.output, /Come back/); else assert.ok(client.screen.output.endsWith(line), client.screen.output.slice(-120));
  }
});

test("un message rendu après une coupure puis envoyé comme consigne ne revient pas une seconde fois", timeout, async t => {
  let end = () => {};
  const working = new Promise<void>(resolve => { end = resolve; });
  t.after(() => end());
  const { hub, connect, tui } = await engine(t, async model => { await working; return response(model, [text("fin")]); });
  const client = tui();
  await client.ready();
  const { screen } = client, first = client.sockets[0]!.socket;
  first.send = () => { setTimeout(() => first.close(), 10); };
  screen.type("message incertain");
  // Un autre client ouvre un tour pendant la coupure : Entrée oriente alors ce tour.
  const sender = connect();
  send(hub, sender, "tour d'un autre");
  await until(() => client.sockets.length === 2 && screen.output.includes("it will not run twice"), "message rendu");
  screen.input!("\r");
  await until(() => client.sockets[1]!.socket.frames.some(frame => frame.type === "ack" && frame.id.startsWith("steer")), "consigne reçue");
  const before = screen.output.length;
  client.sockets[1]!.socket.close();
  await until(() => client.sockets.length === 3 && screen.output.slice(before).includes("Engine connection restored."), "seconde reprise");
  await delay(100);
  // L'avis d'avant reste dans le fil ; la saisie, elle, est vide, et Entrée n'envoie rien.
  assert.doesNotMatch(screen.output.slice(before), /│ +message incertain/);
  screen.input!("\r");
  await delay(50);
  assert.deepEqual(client.sockets[2]!.socket.commands, []);
  end();
  await hub.waitForTurn();
});

test("la TUI attachée ouvre un tour BTW sans afficher de fausse saisie", timeout, async t => {
  const { hub, session, tui } = await engine(t, model => response(model, [text("réponse depuis BTW")]));
  const client = tui();
  await client.ready();
  session.btwInbox.send("chat", "demande de réponse", { reply: true });
  await hub.waitForTurn();
  await until(() => client.screen.output.includes("réponse depuis BTW"), "réponse affichée");
  assert.match(client.screen.output, /Turn · \d+ tokens/);
  assert.match(client.screen.output, /Reply requested via BTW/);
  assert.doesNotMatch(client.screen.output, /Reply to the request forwarded/);
});

/** Un tour arrêté sur une question ouverte, et la page d'un autre client. */
async function asking(t: TestContext) {
  let calls = 0;
  const { hub, connect, tui } = await engine(t, model => ++calls === 1
    ? response(model, [cell(`q = await user.ask("Choix de version", options=["A","B"])
choix = await q.wait()`)], "toolUse")
    : response(model, [text("terminé")]));
  const sender = connect();
  send(hub, sender, "tester le dialogue");
  await until(() => sender.frames.some(f => f.type === "user" && f.event.type === "question"), "question ouverte");
  // `refusals` : essais de reconnexion que le réseau fait échouer.
  const network = { refusals: 0 };
  const client = tui({ attach: (peer: EnginePeer, since?: number) => network.refusals-- > 0 ? peer.close(1006, "") : hub.attach(peer, since),
    detach: (peer: EnginePeer) => hub.detach(peer), handle: (peer: EnginePeer, json: string) => hub.handle(peer, json) } as EngineHub);
  await client.ready();
  await until(() => /⠿ needs your answer/.test(client.screen.output), "question à l'écran");
  return { hub, sender, client, network, screen: client.screen };
}

test("une réponse que le moteur refuse revient dans la saisie, ou se lit comme non envoyée", timeout, async t => {
  const { hub, sender, client, screen } = await asking(t);
  screen.type(`DEBUT ${"mot ".repeat(1100)}FINALE`);
  await until(() => screen.output.includes("Expected nonempty text of up to 4096 characters."), "raison du refus");
  const before = screen.output.length;
  screen.input!("!");
  await until(() => screen.output.slice(before).includes("FINALE!"), "réponse trop longue rendue à la saisie");
    for (let i = 0; i < 60; i++) screen.input!("\x15");
  // Un autre client répond pendant que la nôtre est en route.
  const { socket } = client.sockets[0]!, forward = socket.send.bind(socket);
  socket.send = json => { hub.handle(sender, JSON.stringify({ type: "answer", id: "autre", question: "q1", text: "B" })); forward(json); };
  const again = screen.output.length;
  screen.type("ma réponse");
  await until(() => screen.output.slice(again).includes("Not sent: ma réponse"), "réponse arrivée trop tard");
  await until(() => screen.output.slice(again).includes("Answered from another window."), "réponse retenue ailleurs");
  await hub.waitForTurn();
});

test("une coupure ne perd ni consigne, ni réponse, et n'en garde aucune comme envoyée", timeout, async t => {
  const { hub, sender, client, network, screen } = await asking(t);
  // La liaison tombe au moment de l'envoi : rien n'atteint le moteur.
  const cut = () => { const { socket } = client.sockets.at(-1)!; socket.send = () => { setTimeout(() => socket.close(), 10); }; };
  cut();
  network.refusals = 1;
  let before = screen.output.length;
  screen.type("réponse perdue");
  await until(() => screen.output.slice(before).includes("The connection dropped before this answer arrived."), "réponse signalée");
  await until(() => /│ +réponse perdue/.test(screen.output.slice(before)), "réponse rendue");
  screen.input!("\x15");
  cut();
  before = screen.output.length;
  screen.type("/steer consigne perdue");
  await until(() => screen.output.slice(before).includes("The connection dropped before the engine confirmed this message."), "consigne signalée");
  await until(() => /│ +consigne perdue/.test(screen.output.slice(before)), "consigne rendue");
  await until(() => client.sockets.length === 4, "seconde reconnexion");
  await client.ready();
  screen.input!("\x15");
  // La question se ferme pendant la coupure suivante : elle ne doit plus prendre ce que la personne écrit.
  before = screen.output.length;
  client.sockets.at(-1)!.socket.close();
  hub.handle(sender, JSON.stringify({ type: "answer", id: "autre", question: "q1", text: "B" }));
  await hub.waitForTurn();
  await until(() => screen.output.slice(before).includes("Question closed while disconnected."), "question fermée");
  await client.ready();
  screen.type("et maintenant");
  await until(() => client.sockets.at(-1)!.socket.commands.some(({ type }) => type === "send"), "message, et non réponse");
  assert.ok(client.sockets.every(({ socket }) => socket.commands.every(({ type }) => type !== "answer")));
  await hub.waitForTurn();
});

test("un message écrit pendant une coupure revient dans la saisie", timeout, async t => {
  const { hub, tui } = await engine(t, model => response(model, [text("reçu")]));
  let away = false;
  const client = tui({ attach: (peer: EnginePeer, since?: number) => { if (!away) hub.attach(peer, since); }, detach: (peer: EnginePeer) => hub.detach(peer),
    handle: (peer: EnginePeer, json: string) => hub.handle(peer, json) } as EngineHub);
  await client.ready();
  const { screen } = client;
  away = true;
  client.sockets[0]!.socket.close();
  await until(() => screen.output.includes("reconnecting"), "coupure affichée");
  const before = screen.output.length;
  screen.type("message hors ligne");
  await until(() => screen.output.slice(before).includes("Engine connection unavailable."), "refus expliqué");
  screen.input!("!");
  await until(() => screen.output.slice(before).includes("message hors ligne!"), "message rendu");
  away = false;
  client.sockets.at(-1)!.socket.close();
  await until(() => client.sockets.length > 1 && client.sockets.at(-1)!.socket.frames.some(f => f.type === "live"), "liaison revenue");
  screen.input!("\r");
  await until(() => screen.output.includes("reçu"), "message envoyé après le retour");
  await hub.waitForTurn();
});

test("une connexion annulée puis relancée aussitôt repart de zéro", timeout, async t => {
  const { hub, tui } = await engine(t, () => assert.fail("aucun appel modèle"));
  let attempt = 0;
  const { calls } = controlled(hub, { async login(_provider, { notify, signal }) {
    notify({ state: "url", url: `https://example.invalid/essai-${++attempt}` });
    if (attempt > 1) return;
    // Le fournisseur met un moment à refermer la première.
    await new Promise<void>(resolve => signal.addEventListener("abort", () => { setTimeout(resolve, 80); }, { once: true }));
    throw new AgentRunError("Sign-in canceled.");
  } });
  const client = tui();
  await client.ready();
  const { screen } = client;
  screen.type("/login openai");
  await until(() => screen.output.includes("essai-1"), "première adresse");
  screen.input!("\x1b");
  await until(() => screen.output.includes("Login cancelled."), "annulation affichée");
  screen.type("/login openai");
  await until(() => screen.output.includes("Connected to ChatGPT (openai)."), "seconde connexion aboutie");
  assert.deepEqual(calls, ["login openai", "login openai"]);
  assert.doesNotMatch(screen.output, /Sign-in is already in progress|Sign-in canceled/);
});

/** L'écran d'un bot dont le moteur se ferme, puis repart sous une autre session. `open` tient la réouverture jusqu'à `release`. */
async function restarting(t: TestContext, hold = false, other?: Awaited<ReturnType<typeof engine>>) {
  const before = await engine(t, model => response(model, [text("avant")])), after = await engine(t, model => response(model, [text("après")]));
  for (const { hub } of [before, after]) controlled(hub, { async login(_provider, { prompt }) { await prompt("Paste the final redirect URL here:"); } });
  const bot = { id: "b_1", name: "Nova", state: "idle", model: "essai/m", sessionId: before.log.identity.sessionId, unread: 0, waiting: 0, outbox: [], proposals: [], goals: [], links: [], channels: [],
    settings: { name: "Nova", soul: "", folder: "", model: "", effort: "", timezone: "UTC", recall: 5, sessions: 3, outbox: "ask", consolidation: { model: "", time: "03:00", nightly: true, weekly: true, monthly: true }, notifications: { desktop: true, muted: [] } } };
  const known: { bot?: typeof bot; /** Le service ne répond plus, ou refuse de rouvrir. */ gone?: boolean; refused?: string; signal?: AbortSignal } = { bot }, opened: string[] = [];
  let release = () => {};
  const held = hold ? new Promise<void>(done => { release = done; }) : undefined;
  const port = (url: URL) => url.port === "49153" ? after.hub : url.port === "49154" ? other!.hub : before.hub;
  const client = before.tui(port, undefined, { leaveBlank: async () => false, listen() {},
    open: async () => ({ engine: { ...other!.log.identity, url: "ws://127.0.0.1:49154/", token: secret }, folder: "/ailleurs" }), bots: {
    async ask(request: { action: string; change?: object }) {
      if (known.gone) throw new Error("fetch failed");
      if (request.action === "list") return { bots: known.bot ? [known.bot] : [] };
      if (!known.bot) throw new Error("This bot no longer exists.");
      if (request.action === "remove") { delete known.bot; return {}; }
      return { bot: known.bot };
    },
    async open(id: string, signal?: AbortSignal) { opened.push(id); known.signal = signal; if (known.refused) throw new Error(known.refused); await held; return { engine: { ...after.log.identity, url: "ws://127.0.0.1:49153/", token: secret }, folder: "/projet" }; },
  } } as unknown as Sessions);
  await client.ready();
  await delay(20);
  const first = client.sockets[0]!.socket;
  /** Le moteur se ferme pour repartir. */
  const restart = () => { bot.sessionId = after.log.identity.sessionId; first.deliver({ type: "closing", reason: "Session saved." }); };
  const follows = () => until(() => client.sockets.at(-1)!.url.port === "49153" && client.sockets.at(-1)!.socket.frames.some(frame => frame.type === "live"), "nouvelle conversation rejointe");
  const see = (pattern: RegExp) => until(() => pattern.test(client.screen.output), String(pattern));
  return { client, first, bot, known, opened, release, restart, follows, see, sent: () => client.sockets.filter(({ url }) => url.port === "49153").flatMap(({ socket }) => socket.commands) };
}

test("une clé en cours de collage reste dans sa fenêtre quand le bot affiché redémarre", timeout, async t => {
  const { client: { screen, sockets }, restart, follows, see, sent } = await restarting(t);
  screen.type("/login anthropic");
  await see(/Paste your Claude API key/);
  screen.input!("CLE-");
  restart();
  await delay(300);
  assert.equal(sockets.length, 1, "l'écran attend la fin de la saisie");
  screen.input!("CONFIDENTIELLE"); screen.input!("\r");
  await follows();
  // La clé n'est pas gardée : le nouvel écran le dit.
  const from = screen.output.length;
  screen.type("bonjour");
  await until(() => sent().some(command => command.type === "send"), "message envoyé");
  assert.deepEqual(sent().flatMap(command => command.type === "send" ? [command.text] : []), ["bonjour"]);
  assert.doesNotMatch(screen.raw, /CLE-|CONFIDENTIELLE/);
  assert.match(screen.output.slice(0, from), /Engine connection unavailable\.[^]*Engine connection unavailable\./);
});

test("un code de connexion collé trop tard ne part pas au modèle quand le bot affiché redémarre", timeout, async t => {
  const { client: { screen, sockets }, restart, follows, see, sent } = await restarting(t);
  screen.type("/login openai");
  await see(/Paste the final redirect URL here/);
  restart();
  await see(/The sign-in stopped/);
  screen.input!("\x1b[200~CODE-CONFIDENTIEL\x1b[201~"); screen.input!("\r");
  await follows();
  await delay(50);
  assert.equal(sockets.length, 2);
  assert.deepEqual(sent().filter(command => command.type === "send"), []);
  assert.doesNotMatch(screen.raw, /CODE-CONFIDENTIEL/);
});

test("une fenêtre ouverte pendant la réouverture du bot reste en place, et la suite l'attend", timeout, async t => {
  const { client: { screen, sockets }, restart, release, opened, follows, see } = await restarting(t, true);
  restart();
  await see(/Opening Nova again/);
  await until(() => opened.length === 1, "réouverture demandée");
  screen.type("/bots");
  await see(/New bot/);
  release();
  await delay(300);
  assert.equal(sockets.length, 1, "la liste n'est pas fermée sous les doigts");
  screen.input!("\x1b");
  await follows();
});

test("le brouillon et le message sans accusé suivent le bot qui redémarre", timeout, async t => {
  for (const chosen of [false, true]) {
    const { client, first, restart, follows, see } = await restarting(t), { screen } = client;
    let gone = false;
    first.send = json => { gone ||= (JSON.parse(json) as EngineCommand).type === "send"; };
    screen.type("message incertain");
    await until(() => gone, "message parti, sans accusé");
    screen.input!("brouillon commencé");
    if (chosen) {
      // Rouvrir soi-même le bot depuis la liste garde la même chose.
      screen.input!("\x07");
      await see(/Go to/);
      for (const key of "/bots") screen.input!(key);
      screen.input!("\r");
      await see(/New bot/);
    }
    const from = screen.output.length;
    restart();
    await delay(150);
    if (chosen) screen.input!("\r");
    await follows();
    await until(() => /Not sent: message incertain[^]*│ brouillon commencé/.test(screen.output.slice(from)), "brouillon et message rendus");
    screen.input!("\x15");
    screen.type("/exit");
    assert.equal(await client.done, 0);
    assert.doesNotMatch(screen.output.slice(-300), /Not sent in/);
  }
});

test("l'écran d'un bot se ferme quand le bot est arrêté, supprimé, ou que le service s'en va", timeout, async t => {
  for (const end of ["arrêté", "supprimé", "service", "panne"] as const) {
    const { client, bot, known, opened, first } = await restarting(t);
    // Le moteur prévient avant d'avoir fini : le bot paraît encore au repos.
    first.deliver({ type: "closing", reason: "Session saved." });
    await delay(end === "arrêté" ? 300 : 0);
    if (end === "arrêté") bot.state = "stopped"; else if (end === "supprimé") delete known.bot; else if (end === "service") known.gone = true;
    else { bot.state = "error"; known.refused = "The bot could not start: no model."; }
    assert.equal(await client.done, 0, end);
    // En panne, le rouvrir est le geste de l'app : un refus se lit avant que le terminal soit rendu.
    assert.deepEqual(opened, end === "panne" ? ["b_1"] : [], end);
    if (end === "panne") assert.match(client.screen.output, /could not start: no model/);
  }
});

test("partir pendant que le bot redémarre rend le terminal aussitôt, sans rien relancer", timeout, async t => {
  for (const leaves of ["\x04", "/exit\r"]) {
    // Pendant la réouverture : le service n'a pas encore répondu, et on ne l'attend plus.
    const { client, restart, opened, known } = await restarting(t, true);
    restart();
    await until(() => opened.length === 1, "réouverture demandée");
    for (const key of leaves) client.screen.input!(key);
    assert.equal(await Promise.race([client.done, delay(1000, "encore là")]), 0, JSON.stringify(leaves));
    assert.ok(known.signal?.aborted, "la demande en cours est abandonnée");
  }
  // Un bot choisi dans la liste n'est pas attendu non plus.
  const chosen = await restarting(t, true);
  chosen.bot.sessionId = "autre";
  chosen.client.screen.type("/bots");
  await chosen.see(/New bot/);
  chosen.client.screen.input!("\r");
  await until(() => chosen.opened.length === 1, "ouverture demandée");
  chosen.client.screen.input!("\x04");
  assert.equal(await Promise.race([chosen.client.done, delay(1000, "encore là")]), 0);
  assert.ok(chosen.known.signal?.aborted);
  // Avant : le moteur n'a pas fini, le bot paraît encore au repos.
  const { client, first, opened, bot } = await restarting(t);
  first.deliver({ type: "closing", reason: "Session saved." });
  await delay(50);
  client.screen.input!("\x04");
  assert.equal(await Promise.race([client.done, delay(1000, "encore là")]), 0);
  bot.sessionId = "autre";
  await delay(500);
  assert.deepEqual(opened, []);
});

test("une demande d'ouverture abandonnée libère la liaison avec le service", timeout, async t => {
  let asked = 0, cut = 0;
  const server = createServer((request, reply) => { asked++; request.resume(); reply.once("close", () => { cut++; }); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const leaving = new AbortController(), info = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, token: secret } as ServiceInfo;
  const opening = assert.rejects(askBots(info, { action: "open", bot: "b_1" }, "w", leaving.signal), { name: "AbortError" });
  await until(() => asked === 1, "demande reçue");
  leaving.abort();
  await opening;
  await until(() => cut === 1, "liaison fermée");
});

test("une consigne et une réponse sans accusé se redisent quand le bot affiché redémarre", timeout, async t => {
  const { client: { screen }, first, restart, follows } = await restarting(t);
  let gone = 0;
  first.send = json => { if (["steer", "answer"].includes((JSON.parse(json) as EngineCommand).type)) gone++; };
  screen.type("/steer consigne perdue");
  screen.type("/answer q1 réponse perdue");
  await until(() => gone === 2, "parties, sans accusé");
  screen.input!("brouillon");
  const from = screen.output.length;
  restart();
  await follows();
  await until(() => /Not confirmed by the engine: consigne perdue[^]*Not confirmed by the engine: réponse perdue[^]*│ brouillon/.test(screen.output.slice(from)), "redites, avec le brouillon");
});

test("un brouillon laissé chez un bot l'attend, même s'il a redémarré entre-temps", timeout, async t => {
  const { client: { screen, sockets }, first, bot, follows, see } = await restarting(t, false, await engine(t, () => assert.fail("aucun appel modèle")));
  const go = async (command: string) => { screen.input!("\x07"); await delay(50); for (const key of command) screen.input!(key); await delay(50); screen.input!("\r"); };
  screen.type("bonjour");
  await until(() => first.frames.some(frame => frame.type === "result"), "réponse reçue");
  screen.input!("brouillon chez Nova");
  await go("/new");
  await until(() => sockets.at(-1)!.url.port === "49154" && sockets.at(-1)!.socket.frames.some(frame => frame.type === "live"), "autre session ouverte");
  bot.sessionId = "redémarré";
  const from = screen.output.length;
  await go("/bots");
  await see(/New bot/);
  screen.input!("\r");
  await follows();
  await until(() => screen.output.slice(from).includes("│ brouillon chez Nova"), "brouillon rendu");
});

test("un bot supprimé après son redémarrage, dans la même liste, ne propose pas de reprise", timeout, async t => {
  const { client, restart, see } = await restarting(t), { screen } = client;
  screen.type("/bots");
  await see(/New bot/);
  restart();
  await delay(100);
  screen.input!("\t");
  await see(/Settings +Name, identity/);
  for (let row = 0; row < 4; row++) screen.input!("\x1b[B");
  screen.input!("\r");
  await see(/Delete Nova\?/);
  screen.input!("\x1b[B"); screen.input!("\r");
  assert.equal(await client.done, 0);
  assert.match(screen.output, /Nova is deleted\.\r\n$/);
});
