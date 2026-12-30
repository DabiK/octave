import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { parseSubagentsArgs } from "../src/cli-options.ts";
import { writePreferences } from "../src/preferences.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { AgentRunError } from "../src/agent-run.ts";
import { authorizeUpgrade } from "../src/engine/authorize.ts";
import { findEngine, publishEngine } from "../src/engine/discovery.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import type { EngineCommand, EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SESSION_EXCERPT_CHARS, SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-only" });
const selector = "openai/gpt-4.1-mini";
const token = "af".repeat(32);
const port = 34567;
const host = `127.0.0.1:${port}`;
const url = `ws://${host}/`;
const local = { host };
const options = { token, port };
const testTimeout = { timeout: 10000 };

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  closed?: { code: number; reason: string };
  bytes = 0;
  broken = false;
  send(json: string): void {
    if (this.broken) throw new Error("Pair fermé.");
    this.bytes += Buffer.byteLength(json);
    this.frames.push(JSON.parse(json) as EngineMessage);
  }
  close(code: number, reason: string): void { this.closed = { code, reason }; }
  buffered(): number { return this.bytes; }
  events(): SessionEvent[] { return this.frames.flatMap(frame => frame.type === "event" ? [frame.event] : []); }
}

function journal(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-moteur-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const events = (): SessionEvent[] => readFileSync(log.path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as SessionEvent);
  return { root, log, events };
}

// Ces tests portent sur la fin du tour : un appel en erreur ne doit pas être relancé.
const NO_MODEL_RETRY = { enabled: false, maxRetries: 0, baseDelayMs: 0 };

function answer(model: Model<Api>, content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop") {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  if (stopReason === "error") stream.push({ type: "error", reason: "error", error: { ...message, errorMessage: "503 diagnostic fournisseur privé" } });
  else stream.push({ type: "done", reason: stopReason === "toolUse" ? "toolUse" : "stop", message });
  stream.end();
  return stream;
}
const reply = (model: Model<Api>, text: string) => answer(model, [{ type: "text", text }]);
const cell = (model: Model<Api>, code: string, id: string) => answer(model, [{ type: "toolCall", id, name: "python_repl", arguments: { code } }], "toolUse");

async function engine(t: TestContext, stream: StreamFn, trace?: SessionLog["onTrace"]) {
  const { log, events } = journal(t);
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { resourceDiscovery: "none", modelRetry: NO_MODEL_RETRY, onAgent: log.onAgent,
    onTrace(event) { log.onTrace(event); trace?.(event); } });
  const hub = new EngineHub(session, log);
  t.after(async () => { hub.close("Fin de l’essai."); await session.close(); });
  return { hub, log, events, session };
}

function command(hub: EngineHub, peer: Peer, message: EngineCommand): void { hub.handle(peer, JSON.stringify(message)); }
function send(hub: EngineHub, peer: Peer, id: string, text: string): void { command(hub, peer, { type: "send", id, text }); }

test("un client reçoit le journal puis le direct", testTimeout, async t => {
  const { hub, log, events } = await engine(t, model => reply(model, "bonjour"));
  log.addSecrets([token]);
  const unsubscribe = log.subscribe(() => { throw new Error("Auditeur indisponible."); });
  t.after(unsubscribe);
  const observed: SessionEvent[] = [];
  const snapshot = events();
  // La prochaine écriture est déjà planifiée quand la lecture et les abonnements s'effectuent.
  const next = Promise.resolve().then(() => log.error(`note directe ${token}`));
  log.subscribe(event => observed.push(event));
  const peer = new Peer();
  hub.attach(peer);
  assert.deepEqual(peer.frames, [
    { type: "hello", protocol: 1, schemaVersion: 1, sessionId: log.identity.sessionId, model: selector, activity: "idle" },
    ...snapshot.map(event => ({ type: "event", event })), { type: "live", seq: snapshot.at(-1)?.seq },
  ]);
  await next;
  assert.deepEqual(peer.events(), events());
  assert.deepEqual(observed, events().slice(snapshot.length));
  assert.equal(observed[0]?.seq, snapshot.length + 1);
  assert.doesNotMatch(JSON.stringify(observed), new RegExp(token));
  assert.match(JSON.stringify(observed), /\[REDACTED\]/);
});

