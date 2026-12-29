import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { WebSocket as WsClient } from "ws";
import { prepareAttachment } from "../gui/attachments.ts";
import { parseGuiArgs } from "../gui/server/launch.ts";
import { startGuiServer } from "../gui/server/static.ts";
import { restoredDraft } from "../gui/src/lib/format.ts";
import { LOST, OFFLINE, UNCONFIRMED, createEngineClient } from "../gui/src/protocol/client.ts";
import type { ConnectionStatus, EngineClientOptions, SocketLike } from "../gui/src/protocol/client.ts";
import type { Command, Frame } from "../gui/src/protocol/frames.ts";
import { pendingQuestions } from "../gui/src/store/state.ts";
import { initialState, queueSteer, reduce, takeReturnedSteers } from "../gui/src/store/reducer.ts";
import type { AppState } from "../gui/src/store/state.ts";
import { createStore } from "../gui/src/store/store.ts";
import { EngineHub } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineCommand } from "../src/engine/protocol.ts";
import { startEngineServer } from "../src/engine/server.ts";
import { SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 10000 };
/** Contrôle du typage seul : la page et le moteur décrivent chacun leurs commandes, `tsc` refuse ici celle que le moteur ne connaît pas. */
const accepted = (command: Command): EngineCommand => command;
type Listener = (event: { data?: unknown }) => void;

class FakeSocket implements SocketLike {
  readyState = 0;
  readonly url: string;
  readonly sent: Record<string, unknown>[] = [];
  private readonly listeners = new Map<string, Listener[]>();
  constructor(url: string) { this.url = url; }
  addEventListener(type: string, listener: Listener): void { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  private emit(type: string, event: { data?: unknown } = {}): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { if (this.readyState === 3) return; this.readyState = 3; this.emit("close"); }
  open(): void { this.readyState = 1; this.emit("open"); }
  frame(value: unknown): void { this.emit("message", { data: typeof value === "string" ? value : JSON.stringify(value) }); }
  raw(data: unknown): void { this.emit("message", { data }); }
}

function harness(overrides: Partial<EngineClientOptions> = {}) {
  const sockets: FakeSocket[] = [], frames: Frame[] = [], statuses: ConnectionStatus[] = [];
  const timers: { at: number; run(): void }[] = [];
  let clock = 0;
  const client = createEngineClient({ url: "ws://127.0.0.1:4000/", token: "jeton", now: () => clock,
    createSocket(url) { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
    setTimer(run, ms) { const timer = { at: clock + ms, run }; timers.push(timer); return timer; },
    clearTimer(timer) { const index = timers.indexOf(timer as (typeof timers)[number]); if (index >= 0) timers.splice(index, 1); },
    onFrame: frame => { frames.push(frame); }, onStatus: status => { statuses.push(status); }, ...overrides });
  return { client, sockets, frames, statuses, timers,
    advance(ms: number) {
      clock += ms;
      for (const timer of timers.filter(entry => entry.at <= clock).sort((a, b) => a.at - b.at)) {
        const index = timers.indexOf(timer);
        if (index >= 0) { timers.splice(index, 1); timer.run(); }
      }
    },
    last: () => sockets.at(-1)!,
    since: (socket: FakeSocket) => new URL(socket.url).searchParams.get("since"),
  };
}
const hello = (extra: Record<string, unknown> = {}) => ({ type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "openai/gpt-essai", activity: "idle", ...extra });
const at = (seq: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
const event = (seq: number, type: string, data: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ type: "event", event: { schemaVersion: 1, sessionId: "s1", seq, at: at(seq), turnId: "s1:1", type, agentId: "main", data, ...extra } });
const excerpt = (text: string, truncated = false) => ({ text, truncated, redactedChars: text.length });
const seqs = (frames: Frame[]) => frames.flatMap(frame => frame.type === "event" ? [frame.event.seq] : []);
function goLive(socket: FakeSocket, seq = 0, extra: Record<string, unknown> = {}): void {
  socket.open();
  socket.frame(hello(extra));
  socket.frame({ type: "live", seq });
}
function feed(state: AppState, frames: unknown[]): AppState {
  for (const frame of frames) reduce(state, frame as Frame);
  return state;
}
const kinds = (state: AppState) => state.thread.map(item => item.kind);

test("le client web reprend après une coupure sans trou ni doublon", () => {
  const h = harness();
  h.client.start();
  const first = h.last();
  assert.equal(h.since(first), null);
  assert.equal(new URL(first.url).searchParams.get("token"), "jeton");
  first.open();
  first.frame(hello());
  first.frame(event(1, "turn_started"));
  first.frame(event(2, "assistant_message", { excerpt: excerpt("Bonjour") }));
  first.frame({ type: "result", turnId: "s1:1", ok: true, text: "Bonjour" });
  first.frame({ type: "live", seq: 2 });
  assert.deepEqual(h.client.status, { phase: "live" });

  first.close();
  assert.deepEqual(h.client.status, { phase: "offline", attempt: 1, retryAt: 500 });
  h.advance(500);
  assert.equal(h.sockets.length, 2);
  assert.equal(h.since(h.last()), "2");
  // Un moteur muet est abandonné après le délai de poignée de main, et l'attente s'allonge.
  h.advance(5000);
  assert.deepEqual(h.client.status, { phase: "offline", attempt: 2, retryAt: 6500 });
  h.advance(1000);
  const third = h.last();
  assert.equal(h.sockets.length, 3);
  assert.equal(h.since(third), "2");
  third.open();
  third.frame(hello());
  // Le moteur rejoue le résultat ancré au curseur : il est dédoublonné par turnId, comme un seq déjà vu.
  third.frame({ type: "result", turnId: "s1:1", ok: true, text: "Bonjour" });
  third.frame(event(2, "assistant_message", { excerpt: excerpt("Bonjour") }));
  third.frame(event(3, "turn_settled", { reusable: true }));
  third.frame({ type: "live", seq: 3 });
  assert.deepEqual(seqs(h.frames), [1, 2, 3]);
  assert.equal(h.frames.filter(frame => frame.type === "result").length, 1);
  assert.deepEqual(h.client.status, { phase: "live" });
  third.close();
  assert.deepEqual(h.client.status, { phase: "offline", attempt: 1, retryAt: 7000 }, "le compteur d'essais repart après un direct");
  h.advance(500);
  assert.equal(h.since(h.last()), "3");
});

test("un message écrit hors ligne part à la reconnexion", async () => {
  const h = harness();
  h.client.start();
  const queued = h.client.send("bonjour");
  assert.equal(h.client.queued, true);
  assert.deepEqual(await h.client.send("second"), { ok: false, reason: "A message is already waiting for reconnection." });
  assert.deepEqual(await h.client.steer("corrige"), { ok: false, reason: OFFLINE });
  assert.deepEqual(await h.client.answer("q1", "2"), { ok: false, reason: OFFLINE });
  assert.deepEqual(await h.client.interrupt(), { ok: false, reason: OFFLINE });
  const socket = h.last();
  socket.open();
  socket.frame(hello());
  assert.equal(socket.sent.length, 0, "rien ne part avant le direct");
  socket.frame({ type: "live", seq: 0 });
  assert.equal(socket.sent.length, 1);
  assert.deepEqual([socket.sent[0]!.type, socket.sent[0]!.text, typeof socket.sent[0]!.id], ["send", "bonjour", "string"]);
  assert.equal(h.client.queued, false);
  socket.frame({ type: "ack", id: socket.sent[0]!.id, ok: true });
  assert.deepEqual(await queued, { ok: true });

  // Un refus du moteur revient tel quel, avec sa raison.
  const refused = h.client.send("encore");
  socket.frame({ type: "ack", id: socket.sent[1]!.id, ok: false, reason: "A request is already in progress." });
  assert.deepEqual(await refused, { ok: false, reason: "A request is already in progress." });

  // Un message en attente peut être repris avant de partir.
  socket.close();
  const held = h.client.send("à reprendre");
  assert.equal(h.client.unqueue(), "à reprendre");
  assert.equal((await held).ok, false);
  h.advance(500);
  goLive(h.last());
  assert.deepEqual(h.last().sent, []);
});

test("un envoi sans accusé n'est jamais renvoyé d'office", async () => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const lost = h.client.send("lance les tests");
  const steer = h.client.steer("corrige");
  assert.equal(h.last().sent.length, 2);
  h.last().close();
  assert.deepEqual(await steer, { ok: false, reason: "Connection lost before acknowledgment.", uncertain: true });
  h.advance(500);
  const second = h.last();
  second.open();
  second.frame(hello({ activity: "turn" }));
  second.frame(event(1, "request_accepted", { requestId: h.sockets[0]!.sent[0]!.id }));
  second.frame(event(2, "user_message", { excerpt: excerpt("lance les tests") }));
  second.frame({ type: "live", seq: 2 });
  assert.deepEqual(await lost, { ok: true }, "la relecture montre le message : il est arrivé");
  assert.deepEqual(second.sent, []);

  const unseen = h.client.send("autre demande");
  second.close();
  h.advance(500);
  goLive(h.last(), 2);
  assert.deepEqual(await unseen, { ok: false, reason: UNCONFIRMED, uncertain: true });
  assert.deepEqual(h.last().sent, [], "le client ne renvoie rien de lui-même");

  // Sans accusé alors que la connexion tient, l'issue reste incertaine après le délai.
  const silent = h.client.send("sans réponse");
  h.advance(10000);
  assert.deepEqual(await silent, { ok: false, reason: UNCONFIRMED, uncertain: true });
  assert.equal(h.last().sent.length, 1);
});

test("la page laisse à une branche le délai que le moteur lui donne", async () => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const merge = h.client.request({ type: "branch_settle", agentId: "a", action: "merge" }), diff = h.client.request({ type: "branch_diff", agentId: "b" });
  h.advance(60_000);
  for (const { id } of h.last().sent) h.last().frame({ type: "ack", id, ok: true });
  assert.deepEqual(await Promise.all([merge, diff]), [{ ok: true }, { ok: true }]);
  // Un moteur muet reste signalé.
  const silent = h.client.request({ type: "branch_diff", agentId: "b" });
  h.advance(70_000);
  assert.deepEqual(await silent, { ok: false, reason: UNCONFIRMED, uncertain: true });
});

