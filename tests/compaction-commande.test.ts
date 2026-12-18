import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { interactiveCompaction } from "../src/cli-options.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";

// Aucun réseau : la vérification d'accès et le modèle sont remplacés.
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

function respond(model: Parameters<StreamFn>[0], text: string, tokens: number) {
  const part = Math.floor(tokens / 4);
  const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
    usage: { input: part, cacheRead: part, cacheWrite: part, output: tokens - 3 * part, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  events.push({ type: "done", message, reason: "stop" });
  events.end();
  return events;
}

test("la commande compact du moteur se lit avec une consigne facultative", () => {
  assert.deepEqual(parseCommand(JSON.stringify({ type: "compact", id: "a" })), { type: "compact", id: "a" });
  assert.deepEqual(parseCommand(JSON.stringify({ type: "compact", id: "b", instructions: "garde les chemins" })),
    { type: "compact", id: "b", instructions: "garde les chemins" });
  assert.deepEqual(parseCommand(JSON.stringify({ type: "compact", id: "c", instructions: 42 })),
    { type: "ack", id: "c", ok: false, reason: "Commande inconnue ou invalide." });
});

test("une compaction demandée par la page se fait au prochain appel du principal", timeout, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-compact-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const sessions: AgentSession[] = [];
  t.after(async () => {
    try { for (const session of sessions) await session.close(); log.finish("finished"); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  const events = (): SessionEvent[] => readFileSync(log.path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const access = (stream: StreamFn) => ({ ...catalog, stream, resolve: (name: string) => ({ ...catalog.resolve(name), contextWindow: 400_000 }) });
  const summaries: string[] = [];
  const stream: StreamFn = (model, context, options) => {
    if (options?.sessionId?.endsWith(":compaction")) {
      summaries.push(JSON.stringify(context.messages));
      return respond(model, "Passation demandée par la personne.", 100);
    }
    return respond(model, "Tour terminé " + "x".repeat(40_000), 20_000);
  };
  const session = await AgentSession.start(access(stream), selector, undefined, { resourceDiscovery: "none",
    compaction: interactiveCompaction(true, log.directory, "on", {})!, onAgent: log.onAgent, onTrace: log.onTrace });
  sessions.push(session);
  const hub = new EngineHub(session, log);
  const peer = new Peer();
  hub.attach(peer);

  await session.runTurn("Premier tour.");
  await session.runTurn("Deuxième tour.");
  assert.equal(summaries.length, 0, "40 000 jetons restent loin du filet de 400 000");

  const secret = "consigne-privée-de-la-personne";
  hub.handle(peer, JSON.stringify({ type: "compact", id: "a", instructions: `garde ${secret}` }));
  await until(() => peer.ack("a") !== undefined);
  assert.deepEqual(peer.ack("a"), { type: "ack", id: "a", ok: true });
  assert.equal(session.compaction!.status().status, "pending", "au repos, la demande attend le prochain appel");
  assert.equal(summaries.length, 0, "aucun appel modèle tant que personne n'écrit");

  await session.runTurn("Troisième tour.");
  assert.equal(summaries.length, 1);
  assert.ok(summaries[0]!.includes(secret), "le résumeur reçoit la consigne");
  const finished = events().find(event => event.type === "compaction_finished");
  assert.deepEqual([finished?.data.trigger, finished?.data.instructions], ["user", true]);
  assert.ok(!readFileSync(log.path, "utf8").includes(secret), "le journal ne garde pas la consigne");
  assert.ok(!JSON.stringify(peer.frames).includes(secret), "aucune trame ne renvoie la consigne");

  const long = "x".repeat(2001);
  hub.handle(peer, JSON.stringify({ type: "compact", id: "long", instructions: long }));
  await until(() => peer.ack("long") !== undefined);
  assert.deepEqual(peer.ack("long"), { type: "ack", id: "long", ok: false, reason: "La consigne de compaction doit être un texte de 2 000 caractères au plus." });

  // Sans compaction, la session le dit au lieu d'accepter une demande sans effet.
  const off = await AgentSession.start(access(stream), selector, undefined, { resourceDiscovery: "none" });
  sessions.push(off);
  hub.bindSession(off);
  hub.handle(peer, JSON.stringify({ type: "compact", id: "off" }));
  await until(() => peer.ack("off") !== undefined);
  assert.deepEqual(peer.ack("off"), { type: "ack", id: "off", ok: false, reason: "Compaction désactivée pour cette session." });
});

test("le moteur accepte une demande de compaction pendant un tour", timeout, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-compact-tour-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  let release = () => {};
  const asked: (string | undefined)[] = [];
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fini"); }),
    compact(instructions?: string) { asked.push(instructions); } }, log);
  const peer = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  await tick();
  hub.handle(peer, JSON.stringify({ type: "compact", id: "a" }));
  hub.handle(peer, JSON.stringify({ type: "compact", id: "b", instructions: "garde le plan" }));
  await until(() => peer.ack("b") !== undefined);
  assert.deepEqual([peer.ack("a")?.ok, peer.ack("b")?.ok, asked], [true, true, [undefined, "garde le plan"]]);
  release();
  await hub.waitForTurn();

  // Une session fermée refuse, sans transmettre la demande.
  const closed = new EngineHub({ closed: true, interrupt() {}, runTurn: async () => "fini", compact(instructions?: string) { asked.push(instructions); } }, log);
  closed.attach(peer);
  closed.handle(peer, JSON.stringify({ type: "compact", id: "fermée" }));
  await until(() => peer.ack("fermée") !== undefined);
  assert.deepEqual([peer.ack("fermée"), asked.length], [{ type: "ack", id: "fermée", ok: false, reason: "Session fermée." }, 2]);

  // Un moteur dont la session n'offre pas la compaction le dit.
  const bare = new EngineHub({ closed: false, interrupt() {}, runTurn: async () => "fini" }, log);
  bare.attach(peer);
  bare.handle(peer, JSON.stringify({ type: "compact", id: "nu" }));
  await until(() => peer.ack("nu") !== undefined);
  assert.deepEqual(peer.ack("nu"), { type: "ack", id: "nu", ok: false, reason: "Compaction indisponible sur ce moteur." });
});