test("fermer puis rouvrir le client retrouve la session", testTimeout, async t => {
  let calls = 0, history = "";
  const { hub, session, log, events } = await engine(t, (model, context) => {
    if (++calls === 1) return cell(model, "saved = 42", "save");
    if (calls === 2) return reply(model, "variable initialisée");
    history = JSON.stringify(context.messages);
    return reply(model, "conversation reprise");
  });
  const pid = session.runtime.process.pid;
  const first = new Peer();
  hub.attach(first);
  send(hub, first, "a", "initialiser la variable");
  await hub.waitForTurn();
  assert.match(JSON.stringify(first.frames.at(-1)), /variable initialisée/);
  const since = first.events().at(-1)!.seq;
  hub.detach(first);
  const count = first.frames.length;
  log.error("note après déconnexion");
  const second = new Peer();
  hub.attach(second, since);
  assert.deepEqual(second.events(), events().filter(event => event.seq > since));
  assert.deepEqual(second.frames.at(-1), { type: "live", seq: since + 1 });
  send(hub, second, "b", "reprendre");
  await hub.waitForTurn();
  assert.equal(first.frames.length, count);
  assert.equal(session.runtime.process.pid, pid);
  const python = await session.runtime.execute("assert saved == 42", undefined, { internal: true });
  assert.equal(python.status, "ok");
  assert.match(history, /initialiser la variable.*variable initialisée.*reprendre/);
  assert.match(JSON.stringify(second.frames.filter(frame => frame.type === "result")), /conversation reprise/);
});

test("un message et un arrêt passent par le protocole", testTimeout, async t => {
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let calls = 0;
  const { hub, session } = await engine(t, model => ++calls === 1
    ? cell(model, "import asyncio\nprint('cellule prête', flush=True)\nawait asyncio.sleep(60)", "sleep")
    : reply(model, "tour suivant"), event => {
    if (event.type === "runtime_event" && (event.event as { text?: string }).text?.includes("cellule prête")) markReady();
  });
  const peer = new Peer();
  hub.attach(peer);
  send(hub, peer, "a", "attendre");
  assert.deepEqual(peer.frames.at(-1), { type: "ack", id: "a", ok: true });
  await ready;
  assert.ok(session.runtime.activeCellId);
  const other = new Peer();
  const cursor = peer.events().at(-1)!.seq;
  hub.attach(other, cursor);
  assert.equal(other.frames[0]?.type === "hello" && other.frames[0].activity, "turn");
  assert.deepEqual(other.frames.at(-1), { type: "live", seq: cursor });
  const ahead = new Peer();
  hub.attach(ahead, cursor + 1000);
  assert.deepEqual(ahead.frames.at(-1), { type: "live", seq: cursor });
  send(hub, other, "b", "en parallèle");
  assert.deepEqual(other.frames.at(-1), { type: "ack", id: "b", ok: false, reason: "A request is already in progress." });
  const started = performance.now(), pid = session.runtime.process.pid;
  command(hub, peer, { type: "interrupt", id: "stop" });
  assert.deepEqual(peer.frames.at(-1), { type: "ack", id: "stop", ok: true });
  await hub.waitForTurn();
  assert.ok(performance.now() - started < 5000);
  assert.match(JSON.stringify(peer.frames.at(-1)), /Turn interrupted/);
  assert.equal(session.closed, false);
  assert.equal(session.runtime.process.pid, pid);
  send(hub, peer, "c", "continuer");
  await hub.waitForTurn();
  assert.match(JSON.stringify(peer.frames.at(-1)), /tour suivant/);
});

test("un tour en échec est signalé et la session reste utilisable", testTimeout, async t => {
  let calls = 0;
  const { hub, session, events } = await engine(t, model => ++calls === 1 ? answer(model, [], "error") : reply(model, "réponse complète"));
  const peer = new Peer();
  hub.attach(peer);
  send(hub, peer, "a", "provoquer une erreur");
  await hub.waitForTurn();
  const failure = events().at(-1)!;
  assert.equal(failure.type, "turn_failed");
  const reason = (failure.data.reason as { text: string }).text;
  assert.match(reason, /Provider error/);
  assert.doesNotMatch(reason, /diagnostic fournisseur privé/);
  assert.deepEqual(peer.frames.slice(-2), [{ type: "event", event: failure }, { type: "result", turnId: failure.turnId, ok: false, reason }]);
  assert.equal(events().find(event => event.type === "turn_started")?.turnId, failure.turnId);
  send(hub, peer, "b", "reprendre");
  assert.deepEqual(peer.frames.at(-1), { type: "ack", id: "b", ok: true });
  await hub.waitForTurn();
  assert.deepEqual(peer.frames.at(-1), { type: "result", turnId: events().at(-1)?.turnId, ok: true, text: "réponse complète" });
  await session.close();
  const closed = new Peer();
  hub.attach(closed);
  assert.equal(closed.frames[0]?.type === "hello" && closed.frames[0].activity, "closed");
  send(hub, peer, "c", "trop tard");
  assert.deepEqual(peer.frames.at(-1), { type: "ack", id: "c", ok: false, reason: "Session closed." });
});