test("une trame inconnue ou illisible est ignorée sans casser le client", () => {
  let fail = false;
  const seen: Frame[] = [];
  const h = harness({ onFrame(frame) { if (fail) throw new Error("vue en panne"); seen.push(frame); } });
  h.client.start();
  const socket = h.last();
  socket.frame(event(1, "turn_started"));
  assert.equal(h.client.ignoredFrames, 1, "rien n'est transmis avant hello");
  goLive(socket);
  socket.frame("{");
  socket.frame({ type: "telemetry", payload: 1 });
  socket.frame({ type: "event", event: { seq: "x", type: "turn_started" } });
  socket.frame({ type: "result", ok: true });
  socket.frame([1, 2]);
  socket.raw(new Uint8Array([1, 2]));
  assert.equal(h.client.ignoredFrames, 7);
  fail = true;
  socket.frame(event(1, "turn_started"));
  fail = false;
  socket.frame(event(2, "turn_settled", { reusable: true }));
  assert.deepEqual(seqs(seen), [2]);
  assert.deepEqual(h.client.status, { phase: "live" });

  // Le réducteur écarte une trame qui le ferait lever et garde un état cohérent.
  const state = feed(initialState(), [hello()]);
  const hostile = { type: "event", event: { seq: 1, at: at(1), turnId: null, type: "worker_created", agentId: "child:1",
    get data(): never { throw new Error("donnée illisible"); } } };
  reduce(state, hostile as unknown as Frame);
  assert.equal(state.dropped, 1);
  feed(state, [event(2, "user_message", { excerpt: excerpt("Toujours là ?") }), { type: "trace", event: { type: "futur", agentId: "main", valeur: 1 } },
    { type: "agent", agentId: "main", event: { type: "futur" } }]);
  assert.deepEqual(kinds(state), ["user"]);
  assert.equal(state.dropped, 1);
});

test("un moteur d'une autre version n'est pas relancé en boucle", async () => {
  const h = harness();
  h.client.start();
  h.last().open();
  h.last().frame(hello({ protocol: 2 }));
  assert.deepEqual(h.client.status, { phase: "stopped", kind: "incompatible", reason: "The engine protocol version is incompatible with this interface." });
  assert.equal(h.last().readyState, 3);
  h.advance(60000);
  assert.equal(h.sockets.length, 1);
  assert.deepEqual(h.frames, []);
  assert.deepEqual(await h.client.send("perdu"), { ok: false, reason: OFFLINE });

  // Un message rendu ne remplace pas ce qui a été écrit pendant l'attente.
  assert.equal(restoredDraft("premier", ""), "premier");
  assert.equal(restoredDraft("premier", "suite écrite entre-temps"), "premier\nsuite écrite entre-temps");

  // Un message qui attendait la reconnexion est rendu : il ne partira pas vers ce moteur.
  const held = harness();
  held.client.start();
  const waiting = held.client.send("en attente");
  held.last().open();
  held.last().frame(hello({ schemaVersion: 2 }));
  assert.deepEqual(await waiting, { ok: false, reason: OFFLINE });
  assert.equal(held.client.queued, false);

  const closing = harness();
  closing.client.start();
  goLive(closing.last());
  closing.last().frame({ type: "closing", reason: "Engine shutting down." });
  assert.deepEqual(closing.client.status, { phase: "stopped", kind: "closing", reason: "Engine shutting down." });
  closing.advance(60000);
  assert.equal(closing.sockets.length, 1);
  closing.client.retryNow();
  assert.equal(closing.sockets.length, 1, "après un arrêt définitif, aucun nouvel essai : le moteur relancé change de port et de jeton");

  // Un moteur qui sert une autre session : l'ancien curseur ne vaut plus, l'état est remis à zéro.
  let resets = 0;
  const changed = harness({ onReset() { resets++; } });
  changed.client.start();
  const first = changed.last();
  first.open();
  first.frame(hello());
  first.frame(event(4, "turn_started"));
  first.frame({ type: "live", seq: 4 });
  first.close();
  changed.advance(500);
  assert.equal(changed.since(changed.last()), "4");
  changed.last().open();
  changed.last().frame(hello({ sessionId: "s2" }));
  assert.equal(resets, 1);
  assert.equal(changed.sockets.length, 3);
  assert.equal(changed.since(changed.last()), null);
});

