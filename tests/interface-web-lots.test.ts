import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ago, reminderDue } from "../gui/src/lib/format.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { Reminders } from "../src/reminders.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

const access = createModelAccess({ OPENAI_API_KEY: "test-only" });

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  send(json: string): void { this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
}

test("le moteur livre la coordination de l'équipe sans valeur d'espace", { timeout: 60000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-lots-"));
  const secret = "cle-secrete-de-test-0123456789abcdef";
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-4.1-mini", environment: {}, secrets: [secret] });
  const session = await AgentSession.start({ ...access, stream: () => { throw new Error("aucun appel modèle autorisé"); } }, "openai/gpt-4.1-mini", undefined,
    { resourceDiscovery: "none", onAgent: log.onAgent, onTrace: log.onTrace });
  t.after(async () => { try { await session.close(); log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const setup = await session.runtime.execute([
    `await shared.lots.create("jobs", {"T1": {"title": "Vérifier les index", "chemin": "donnee-de-lot-privee"}, "T2": {"title": "", "titre": "Rejouer les tests"}, "T3": {}, "T4": {"title": "x" * 115 + "${secret}"}})`,
    `async with shared.lots("jobs", "T2") as lots: lots.reserve("T2")`,
    `async with shared("infos") as s: s.infos = {"cle": "valeur-espace-privee"}`,
  ].join("\n"));
  assert.equal(setup.status, "ok", JSON.stringify(setup.error));
  // Un worker n'existe qu'avec un modèle : ses droits, son message et sa progression passent par les primitives de la session.
  const internals = session as unknown as { shared: { grant(actor: string, access: object): void }; turn: { mailbox: { handle(actor: string, peers: object[], report: boolean, data: object): unknown }; reminders: Reminders } };
  internals.shared.grant("child:1", { jobs: "write", infos: "append" });
  internals.shared.grant("child:2", {});
  const peers = [{ id: "child:1", name: "revue", status: "running", brief: "Revue" }, { id: "main", name: "main", status: "running", brief: null }];
  internals.turn.mailbox.handle("main", peers, false, { type: "team.send", to: "child:1", text: `Garder parse_sections(path). ${secret}` });
  const reminders = internals.turn.reminders;
  reminders.handle({ type: "reminder.before", cell: "cell-9", event: "finish", message: "Vérifier la compatibilité" }, "cell-9");
  assert.deepEqual(reminders.handle({ type: "reminder.list", cell: "cell-9" }, "cell-9"), reminders.overview(), "même vue que reminder.list");
  internals.turn.mailbox.handle("child:1", peers, true, { type: "team.report", text: "Index vérifiés." });

  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  const asker = new Peer(), other = new Peer();
  hub.attach(asker);
  hub.attach(other);
  const replayed = other.frames.length;
  hub.handle(asker, JSON.stringify({ type: "coordination", id: "c" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "c", ok: false, reason: "The coordination view is unavailable on this engine." });
  hub.bindCoordination(() => session.coordination());
  hub.handle(asker, JSON.stringify({ type: "coordination", id: "d" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "d", ok: true });
  const frame = asker.frames.at(-2) as Extract<EngineMessage, { type: "coordination" }>;
  assert.equal(frame.request, "d");
  const view = frame.coordination;
  assert.deepEqual(view.lots, [{ name: "jobs", lots: [
    { id: "T1", version: 1, owner: null, state: "available", title: "Vérifier les index" },
    { id: "T2", version: 2, owner: "main", state: "reserved", title: "Rejouer les tests" },
    { id: "T3", version: 1, owner: null, state: "available" },
    { id: "T4", version: 1, owner: null, state: "available", title: "x".repeat(115) + "[RED…" }] }]);
  assert.deepEqual(view.spaces, [{ name: "infos", version: 1 }]);
  assert.deepEqual(view.access, { "child:1": { jobs: "write", infos: "append" }, "child:2": {} });
  assert.deepEqual(view.messages.map(({ from, to, text }) => ({ from, to, text })), [{ from: "main", to: "child:1", text: "Garder parse_sections(path). [REDACTED]" }]);
  assert.deepEqual(view.progress, { "child:1": "Index vérifiés." });
  assert.deepEqual(view.reminders.main?.map(({ kind, message }) => ({ kind, message })), [{ kind: "finish", message: "Vérifier la compatibilité" }]);
  const wire = JSON.stringify(frame);
  assert.ok(!wire.includes("valeur-espace-privee") && !wire.includes("donnee-de-lot-privee"), "aucune valeur d'espace ni donnée de lot");
  assert.ok(!wire.includes(secret.slice(0, 12)), "le masque passe avant la coupe du titre");
  assert.equal(other.frames.length, replayed, "l'autre client ne reçoit rien");
  // La lecture ne marque aucun message comme lu.
  assert.equal((internals.turn.mailbox.handle("child:1", peers, true, { type: "team.messages", unread: true }) as unknown[]).length, 1);
  assert.ok(!readFileSync(log.path, "utf8").includes("valeur-espace-privee"));
});

test("la page range la coordination et dit les échéances des rappels", () => {
  const reminders = new Reminders(() => 3, () => 1_000);
  reminders.handle({ type: "reminder.after", cell: "cell-1", message: "Relire le contrat", minutes: 2.5 }, "cell-1");
  reminders.handle({ type: "reminder.on_change", cell: "cell-1", message: "Voir T2", space: "jobs", lot: "T2" }, "cell-1");
  const listed = reminders.overview();
  assert.deepEqual(listed.map(entry => entry.kind), ["minutes", "change"], "même vue que reminder.list");
  const state = initialState();
  const frame = parseFrame(JSON.stringify({ type: "coordination", request: "r", coordination: {
    spaces: [{ name: "infos", version: 3 }, { name: 7 }],
    lots: [{ name: "jobs", lots: [{ id: "T1", version: 1, owner: null, state: "available", title: "Index" }, { id: "T9", version: 1, owner: null, state: "fait" }] }],
    access: { "child:1": { jobs: "write", infos: "tout" } },
    messages: [{ seq: 1, from: "main", to: "child:1", text: "Bonjour", receivedAt: "2026-12-15T10:00:00Z" }, { seq: 2 }],
    progress: { "child:1": "Index vérifiés.", "child:2": 4 },
    reminders: { main: listed, "child:1": "non" },
  } }));
  assert.ok(frame);
  reduce(state, frame);
  const view = state.coordination!;
  assert.deepEqual(view.spaces, [{ name: "infos", version: 3 }]);
  assert.deepEqual(view.lots[0]!.lots.map(lot => lot.id), ["T1"], "un état inconnu est écarté");
  assert.deepEqual(view.access, { "child:1": { jobs: "write" } });
  assert.equal(view.messages.length, 1);
  assert.deepEqual(view.progress, { "child:1": "Index vérifiés." });
  assert.deepEqual(Object.keys(view.reminders), ["main"]);
  assert.deepEqual(view.reminders.main!.map(reminderDue), ["in 3 min", "when this space changes: jobs · T2"]);
  assert.equal(reminderDue({ id: "c", message: "m", kind: "change" }), "when a space changes", "rien d'inventé quand l'espace manque");
  assert.equal(reminderDue({ id: "d", message: "m", kind: "minutes", minutes: 0 }), "imminent");
  assert.equal(reminderDue({ id: "a", message: "m", kind: "calls", calls: 1 }), "in 1 call to the model");
  assert.equal(reminderDue({ id: "b", message: "m", kind: "finish" }), "before handoff");
  assert.equal(ago("2026-12-15T10:00:00Z", Date.parse("2026-12-15T10:04:30Z")), "4 min ago");
  assert.equal(parseFrame(JSON.stringify({ type: "coordination", request: "r", coordination: [] })), undefined);
});