test("une connexion sans jeton valide est refusée", () => {
  for (const url of ["/", "/?token=faux", `/?token=${"00".repeat(32)}`]) {
    assert.deepEqual(authorizeUpgrade({ url, headers: local }, options), { ok: false, status: 401, reason: "Missing or invalid token." });
  }
  assert.deepEqual(authorizeUpgrade({ url: `/?token=${token}`, headers: local }, options), { ok: true, since: 0 });
});

test("une connexion depuis une autre origine est refusée", () => {
  const url = `/?token=${token}&since=42`;
  assert.deepEqual(authorizeUpgrade({ url, headers: { ...local, origin: "https://ailleurs.test" } }, options),
    { ok: false, status: 403, reason: "Origin not allowed." });
  assert.deepEqual(authorizeUpgrade({ url, headers: { host: `ailleurs.test:${port}`, origin: `http://${host}` } }, options),
    { ok: false, status: 403, reason: "Host header not allowed." });
  for (const requestHost of [host, `localhost:${port}`]) {
    assert.deepEqual(authorizeUpgrade({ url, headers: { host: requestHost, origin: `http://${requestHost}` } }, options), { ok: true, since: 42 });
  }
  assert.deepEqual(authorizeUpgrade({ url, headers: { ...local, origin: "https://ailleurs.test" } },
    { ...options, allowedOrigins: ["https://ailleurs.test"] }), { ok: true, since: 42 });
  for (const since of ["", "-1", "1.5", "1e2", "9007199254740992"]) {
    assert.deepEqual(authorizeUpgrade({ url: `/?token=${token}&since=${since}`, headers: local }, options),
      { ok: false, status: 400, reason: "Invalid since parameter." });
  }
});

test("le moteur ne s'expose qu'en local et range son jeton à l'abri", t => {
  const { root, log } = journal(t);
  log.addSecrets([token]);
  const info = { pid: process.pid, sessionId: log.identity.sessionId, url, token, startedAt: new Date().toISOString() };
  const path = publishEngine(log.directory, info);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(findEngine(root), info);
  log.error(`Connexion ${url}?token=${token}`);
  const written = readFileSync(log.path, "utf8");
  assert.ok(!written.includes(token));
  assert.match(written, /\[REDACTED\]/);
  assert.equal(new URL(info.url).hostname, "127.0.0.1");
  assert.equal(new URL(info.url).search, "");
});

test("plusieurs clients suivent la même session", testTimeout, async t => {
  const { hub, events } = await engine(t, model => reply(model, "réponse partagée"));
  const first = new Peer(), second = new Peer();
  hub.attach(first);
  hub.attach(second);
  hub.handle(first, "{");
  assert.deepEqual(first.frames.at(-1), { type: "error", reason: "Invalid JSON." });
  hub.handle(first, JSON.stringify({ type: "stop", id: "inconnue" }));
  assert.deepEqual(first.frames.at(-1), { type: "ack", id: "inconnue", ok: false, reason: "Unknown or invalid command." });
  send(hub, first, "a", "pour les deux");
  await hub.waitForTurn();
  assert.deepEqual(first.events(), events());
  assert.deepEqual(second.events(), first.events());
  assert.deepEqual(second.frames.at(-1), first.frames.at(-1));
  assert.equal(second.frames.some(frame => frame.type === "ack"), false);
});