const turn = (full: string) => [
  event(1, "session_started", { cwd: "/tmp/projet/octave" }, { turnId: null, agentId: undefined }),
  event(2, "turn_started"),
  event(3, "user_message", { excerpt: excerpt("Compare les deux parseurs\net garde le meilleur.") }),
  event(4, "assistant_message", { excerpt: excerpt("Je lis le module."), stopReason: "toolUse" }),
  event(5, "tool_started", { toolCallId: "tc1", toolName: "python_repl", code: excerpt("# lire le module\nprint(open('elf.py').read())") }),
  event(6, "cell_started", { toolCallId: "tc1", cellId: "cell-1" }),
  event(7, "python_activity", { toolCallId: "tc1", cellId: "cell-1", channel: "stdout", receivedChars: 120, fragments: 2 }),
  event(8, "cell_finished", { toolCallId: "tc1", cellId: "cell-1", status: "ok" }),
  event(9, "tool_finished", { toolCallId: "tc1", toolName: "python_repl", isError: false }),
  event(10, "assistant_message", { excerpt: excerpt(full.slice(0, 4096), true), stopReason: "stop" }),
  event(11, "context_gauge", { percent: 62, tokens: 1, window: 2, source: "provider" }),
  event(12, "turn_settled", { reusable: true }),
];

test("le fil se reconstruit depuis le journal puis suit le direct", () => {
  const full = "Réponse ".repeat(700);
  assert.ok(full.length > 4096);
  const state = feed(initialState(), [hello(), ...turn(full)]);
  assert.equal(state.session?.activity, "idle", "un tour relu ne change pas l'activité annoncée par hello");
  assert.deepEqual(kinds(state), ["user", "assistant", "cell", "assistant"]);
  const excerpted = state.thread.at(-1)!;
  assert.ok(excerpted.kind === "assistant" && excerpted.truncated);
  feed(state, [{ type: "result", turnId: "s1:1", ok: true, text: full }, { type: "live", seq: 12 }]);
  const last = state.thread.at(-1)!;
  assert.deepEqual(kinds(state), ["user", "assistant", "cell", "assistant"]);
  assert.ok(last.kind === "assistant" && last.text === full && !last.truncated);
  assert.equal(state.title, "Compare les deux parseurs");
  assert.deepEqual([state.session?.model, state.session?.cwd, state.session?.contextPercent], ["openai/gpt-essai", "/tmp/projet/octave", 62]);
  assert.equal(state.lastSeq, 12);

  // Rejouer les mêmes trames (reprise au curseur) ne double rien.
  feed(state, [...turn(full), { type: "result", turnId: "s1:1", ok: true, text: full }]);
  assert.deepEqual(kinds(state), ["user", "assistant", "cell", "assistant"]);

  const second = { turnId: "s1:2" };
  feed(state, [event(13, "turn_started", {}, second), event(14, "user_message", { excerpt: excerpt("Et maintenant ?") }, second)]);
  assert.equal(state.session?.activity, "turn");
  feed(state, [{ type: "agent", agentId: "main", event: { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "Je réfl" }] } } }]);
  assert.equal(state.streaming.main, "Je réfl");
  feed(state, [event(15, "user_message", { excerpt: excerpt("Plus court.") }, second)]);
  const steered = state.thread.at(-1)!;
  assert.ok(steered.kind === "user" && steered.steer, "un second message du même tour est une réorientation");
  feed(state, [event(16, "assistant_message", { excerpt: excerpt("Voilà."), stopReason: "stop" }, second)]);
  // Une remise structurée : le moteur rend son JSON dans `text`, la réponse lisible est dans `task`.
  const handoff = { status: "done", artifact: { answer: "Voilà. En bref : B." }, checks: ["tests passés"], remaining: [] };
  assert.equal(state.streaming.main, undefined);
  feed(state, [{ type: "result", turnId: "s1:2", ok: true, text: JSON.stringify(handoff), task: handoff }]);
  const answer = state.thread.at(-1)!;
  assert.ok(answer.kind === "assistant" && answer.text === "Voilà. En bref : B." && answer.task?.checks[0] === "tests passés");
  assert.equal(state.session?.activity, "idle");
  assert.equal(state.thread.filter(item => item.kind === "assistant").length, 3);
  feed(state, [event(17, "turn_settled", { reusable: false }, second)]);
  assert.equal(state.session?.activity, "closed");
});