test("la réponse complète est masquée puis rejouée à son seq", testTimeout, async t => {
  const long = "x".repeat(SESSION_EXCERPT_CHARS + 15);
  const { hub, log, events } = await engine(t, model => reply(model, long + token));
  log.addSecrets([token]);
  const peer = new Peer();
  hub.attach(peer);
  send(hub, peer, "a", "réponse longue");
  await hub.waitForTurn();
  const entries = events();
  const settled = entries.at(-1)!;
  const result = { type: "result", turnId: settled.turnId, ok: true, text: long + "[REDACTED]" };
  assert.deepEqual(peer.frames.at(-1), result);
  assert.deepEqual(entries.find(event => event.type === "assistant_message")?.data.excerpt,
    { text: long.slice(0, SESSION_EXCERPT_CHARS), truncated: true, redactedChars: result.text.length });
  assert.ok(!readFileSync(log.path, "utf8").includes(token));
  log.error("note après le résultat");
  const replay = new Peer();
  hub.attach(replay, settled.seq - 1);
  assert.deepEqual(replay.frames.slice(1), [{ type: "event", event: settled }, result,
    { type: "event", event: events().at(-1) }, { type: "live", seq: settled.seq + 1 }]);
  // Reprise au seq d'ancrage : la liaison a pu couper entre l'événement et son result, qui est donc renvoyé.
  const resumed = new Peer();
  hub.attach(resumed, settled.seq);
  assert.deepEqual(resumed.frames.slice(1), [result, { type: "event", event: events().at(-1) }, { type: "live", seq: settled.seq + 1 }]);
  const after = new Peer();
  hub.attach(after, settled.seq + 1);
  assert.equal(after.frames.some(frame => frame.type === "result"), false);
});

test("une relecture dépasse la borne et les pairs lents ou fermés quittent le direct", t => {
  const { log, events } = journal(t);
  for (let i = 0; i < 10; i++) log.error("journal à rejouer");
  const hub = new EngineHub({ closed: false, async runTurn() { return ""; }, interrupt() {} }, log, { maxBufferedBytes: 1024 });
  t.after(() => hub.close("Fin de l’essai."));
  const slow = new Peer(), broken = new Peer(), fast = new Peer();
  for (const peer of [slow, broken, fast]) hub.attach(peer);
  assert.ok(slow.bytes > 1024);
  assert.deepEqual(slow.events(), events());
  assert.deepEqual(slow.frames.at(-1), { type: "live", seq: log.lastSeq });
  assert.equal(slow.closed, undefined);
  broken.bytes = fast.bytes = 0;
  broken.broken = true;
  log.error("d".repeat(1024));
  assert.equal(slow.closed, undefined, "la relecture encore en file n'est pas un retard");
  fast.bytes = 0;
  log.error("direct");
  assert.deepEqual(slow.closed, { code: 1008, reason: "Client too slow." });
  assert.deepEqual(broken.closed, { code: 1011, reason: "Could not send message." });
  assert.deepEqual(fast.events(), events());
});

test("un client sain n'est pas coupé parce que sa relecture est encore en file", async t => {
  const { log } = journal(t);
  for (let i = 0; i < 10; i++) log.error("journal à rejouer");
  const question = { type: "question", id: "q1", text: "On continue ?", options: ["oui", "non"] };
  const user = { connect() {}, pending: () => [question] };
  const hub = new EngineHub({ closed: false, async runTurn() { return ""; }, interrupt() {}, user } as never, log, { maxBufferedBytes: 1024 });
  t.after(() => hub.close("Fin de l’essai."));
  hub.bindControl({ async settings() { return { available: true }; } } as never);
  const peer = new Peer();
  hub.attach(peer);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(peer.bytes > 1024);
  assert.deepEqual(peer.frames.slice(-3).map(frame => frame.type), ["live", "user", "settings"]);
  // Ce qui a quitté la file ne revient pas en franchise : une fois la relecture lue, seul le direct remplit la file.
  peer.bytes = 0;
  log.error("d".repeat(1024));
  assert.equal(peer.closed, undefined);
  log.error("direct");
  assert.deepEqual(peer.closed, { code: 1008, reason: "Client too slow." });
});

test("la relecture envoie les lignes du journal telles quelles, et un client à jour ne le relit pas", t => {
  const { log, events } = journal(t);
  log.error("guillemets \" et retour\nligne, é \u2028 \ud800");
  log.onTrace({ type: "checkpoint_created", agentId: "main", name: "point", messages: 1, skipped: [] });
  const hub = new EngineHub({ closed: false, async runTurn() { return ""; }, interrupt() {} }, log);
  t.after(() => hub.close("Fin de l’essai."));
  const raw: string[] = [];
  const direct = new class extends Peer { override send(json: string): void { raw.push(json); super.send(json); } }();
  hub.attach(direct, 1);
  assert.deepEqual(raw.slice(1, -1), events().slice(1).map(event => JSON.stringify({ type: "event", event })));
  assert.ok(raw.length > 3);
  // Sans fichier, toute lecture échouerait.
  rmSync(log.path);
  const current = new Peer();
  hub.attach(current, log.lastSeq);
  assert.deepEqual(current.frames.map(frame => frame.type), ["hello", "live"]);
  assert.deepEqual(current.frames.at(-1), { type: "live", seq: log.lastSeq });
});

test("un refus de modèle et un échec avant le premier message gardent leur portée", async t => {
  const { log, events } = journal(t);
  log.addSecrets([token]);
  const session = { closed: false, async runTurn(): Promise<string> { throw new AgentRunError(`Échec ${token}`); }, interrupt() {} };
  const unavailable = new EngineHub(session, log, { unavailableReason: "Lancez npm run chat puis utilisez /login." });
  const peer = new Peer();
  unavailable.attach(peer);
  send(unavailable, peer, "a", "essayer");
  assert.deepEqual(peer.frames.at(-1), { type: "ack", id: "a", ok: false, reason: "Lancez npm run chat puis utilisez /login." });
  unavailable.close("Fin de l’essai.");
  const hub = new EngineHub(session, log);
  t.after(() => hub.close("Fin de l’essai."));
  const resumed = new Peer();
  hub.attach(resumed);
  send(hub, resumed, "b", "");
  await hub.waitForTurn();
  const failure = events().at(-1)!;
  assert.equal(failure.type, "turn_failed");
  assert.ok(failure.turnId);
  assert.deepEqual(failure.data.reason, { text: "Échec [REDACTED]", truncated: false, redactedChars: 16 });
  assert.deepEqual(resumed.frames.at(-1), { type: "result", turnId: failure.turnId, ok: false, reason: "Échec [REDACTED]" });
});

test("--attach refuse un moteur dont le pid est mort", t => {
  const { log, root } = journal(t);
  const ended = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 });
  assert.equal(ended.status, 0);
  assert.throws(() => process.kill(ended.pid, 0), { code: "ESRCH" });
  publishEngine(log.directory, { pid: ended.pid, sessionId: log.identity.sessionId, url, token, startedAt: new Date().toISOString() });
  const result = spawnSync(process.execPath, ["src/cli.ts", "--attach"], { encoding: "utf8", timeout: 5000,
    env: { ...process.env, HARNESS_SESSION_LOG_DIR: root } });
  assert.equal(result.status, 1, result.error?.message);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /stale engine\.json file/);
  assert.doesNotMatch(result.stderr, /reconnect|afafafaf/);
});

test("--attach choisit le plus récent des moteurs vivants, malgré un fichier périmé ou abîmé", t => {
  const { root } = journal(t), ended = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 });
  const directory = (name: string) => { const path = join(root, name); mkdirSync(path); return path; };
  const publish = (name: string, pid: number, startedAt: string) => { const info = { pid, sessionId: name, url, token, startedAt }; publishEngine(directory(name), info); return info; };
  publish("mort", ended.pid, "2026-12-03T00:00:00.000Z");
  assert.throws(() => findEngine(root), /stale engine\.json file/);
  writeFileSync(join(directory("abime"), "engine.json"), "");
  assert.throws(() => findEngine(root), /Invalid engine\.json file|stale engine\.json file/);
  publish("ancien", process.pid, "2026-12-01T00:00:00.000Z");
  const recent = publish("vivant", process.pid, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(findEngine(root), recent);
  // Le numéro d'un moteur mort peut être celui d'un autre programme.
  publish("reutilise", process.pid, "2026-12-04T00:00:00.000Z");
  writeFileSync(join(root, "reutilise/session.json"), JSON.stringify({ processStarted: "Thu Jan  1 00:00:00 1970", processStartedUtc: "Thu Jan  1 00:00:00 1970" }));
  assert.deepEqual(findEngine(root), recent);
  // Un dossier demandé n'est jamais remplacé par un autre.
  assert.throws(() => findEngine(root, join(root, "mort")), /stale engine\.json file/);
  assert.throws(() => findEngine(root, join(root, "abime")), /Invalid engine\.json file/);
});