test("une cellule garde son code, son état et la sortie vue en direct", () => {
  const state = feed(initialState(), [hello(), ...turn("Fini."), { type: "live", seq: 12 }]);
  const replayed = state.cells[state.cellOrder[0]!]!;
  assert.deepEqual([replayed.number, replayed.label, replayed.status, replayed.agentId, replayed.cellId], [1, "lire le module", "ok", "main", "cell-1"]);
  assert.equal(replayed.code, "# lire le module\nprint(open('elf.py').read())");
  assert.equal(Date.parse(replayed.endedAt!) - Date.parse(replayed.startedAt), 3000, "la durée vient des horodatages du journal");
  assert.equal(replayed.output, "unseen");
  assert.deepEqual(replayed.received, { stdout: 120 });

  const live = { turnId: "s1:2" };
  feed(state, [
    event(13, "tool_started", { toolCallId: "tc2", toolName: "python_repl" }, live),
    event(14, "cell_started", { toolCallId: "tc2", cellId: "cell-2" }, live),
    { type: "trace", event: { type: "cell_start", agentId: "main", cellId: "cell-2", code: "x = 6 * 7\nprint(x)" } },
    { type: "trace", event: { type: "runtime_event", agentId: "main", cellId: "cell-2", event: { event: "stdout", receivedChars: 3, fragments: 1 } } },
  ]);
  const second = state.cells[state.cellOrder[1]!]!;
  assert.deepEqual([second.status, second.code, second.label, second.output], ["running", "x = 6 * 7\nprint(x)", "x = 6 * 7", "unseen"]);
  feed(state, [
    { type: "trace", event: { type: "cell_end", agentId: "main", cellId: "cell-2", result: { status: "ok", stdout: "42\n", stderr: "", result: "None" } } },
    event(15, "cell_finished", { toolCallId: "tc2", cellId: "cell-2", status: "ok" }, live),
    event(16, "tool_finished", { toolCallId: "tc2", toolName: "python_repl", isError: false, code: excerpt("ignoré : le code est déjà connu") }, live),
  ]);
  assert.deepEqual([second.status, second.output, second.outputs], ["ok", "observed", { stdout: "42\n", result: "None" }]);
  assert.equal(second.code, "x = 6 * 7\nprint(x)");

  feed(state, [
    event(17, "tool_started", { toolCallId: "tc3", toolName: "python_repl" }, live),
    event(18, "cell_started", { toolCallId: "tc3", cellId: "cell-3" }, live),
    { type: "trace", event: { type: "cell_end", agentId: "main", cellId: "cell-3", outputTruncated: true,
      result: { status: "error", stdout: "", error: { ename: "ModuleNotFoundError", evalue: "No module named 'elf'", traceback: ["ligne 1\n"] } } } },
    event(19, "cell_finished", { toolCallId: "tc3", cellId: "cell-3", status: "error" }, live),
    event(20, "tool_finished", { toolCallId: "tc3", toolName: "python_repl", isError: true, code: excerpt("import elf") }, live),
  ]);
  const failed = state.cells[state.cellOrder[2]!]!;
  assert.deepEqual([failed.status, failed.code, failed.outputTruncated], ["error", "import elf", true]);
  assert.equal(failed.outputs.erreur, "ModuleNotFoundError: No module named 'elf'\nligne 1\n");

  feed(state, [
    event(21, "tool_started", { toolCallId: "tc4", toolName: "python_repl", code: excerpt("print('x' * 10**6)") }, live),
    event(22, "cell_started", { toolCallId: "tc4", cellId: "cell-4" }, live),
    { type: "trace", event: { type: "cell_end", agentId: "main", cellId: "cell-4", omitted: true, bytes: 70000 } },
    { type: "trace", event: { type: "cell_end", agentId: "main", cellId: "cell-inconnue", result: { status: "ok", stdout: "fantôme" } } },
    event(23, "tool_started", { toolCallId: "tc5", toolName: "bash" }, live),
    event(24, "turn_settled", { reusable: true }, live),
    event(25, "cell_started", { cellId: "cell-5" }, { turnId: null }),
    event(26, "cell_finished", { cellId: "cell-5", status: "ok" }, { turnId: null }),
  ]);
  const host = state.cells[state.cellOrder[4]!]!;
  assert.deepEqual([host.host, host.status, host.code, host.number, state.cellCount], [true, "ok", undefined, 0, 4], "une cellule de l'hôte est listée sans code ni numéro");
  const omitted = state.cells[state.cellOrder[3]!]!;
  assert.deepEqual([omitted.output, omitted.omittedBytes, omitted.outputs, omitted.status], ["omitted", 70000, {}, "interrupted"]);
  assert.equal(state.cellOrder.length, 5, "ni une trace orpheline ni un autre outil ne créent de cellule");
  assert.equal(state.thread.filter(item => item.kind === "cell").length, 4, "le fil ne montre que les cellules écrites par le principal");
});

test("une question s'affiche avec ses options puis se clôt", () => {
  const state = feed(initialState(), [hello({ activity: "turn" }), { type: "live", seq: 0 },
    { type: "user", event: { type: "question", id: "q1", text: "Quelle version ?", options: ["V2", "V3"] } },
    { type: "user", event: { type: "notification", text: "Je commence par V2." } }]);
  const question = (id: string) => state.thread.find(item => item.kind === "question" && item.id === id) as Extract<AppState["thread"][number], { kind: "question" }>;
  assert.deepEqual([question("q1").state, question("q1").options], ["open", ["V2", "V3"]]);
  assert.deepEqual(kinds(state), ["question", "notification"]);
  feed(state, [{ type: "user", event: { type: "answered", id: "q1" } }, { type: "user", event: { type: "answered", id: "inconnue" } }]);
  assert.equal(question("q1").state, "answered");

  feed(state, [{ type: "user", event: { type: "question", id: "q2", text: "Intégrer ?", options: [] } },
    { type: "user", event: { type: "question", id: "q3", text: "Supprimer la copie ?", options: [] } }]);
  // Coupure : le moteur ne renvoie après live que les questions encore ouvertes.
  feed(state, [hello({ activity: "turn" }), { type: "live", seq: 0 }]);
  assert.deepEqual([question("q2").state, question("q3").state], ["lost", "lost"]);
  feed(state, [{ type: "user", event: { type: "question", id: "q2", text: "Intégrer ?", options: [] } }]);
  assert.deepEqual([question("q2").state, question("q3").state, question("q1").state], ["open", "lost", "answered"]);
  feed(state, [{ type: "user", event: { type: "expired", id: "q2" } }]);
  assert.equal(question("q2").state, "expired");
  assert.equal(state.thread.filter(item => item.kind === "question").length, 3);
});

test("les questions restent accessibles au-dessus de la saisie quand le fil avance", () => {
  const first = { type: "user", event: { type: "question", id: "q1", text: "Version ?", options: ["V2", "V3"] } };
  const second = { type: "user", event: { type: "question", id: "q2", text: "Dossier ?", options: [] } };
  const state = feed(initialState(), [hello({ activity: "turn" }), { type: "live", seq: 0 }, first, second,
    ...Array.from({ length: 50 }, (_, i) => ({ type: "user", event: { type: "notification", text: "Étape " + i } }))]);
  const panel = (selected?: string) => {
    const { questions, index } = pendingQuestions(state, selected);
    return [questions.map(item => item.id), questions[index]?.id];
  };
  assert.deepEqual(panel(), [["q1", "q2"], "q1"]);
  assert.deepEqual(panel("q2"), [["q1", "q2"], "q2"]);
  feed(state, [{ type: "user", event: { type: "answered", id: "q2" } }]);
  assert.deepEqual(panel("q2"), [["q1"], "q1"]);
  const form = pendingQuestions(state).forms[0];
  assert.equal(form?.id, "q1");
  feed(state, [hello({ activity: "turn" }), { type: "live", seq: 0 }]);
  assert.deepEqual(panel(), [[], undefined]);
  assert.equal(pendingQuestions(state).forms[0], form, "le brouillon reste monté pendant la relecture");
  feed(state, [first, first]);
  assert.equal(pendingQuestions(state).forms[0], form);
  assert.deepEqual(panel(), [["q1"], "q1"]);
  feed(state, [{ type: "user", event: { type: "expired", id: "q1" } }]);
  assert.deepEqual(panel(), [[], undefined]);
  assert.deepEqual(pendingQuestions(state).forms, []);
  assert.deepEqual(kinds(state).slice(0, 2), ["question", "question"]);
});

test("un tour en échec s'affiche une seule fois", () => {
  const reason = "Accès au modèle refusé. " + "détail ".repeat(700);
  const state = feed(initialState(), [hello(), { type: "live", seq: 0 },
    event(1, "turn_started"), event(2, "user_message", { excerpt: excerpt("Bonjour") }),
    event(3, "turn_failed", { reason: excerpt(reason.slice(0, 4096), true) }),
    { type: "result", turnId: "s1:1", ok: false, reason },
    { type: "result", turnId: "s1:1", ok: false, reason }]);
  const failures = state.thread.filter(item => item.kind === "failure");
  assert.equal(failures.length, 1);
  assert.ok(failures[0]!.kind === "failure" && failures[0]!.reason === reason);
  assert.equal(state.session?.activity, "idle");
  // Un arrêt demandé s'affiche comme une interruption, pas comme une panne, même si le moteur le rend en échec.
  feed(state, [event(4, "turn_interrupted", { reason: excerpt("Interruption requested.") }, { turnId: "s1:2" }),
    event(5, "turn_failed", { reason: excerpt("Turn interrupted.") }, { turnId: "s1:2" }), { type: "result", turnId: "s1:2", ok: false, reason: "Turn interrupted." },
    { type: "result", turnId: "s1:9", ok: false, reason: "Échec sans événement de journal." }, { type: "error", reason: "Invalid JSON." }]);
  assert.deepEqual(kinds(state), ["user", "failure", "interrupted", "failure", "note"]);
  assert.equal(state.session?.activity, "idle");
  // Si l'arrêt a coûté la session (Python tué), l'échec n'est plus masqué.
  const lost = { turnId: "s1:3" };
  feed(state, [event(6, "turn_interrupted", { reason: excerpt("Interruption requested.") }, lost),
    event(7, "turn_failed", { reason: excerpt("Python is unavailable. The conversation has ended.") }, lost),
    { type: "result", turnId: "s1:3", ok: false, reason: "Python is unavailable. The conversation has ended." },
    event(8, "turn_settled", { reusable: false }, lost)]);
  assert.deepEqual(kinds(state).slice(-2), ["interrupted", "failure"]);
  const shown = state.thread.at(-1)!;
  assert.ok(shown.kind === "failure" && shown.reason === "Python is unavailable. The conversation has ended.");
});

test("un widget rangé plus haut ne dédouble pas l'échec du tour", () => {
  const state = feed(initialState(), [hello(), { type: "live", seq: 0 }, event(1, "turn_started"), event(2, "user_message", { excerpt: excerpt("Bonjour") }),
    event(3, "tool_started", { toolCallId: "a", toolName: "python_repl" }), event(4, "cell_started", { toolCallId: "a", cellId: "cell-1" }),
    event(5, "turn_failed", { reason: excerpt("Accès") }),
    event(6, "widget_shown", { widgetId: "w1", cellId: "cell-1", title: excerpt("Suivi") }),
    { type: "result", turnId: "s1:1", ok: false, reason: "Accès au modèle refusé." }]);
  assert.deepEqual(kinds(state), ["user", "cell", "widget", "failure"]);
  const shown = state.thread.at(-1)!;
  assert.ok(shown.kind === "failure" && shown.reason === "Accès au modèle refusé.");
});

test("la barre latérale suit les agents de la session et leur état", () => {
  const worker = { agentId: "child:1" }, branch = { agentId: "child:2" };
  const state = feed(initialState(), [hello({ activity: "turn" }), { type: "live", seq: 0 },
    event(1, "agent_configured", { model: "openai/gpt-essai", effectiveThinkingLevel: "max" }),
    event(2, "worker_created", { parentAgentId: "main", name: "revue-contrat", model: "openai/gpt-mini", objective: excerpt("Relire le contrat"), depth: 1, kind: "spawn" }, worker),
    event(3, "tool_started", { toolCallId: "w1", toolName: "python_repl", code: excerpt("print(1)") }, worker),
    event(4, "cell_started", { toolCallId: "w1", cellId: "cell-1" }, worker),
    event(5, "worker_created", { parentAgentId: "main", name: "essai-parseur", model: "openai/gpt-essai", objective: excerpt("Réécrire"), depth: 1, kind: "fork" }, branch),
    event(6, "worker_created", { parentAgentId: "child:1", name: "sous-lecture", model: "openai/gpt-mini", objective: excerpt("Lire"), depth: 2, kind: "spawn" }, { agentId: "child:3" }),
    // Cellule d'amorçage lancée par l'hôte : elle ne compte pas parmi les cellules du worker.
    event(7, "cell_started", { cellId: "cell-0" }, worker),
  ]);
  assert.deepEqual(state.agentOrder, ["main", "child:1", "child:2", "child:3"]);
  assert.deepEqual([state.agents["child:1"]!.name, state.agents["child:1"]!.model, state.agents["child:1"]!.cells, state.agents["child:1"]!.status], ["revue-contrat", "openai/gpt-mini", 1, "running"]);
  assert.deepEqual([state.agents["child:2"]!.kind, state.agents["child:3"]!.parentId, state.agents["child:3"]!.depth], ["fork", "child:1", 2]);
  assert.equal(state.session?.effort, "max");
  assert.equal(state.thread.filter(item => item.kind === "cell").length, 0, "les cellules d'un worker ne s'affichent pas dans le fil du principal");
  feed(state, [
    event(8, "task_finished", { status: "done", result: excerpt(JSON.stringify({ status: "done", artifact: "ok", checks: ["pytest : 6 passés", "ruff : aucun défaut"], remaining: ["documenter"] })) }, worker),
    event(9, "agent_settled", { status: "done", durationMs: 4200, resultStatus: "done" }, worker),
    event(10, "agent_settled", { status: "error", durationMs: 600000, resultStatus: null }, branch),
  ]);
  const done = state.agents["child:1"]!, failed = state.agents["child:2"]!;
  assert.deepEqual([done.status, done.resultStatus, done.checks?.length, done.remaining, done.durationMs], ["done", "done", 2, ["documenter"], 4200]);
  assert.deepEqual([failed.status, failed.resultStatus], ["error", undefined]);
  assert.equal(state.cells[state.cellOrder[0]!]!.status, "interrupted", "une cellule encore ouverte à la fin de l'agent est close");
  assert.deepEqual(kinds(state), ["delegation", "delegation", "handoff", "handoff"]);
});