test("Une correction du moteur précède la remise sans ouvrir un deuxième tour", async t => {
  const peer = new Peer();
  let calls = 0;
  // Renvoyée après une coupure qui a emporté l'accusé, la même correction n'est lue qu'une fois.
  const id = crypto.randomUUID(), steer = () => command(hub, peer, { type: "steer", id, text: "Donne le nouveau total" }), acks = () => peer.frames.filter(f => f.type === "ack" && f.id === id && f.ok).length;
  const { hub, events } = await engine(t, (model, context) => {
    if (++calls === 1) {
      steer(); steer();
      return cell(model, "await task.finish(dict(status='done', artifact=1, checks=[], remaining=[]))", "old");
    }
    assert.equal(calls, 2);
    assert.match(JSON.stringify(context.messages.at(-1)), /nouveau total/);
    return cell(model, "await task.finish(dict(status='done', artifact=2, checks=[], remaining=[]))", "new");
  });
  hub.attach(peer);
  send(hub, peer, "1", "total");
  await hub.waitForTurn();
  assert.equal(calls, 2);
  assert.ok(peer.frames.some(f => f.type === "result" && f.ok && f.task?.artifact === 2));
  assert.equal(events().filter(e => e.type === "turn_started").length, 1);
  assert.equal(events().filter(e => e.type === "user_message").length, 2);
  // Même après son tour, le moteur sait qu'il l'a reçue. Une autre arrive trop tard.
  steer();
  assert.equal(acks(), 3);
  command(hub, peer, { type: "steer", id: "late", text: "trop tard" });
  assert.ok(peer.frames.some(f => f.type === "ack" && f.id === "late" && !f.ok));
});

test("le moteur démarre sur le modèle et l'effort donnés au lancement", { timeout: 60_000 }, async t => {
  assert.deepEqual(parseSubagentsArgs(["--model", "openai/gpt-4o", "--effort", "low", "--serve"]), { args: ["--serve"], subagents: "enabled", model: "openai/gpt-4o", effort: "low" });
  for (const args of [["--model"], ["--model", "--serve"], ["--effort", "énorme"], ["--effort", "low", "--effort", "high"], ["--model", "a/b", "--model", "a/c"]])
    assert.throws(() => parseSubagentsArgs(args), /Usage/, args.join(" "));

  const root = mkdtempSync(join(tmpdir(), "harness-moteur-choix-"));
  let engine: ChildProcess | undefined;
  // Un arrêt demandé, pas SIGKILL : le moteur ferme son Python et efface lui-même ses dossiers.
  t.after(async () => {
    if (engine?.kill("SIGTERM")) await once(engine, "exit");
    const left = readdirSync(join(root, ".octave/runtime"));
    rmSync(root, { recursive: true, force: true });
    assert.deepEqual(left, []);
  });
  writePreferences(join(root, "auth"), { model: "openai/gpt-4.1", effort: "medium" });
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const env = { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
    HOME: root, HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions") };
  const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8", timeout: 30_000 });

  engine = spawn(process.execPath, [cli, "--serve", "--model", "openai/gpt-4o-mini", "--effort", "low"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const file = await new Promise<string>((done, fail) => {
    createInterface({ input: engine!.stdout! }).on("line", line => { const path = /^Connection file: (.+)$/.exec(line)?.[1]; if (path) done(path); });
    engine!.once("exit", code => fail(new Error(`moteur sorti (${code})`)));
  });
  const access = JSON.parse(readFileSync(file, "utf8")) as { url: string; token: string };
  const socket = new WebSocket(`${access.url}?token=${access.token}`);
  t.after(() => socket.terminate());
  const settings = await new Promise<{ model: string; effort: string }>((done, fail) => {
    socket.on("message", data => { const frame = JSON.parse(String(data)) as { type: string; settings?: { model: string; effort: string } }; if (frame.type === "settings") done(frame.settings!); });
    socket.on("error", fail);
  });
  assert.deepEqual({ model: settings.model, effort: settings.effort }, { model: "openai/gpt-4o-mini", effort: "low" }, "avant PI_MODEL et les préférences");

  const unknown = run(["--serve", "--model", "openai/modele-inexistant"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /\[error\] Unknown model in the Pi catalog: openai\/modele-inexistant/, "un modèle demandé et inconnu ne se rabat pas sur le défaut");
  assert.match(run(["--effort", "low", "demande"]).stderr, /--model and --effort require --chat or --serve/);
  assert.match(run(["--chat", "--chatgpt", "--model", "openai/gpt-4o"]).stderr, /--model cannot be combined with --chatgpt/);
});