function http(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
      response.on("error", reject);
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

test("le serveur local ne remet le jeton qu'à la page ouverte par le lanceur", timeout, async t => {
  const base = mkdtempSync(join(tmpdir(), "octave-gui-")), root = join(base, "dist");
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Octave</title>");
  writeFileSync(join(root, "assets", "app.js"), "export {};");
  writeFileSync(join(base, "secret.json"), "{\"hors\":\"dossier\"}");
  const token = "a".repeat(64);
  let access: { url: string; token: string } | undefined = { url: "ws://127.0.0.1:4999/", token };
  const server = await startGuiServer({ root, engine: () => access });
  t.after(async () => { await server.close(); rmSync(base, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.port}`;
  assert.deepEqual(server.origins, [origin, `http://localhost:${server.port}`]);

  const page = await http(server.port, "/");
  assert.equal(page.status, 200);
  assert.match(String(page.headers["content-security-policy"]), /connect-src 'self' ws:\/\/127\.0\.0\.1:4999;/);
  assert.match(String(page.headers["content-security-policy"]), /default-src 'none'; script-src 'self';/);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.equal((await http(server.port, "/assets/app.js")).status, 200);
  for (const path of ["/../secret.json", "/..%2Fsecret.json", "/%2e%2e/secret.json", "/assets/../../secret.json", "/absent.js", "/assets", "/%00.html"])
    assert.notEqual((await http(server.port, path)).status, 200, path);
  assert.equal((await http(server.port, "/", { headers: { Host: "ailleurs.test" } })).status, 403);
  assert.equal((await http(server.port, "/", { headers: { Host: `127.0.0.1:${server.port + 1}` } })).status, 403);
  assert.equal((await http(server.port, "/", { headers: { Host: `localhost:${server.port}` } })).status, 200);
  assert.equal((await http(server.port, "/", { method: "DELETE" })).status, 405);

  const link = server.mintLink("principal");
  const key = new RegExp(`^${origin}/\\?moteur=principal#cle=([0-9a-f]{64})$`).exec(link)?.[1];
  assert.ok(key, "la clé voyage dans le fragment, que le navigateur n'envoie à aucun serveur");
  const ask = (body: unknown, headers: Record<string, string> = {}) => http(server.port, "/api/session",
    { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const responses = [await ask({ key }, { Origin: "https://ailleurs.test" }), await ask({ key }, { Origin: "null" }), await ask({ key: "b".repeat(64) }), await ask({}),
    await ask({ key }, { "Content-Type": "text/plain" }), await ask({ key }, { Host: "ailleurs.test" }), await http(server.port, "/api/session"),
    await ask({ key: "x".repeat(4000) })];
  assert.deepEqual(responses.map(response => response.status), [403, 403, 403, 403, 403, 403, 405, 413]);
  access = undefined;
  assert.equal((await ask({ key })).status, 503, "sans moteur prêt, la clé n'est pas consommée");
  access = { url: "ws://127.0.0.1:4999/", token };
  const granted = await ask({ key });
  assert.equal(granted.status, 200);
  assert.deepEqual(JSON.parse(granted.body), access);
  assert.equal(granted.headers["cache-control"], "no-store");
  assert.equal((await ask({ key })).status, 403, "la clé ne sert qu'une fois");
  const other = /#cle=(.+)$/.exec(server.mintLink("principal"))![1];
  assert.equal((await ask({ key: other }, { Origin: `http://localhost:${server.port}`, Host: `localhost:${server.port}` })).status, 200);
  for (const response of [page, granted, ...responses]) {
    assert.equal(response.headers["access-control-allow-origin"], undefined);
    assert.ok(!response.body.includes(token) || response === granted, "le jeton n'apparaît que dans la réponse accordée");
  }

  assert.deepEqual(parseGuiArgs(["--port", "4100", "--resume", "abc"]), { port: 4100, engine: ["--resume", "abc"] });
  assert.deepEqual(parseGuiArgs([]), { port: undefined, engine: [] });
  assert.deepEqual(parseGuiArgs(["--choose-folder", "--effort", "low"]), { port: undefined, chooseFolder: true, engine: ["--effort", "low"] });
  for (const args of [["--navigateur"], ["--no-open"], ["--link-json"], ["--allow-origin", "https://ailleurs.test"], ["--serve"], ["--port", "99999"], ["--port"]]) assert.throws(() => parseGuiArgs(args), /Usage/);
});

async function until(check: () => boolean, signal: AbortSignal): Promise<void> {
  while (!check()) {
    signal.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("l'interface web suit un vrai moteur détaché depuis son origine autorisée", timeout, async (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "octave-gui-moteur-"));
  const log = new SessionLog({ root, model: "openai/gpt-essai", mode: "chat", environment: {} });
  const origin = "http://127.0.0.1:4173";
  let turns = 0;
  // Faux agent Pi : ses événements passent par le vrai `SessionLog.onAgent`, qui écrit le journal que la page relit.
  let emit: (event: unknown) => void = () => {};
  log.onAgent({ subscribe(listener: (event: unknown) => void) { emit = listener; return () => {}; } } as never, "main");
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn(prompt) {
    const cellId = `cell-${++turns}`, toolCallId = `outil-${turns}`, code = `# tour ${turns}\nprint(${JSON.stringify(prompt)})`;
    emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: prompt }] } });
    emit({ type: "tool_execution_start", toolCallId, toolName: "python_repl", args: { code } });
    // Comme la session réelle : chaque trace passe par le journal puis par le relais du direct.
    for (const trace of [{ type: "cell_start", agentId: "main", toolCallId, cellId, code },
      { type: "cell_end", agentId: "main", toolCallId, cellId, result: { status: "ok", stdout: `${prompt}\n` } }]) { log.onTrace(trace); hub.onTrace(trace); }
    emit({ type: "tool_execution_end", toolCallId, toolName: "python_repl", isError: false });
    if (prompt === "échoue") throw new Error("panne");
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: `Réponse à ${prompt}` }], stopReason: "stop" } });
    return `Réponse à ${prompt}`;
  } }, log);
  const server = await startEngineServer(hub, log, { allowedOrigins: [origin] });
  const info = JSON.parse(readFileSync(server.path, "utf8")) as { url: string; token: string };
  const sockets: WsClient[] = [];
  const connect = (from: string) => {
    const store = createStore();
    const client = createEngineClient({ url: info.url, token: info.token, retryDelay: () => 20,
      createSocket(url) { const socket = new WsClient(url, { origin: from }); socket.on("error", () => {}); sockets.push(socket); return socket as unknown as SocketLike; },
      onFrame: frame => store.receive(frame), onStatus: status => store.setConnection(status), onReset: () => store.reset() });
    t.after(() => client.close());
    client.start();
    return { store, client };
  };
  t.after(async () => {
    try { log.finish("finished"); }
    finally { try { await server.close("Fin de l’essai."); } finally { rmSync(root, { recursive: true, force: true }); } }
  });

  const { store, client } = connect(origin);
  await until(() => store.connection.phase === "live", t.signal);
  assert.deepEqual([store.state.session?.id, store.state.session?.model, store.state.session?.activity], [log.identity.sessionId, "openai/gpt-essai", "idle"]);
  assert.deepEqual(await client.send("bonjour"), { ok: true });
  // La réponse et la fin du tour arrivent dans deux trames : on attend la seconde avant de lire l'état au repos.
  await until(() => store.state.thread.some(item => item.kind === "assistant") && store.state.session?.activity === "idle", t.signal);
  const answer = store.state.thread.find(item => item.kind === "assistant");
  assert.ok(answer?.kind === "assistant" && answer.text === "Réponse à bonjour");
  const cell = store.state.cells[store.state.cellOrder[0]!]!;
  assert.deepEqual([cell.status, cell.label, cell.output, cell.outputs], ["ok", "tour 1", "observed", { stdout: "bonjour\n" }]);
  // Le journal écrit par le vrai `SessionLog` remplit le fil : demande, cellule numérotée, une seule réponse.
  assert.deepEqual(store.state.thread.map(item => item.kind), ["user", "cell", "assistant"]);
  assert.deepEqual([cell.host, cell.number, store.state.cellCount, store.state.title], [false, 1, 1, "bonjour"]);
  assert.equal(store.state.session?.activity, "idle");

  // Coupure brutale : le client revient seul avec son curseur, sans rien doubler.
  const before = { thread: store.state.thread.length, seq: store.state.lastSeq, cells: store.state.cellOrder.length };
  sockets[0]!.terminate();
  await until(() => store.connection.phase !== "live", t.signal);
  await until(() => store.connection.phase === "live", t.signal);
  assert.equal(new URL(sockets.at(-1)!.url).searchParams.get("since"), String(before.seq));
  assert.deepEqual({ thread: store.state.thread.length, seq: store.state.lastSeq, cells: store.state.cellOrder.length }, before);
  assert.deepEqual(await client.send("échoue"), { ok: true });
  await until(() => store.state.thread.some(item => item.kind === "failure"), t.signal);
  assert.equal(store.state.thread.filter(item => item.kind === "failure").length, 1);
  assert.equal(store.state.cellOrder.length, 2);
  assert.equal(store.state.dropped, 0);
  assert.equal(client.ignoredFrames, 0, "toutes les trames d'un vrai moteur sont comprises");

  // Un rechargement de page repart de zéro et retrouve le même fil par la relecture seule.
  const reloaded = connect(origin);
  await until(() => reloaded.store.connection.phase === "live", t.signal);
  assert.deepEqual(reloaded.store.state.thread.map(item => item.kind), store.state.thread.map(item => item.kind));
  assert.equal(reloaded.store.state.cells[reloaded.store.state.cellOrder[0]!]!.output, "unseen", "la sortie d'une cellule relue n'est pas dans le journal");

  const foreign = connect("https://ailleurs.test");
  await until(() => foreign.store.connection.phase === "offline" && foreign.store.connection.attempt >= 2, t.signal);
  assert.equal(foreign.store.state.session, undefined, "aucune donnée de session ne passe depuis une origine interdite");
});

test("une réorientation reste visible jusqu'à sa lecture ou revient dans la saisie", () => {
  const state = feed(initialState(), [hello(), { type: "live", seq: 0 }, event(1, "turn_started"), event(2, "user_message", { excerpt: excerpt("Relis la MR") })]);
  queueSteer(state, "use glab");
  queueSteer(state, "et sois bref");
  assert.deepEqual(state.pendingSteers.map(item => item.text), ["use glab", "et sois bref"]);
  feed(state, [event(3, "user_message", { excerpt: excerpt("use glab") })]);
  assert.deepEqual(state.pendingSteers.map(item => item.text), ["et sois bref"], "la correction publiée quitte l'attente");
  feed(state, [{ type: "result", turnId: "s1:1", ok: true, text: "Fait." }]);
  assert.deepEqual([state.pendingSteers, state.session?.activity], [[], "idle"]);
  assert.deepEqual(takeReturnedSteers(state), ["et sois bref"]);
  assert.deepEqual(takeReturnedSteers(state), [], "une correction rendue ne revient qu'une fois");
  // Hors tour, rien n'est mis en attente : le message part comme un envoi.
  queueSteer(state, "trop tard");
  assert.deepEqual(state.pendingSteers, []);
  // Un autre client publie sa propre réorientation : la mienne reste en attente.
  feed(state, [event(4, "turn_started", {}, { turnId: "s1:2" }), event(5, "user_message", { excerpt: excerpt("Suite") }, { turnId: "s1:2" })]);
  queueSteer(state, "la mienne");
  feed(state, [event(6, "user_message", { excerpt: excerpt("celle d'un autre onglet") }, { turnId: "s1:2" })]);
  assert.deepEqual((state.pendingSteers as { text: string }[]).map(item => item.text), ["la mienne"]);
  // Coupure : la réorientation est lue pendant la coupure, sa publication relue la retire de l'attente.
  feed(state, [hello({ activity: "turn" }), event(7, "user_message", { excerpt: excerpt("la mienne") }, { turnId: "s1:2" }), { type: "live", seq: 7 }]);
  assert.deepEqual([state.pendingSteers, takeReturnedSteers(state)], [[], []]);
  // Coupure pendant laquelle le tour finit sans la lire : elle revient dès la fin de la relecture.
  queueSteer(state, "jamais lue");
  feed(state, [hello({ activity: "idle" }), { type: "live", seq: 7 }]);
  assert.deepEqual([state.pendingSteers, takeReturnedSteers(state)], [[], ["jamais lue"]]);
});

test("le dernier tour sauvegardé reste visible en cas de panne du disque", () => {
  const state = feed(initialState(), [hello(), event(1, "resume_saved", { state: "complete", turns: 2 })]);
  assert.match(state.session?.save ?? "", /complete.*2/);
  feed(state, [event(2, "resume_checkpoint", { state: "partial", turns: 3 })]);
  assert.match(state.session?.save ?? "", /partial.*3/);
  feed(state, [event(3, "resume_save_failed", { state: "failed", turns: 3 })]);
  assert.match(state.session?.save ?? "", /failed.*3/);
});

test("fermer le client ne dit pas « non envoyée » une commande déjà partie", async () => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const sent = h.client.send("lance les tests"), steer = h.client.steer("corrige");
  assert.equal(h.last().sent.length, 2);
  h.client.close();
  assert.deepEqual(await sent, { ok: false, reason: LOST, uncertain: true });
  assert.deepEqual(await steer, { ok: false, reason: LOST, uncertain: true });
  const offline = harness();
  offline.client.start();
  const queued = offline.client.send("jamais parti");
  offline.client.close();
  assert.deepEqual(await queued, { ok: false, reason: OFFLINE });
});

test("le renvoi explicite du brouillon incertain conserve son identifiant", async () => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const first = h.client.send("écriture");
  const id = h.last().sent[0]!.id;
  h.advance(10000);
  assert.equal((await first).ok, false);
  const retry = h.client.send("écriture");
  assert.equal(h.last().sent[1]!.id, id);
  h.last().frame({ type: "ack", id, ok: true });
  assert.equal((await retry).ok, true);
  void h.client.send("écriture");
  assert.notEqual(h.last().sent[2]!.id, id);
  h.client.close();
});

/** `sessionStorage` d'un onglet, commun aux clients successifs du test. */
function tabStorage(t: TestContext): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value), removeItem: (key: string) => items.delete(key),
  } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor); else Reflect.deleteProperty(globalThis, "sessionStorage"); });
}

test("un texte dont la confirmation arrive en retard repart comme une nouvelle demande", async () => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const late = h.client.send("continue");
  const id = h.last().sent[0]!.id;
  h.advance(10000);
  assert.deepEqual(await late, { ok: false, reason: UNCONFIRMED, uncertain: true });
  h.last().frame(event(1, "request_accepted", { requestId: id }));
  void h.client.send("continue");
  assert.notEqual(h.last().sent[1]!.id, id, "sous l'ancien identifiant, le moteur y verrait un doublon et ne lancerait rien");
  h.client.close();
});

test("un texte confirmé par la relecture d'une page rechargée est neuf, même après une reprise de la session", async t => {
  tabStorage(t);
  const left = harness();
  left.client.start();
  goLive(left.last());
  void left.client.send("continue");
  const id = left.last().sent[0]!.id;
  left.client.close();
  const reloaded = harness();
  reloaded.client.start();
  reloaded.last().open();
  reloaded.last().frame(hello());
  reloaded.last().frame(event(1, "request_accepted", { requestId: id }));
  reloaded.last().frame({ type: "live", seq: 1 });
  reloaded.client.close();
  // Le journal de la reprise ne répète pas la confirmation : le stockage de l'onglet doit l'avoir retenue.
  const resumed = harness();
  resumed.client.start();
  resumed.last().open();
  resumed.last().frame(hello({ sessionId: "s2" }));
  resumed.last().frame(event(1, "session_resumed", { from: "s1", lineageId: "s1" }, { sessionId: "s2" }));
  resumed.last().frame({ type: "live", seq: 1 });
  void resumed.client.send("continue");
  assert.notEqual(resumed.last().sent[0]!.id, id);
  resumed.client.close();
});

test("un renvoi en file est confirmé par la relecture sans lancer un second tour", async () => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const first = h.client.send("continue");
  const id = h.last().sent[0]!.id;
  h.advance(10000);
  assert.equal((await first).ok, false);
  h.last().close();
  const retry = h.client.send("continue");
  h.advance(500);
  h.last().open();
  h.last().frame(hello({ activity: "turn" }));
  h.last().frame(event(1, "request_accepted", { requestId: id }));
  h.last().frame({ type: "live", seq: 1 });
  assert.deepEqual(h.last().sent, [], "la demande est déjà arrivée : un nouvel identifiant la lancerait une seconde fois");
  assert.deepEqual(await retry, { ok: true });
  assert.equal(h.client.queued, false);

  // Écrit alors que le premier attend encore son issue, le même texte est une seconde demande.
  const waiting = h.client.send("encore"), known = h.last().sent[0]!.id;
  h.last().close();
  const other = h.client.send("encore");
  h.advance(500);
  h.last().open();
  h.last().frame(hello({ activity: "turn" }));
  h.last().frame(event(2, "request_accepted", { requestId: known }));
  h.last().frame({ type: "live", seq: 2 });
  assert.deepEqual(await waiting, { ok: true });
  assert.equal(h.last().sent.length, 1);
  assert.notEqual(h.last().sent[0]!.id, known);
  h.last().frame({ type: "ack", id: h.last().sent[0]!.id, ok: true });
  assert.deepEqual(await other, { ok: true });
  h.client.close();
});

test("deux reprises web et un autre envoi préservent la clé incertaine", async t => {
  tabStorage(t);
  const a = harness();
  a.client.start();
  goLive(a.last());
  const first = a.client.send("demande A");
  const id = a.last().sent[0]!.id;
  a.advance(10000);
  assert.equal((await first).ok, false);
  const other = a.client.send("demande B");
  a.last().frame({ type: "ack", id: a.last().sent[1]!.id, ok: true });
  assert.equal((await other).ok, true);
  a.client.close();
  const c = harness();
  c.client.start();
  c.last().open();
  c.last().frame(hello({ sessionId: "s3" }));
  c.last().frame(event(1, "session_resumed", { from: "s2", lineageId: "s1" }, { sessionId: "s3" }));
  c.last().frame({ type: "live", seq: 1 });
  assert.equal(c.last().sent.length, 0);
  void c.client.send("demande A");
  assert.equal(c.last().sent[0]!.id, id);
  c.client.close();
});

test("le journal distingue la fin du tour de l'échec tardif d'une cellule en arrière-plan", () => {
  const state = feed(initialState(), [hello(), event(1, "turn_started"),
    event(2, "tool_started", { toolCallId: "a", toolName: "python_repl" }),
    event(3, "cell_started", { toolCallId: "a", cellId: "cell-1" }),
    event(4, "cell_backgrounded", { toolCallId: "a", cellId: "cell-1" }),
    event(5, "tool_finished", { toolCallId: "a", isError: false }),
    event(6, "turn_settled", { reusable: true }), { type: "live", seq: 6 }]);
  const cell = state.cells[state.cellOrder[0]!]!;
  assert.equal(cell.status, "running");
  assert.equal(cell.background, true);
  feed(state, [event(7, "cell_finished", { cellId: "cell-1", status: "error" }),
    event(8, "cell_backgrounded", { cellId: "cell-1" })]);
  assert.equal(cell.status, "error");
  assert.equal(state.cellOrder.length, 1);
});

test("les pièces jointes suivent la file et distinguent les renvois sans remplir le stockage de l’onglet", timeout, async t => {
  tabStorage(t);
  const h = harness();
  h.client.start();
  const send = async (data: string) => h.client.send("lis", [await prepareAttachment("a", data)]);
  const first = send("YWJj");
  await until(() => h.client.queued, t.signal);
  goLive(h.last());
  const firstFrame = h.last().sent[0]!;
  assert.deepEqual(firstFrame.attachments, [{ name: "a", data: "YWJj" }]);
  assert.ok(!sessionStorage.getItem("octave:envois:s1")?.includes("YWJj"));
  h.advance(10000);
  assert.equal((await first).ok, false);
  const other = send("ZA==");
  await until(() => h.last().sent.length === 2, t.signal);
  const id = h.last().sent[1]!.id;
  assert.notEqual(id, firstFrame.id);
  h.last().frame({ type: "ack", id, ok: true });
  assert.ok((await other).ok);
  void send("YWJj");
  await until(() => h.last().sent.length === 3, t.signal);
  assert.equal(h.last().sent[2]!.id, firstFrame.id);
  h.client.close();
});

test("le moteur refuse une pièce jointe invalide sans accepter le message seul", () => {
  const file = { name: "note.txt", data: "YWJj" };
  for (const attachments of [[], Array(9).fill(file), [{ ...file, data: "bad!" }], [{ ...file, name: "../note" }],
    [{ ...file, name: "..\\note" }], [{ ...file, name: "a\nb" }], [file, { ...file, data: "A".repeat(16 * 1024 * 1024) }]]) {
    const response = parseCommand(JSON.stringify({ type: "send_files", id: "m", text: "lis", attachments }));
    assert.ok(response.type === "ack" && !response.ok);
  }
});

test("la relecture confirme aussi un renvoi avec pièces jointes dès le clic hors ligne", timeout, async t => {
  const h = harness();
  h.client.start();
  goLive(h.last());
  const files = [await prepareAttachment("a.txt", "YWJj")];
  const first = h.client.send("lis", files);
  await until(() => h.last().sent.length > 0, t.signal);
  const requestId = h.last().sent[0]!.id;
  h.advance(10000);
  assert.equal((await first).ok, false);
  h.last().close();
  const retry = h.client.send("lis", files);
  assert.ok(h.client.queued);
  h.advance(500);
  h.last().open();
  h.last().frame(hello());
  h.last().frame(event(1, "request_accepted", { requestId }));
  h.last().frame({ type: "live", seq: 1 });
  assert.deepEqual(await retry, { ok: true });
  assert.deepEqual(h.last().sent, []);
  h.client.close();
});
