import assert from "node:assert/strict";
import test from "node:test";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import type { AppState, ThreadItem } from "../gui/src/store/state.ts";

const at = (seq: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
const event = (seq: number, type: string, agentId: string, data: Record<string, unknown> = {}) =>
  ({ type: "event", event: { schemaVersion: 1, sessionId: "s1", seq, at: at(seq), turnId: "s1:1", type, agentId, data } }) as unknown as Frame;
const excerpt = (text: string) => ({ text, truncated: false, redactedChars: text.length });
const hello = { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "m", activity: "turn" } as unknown as Frame;
type Block = { type: "text"; text: string } | { type: "thinking"; thinking: string; redacted?: boolean };
const live = (type: "message_start" | "message_update" | "message_end", content: Block[], agentId = "main") =>
  ({ type: "agent", agentId, event: { type, message: { role: "assistant", content } } }) as unknown as Frame;
const thinking = (text: string): Block => ({ type: "thinking", thinking: text });
const text = (value: string): Block => ({ type: "text", text: value });

function start(): AppState {
  const state = initialState();
  reduce(state, hello);
  reduce(state, { type: "live", seq: 0 } as unknown as Frame);
  reduce(state, event(1, "user_message", "main", { excerpt: excerpt("Lequel ?") }));
  return state;
}
const kinds = (items: ThreadItem[]) => items.map(item => item.kind === "thinking" ? `thinking:${item.live ? "live" : item.partial ? "partial" : "done"}` : item.kind);
const thoughts = (items: ThreadItem[]) => items.flatMap(item => item.kind === "thinking" ? [item.text] : []);

test("la réflexion en direct forme une seule section par message, avant la réponse", () => {
  const state = start();
  reduce(state, live("message_start", []));
  assert.deepEqual(kinds(state.thread), ["user"], "un message sans réflexion n'ouvre pas de section");
  reduce(state, live("message_update", [thinking("Je compare")]));
  reduce(state, live("message_update", [thinking("Je compare les deux parseurs."), thinking("Le second lit moins.")]));
  assert.deepEqual(kinds(state.thread), ["user", "thinking:live"]);
  assert.deepEqual(thoughts(state.thread), ["Je compare les deux parseurs.\n\nLe second lit moins."]);
  // Le journal publie la réponse avant que le direct ne clôt le message.
  reduce(state, event(2, "assistant_message", "main", { excerpt: excerpt("Le second.") }));
  reduce(state, live("message_end", [thinking("Je compare les deux parseurs."), thinking("Le second lit moins."), text("Le second.")]));
  assert.deepEqual(kinds(state.thread), ["user", "thinking:done", "assistant"]);
  // L'appel suivant, annoncé par le journal, ouvre sa propre section.
  reduce(state, event(3, "model_started", "main", { callId: "c2", purpose: "agent" }));
  reduce(state, live("message_start", []));
  reduce(state, live("message_update", [thinking("Je vérifie.")]));
  assert.deepEqual(kinds(state.thread), ["user", "thinking:done", "assistant", "thinking:live"]);
});

test("une réflexion connue seulement à la fin du message reste avant sa réponse", () => {
  const state = start();
  reduce(state, live("message_start", []));
  reduce(state, live("message_update", [thinking("")]));
  reduce(state, event(2, "assistant_message", "main", { excerpt: excerpt("Le second.") }));
  reduce(state, live("message_end", [thinking("Tout est arrivé d'un coup."), text("Le second.")]));
  assert.deepEqual(kinds(state.thread), ["user", "thinking:done", "assistant"]);
  assert.deepEqual(thoughts(state.thread), ["Tout est arrivé d'un coup."]);
  // Un échec publié pendant le message garde son index : la section s'insère avant lui et sa raison complète le retrouve.
  reduce(state, live("message_start", []));
  reduce(state, event(3, "turn_failed", "main", { reason: excerpt("Refus") }));
  reduce(state, live("message_end", [thinking("Dernière idée.")]));
  reduce(state, { type: "result", turnId: "s1:1", ok: false, reason: "Refus complet du fournisseur." } as unknown as Frame);
  assert.deepEqual(kinds(state.thread), ["user", "thinking:done", "assistant", "thinking:done", "failure"]);
  const failure = state.thread.at(-1);
  assert.equal(failure?.kind === "failure" && failure.reason, "Refus complet du fournisseur.");
});

test("ni bloc masqué ni réflexion vide n'ouvrent de section, et celle d'un sous-agent reste dans sa conversation", () => {
  const state = start();
  reduce(state, live("message_start", []));
  reduce(state, live("message_end", [{ type: "thinking", thinking: "chiffré", redacted: true }, thinking("  "), text("Fini.")]));
  assert.deepEqual(kinds(state.thread), ["user"]);
  reduce(state, live("message_start", [], "child:1"));
  reduce(state, live("message_update", [thinking("Je lis src/.")], "child:1"));
  assert.deepEqual(kinds(state.thread), ["user"]);
  assert.deepEqual(kinds(state.conversations["child:1"] ?? []), ["thinking:live"]);
  reduce(state, event(2, "agent_settled", "child:1", { status: "done" }));
  assert.deepEqual(kinds(state.conversations["child:1"] ?? []), ["thinking:done"], "la fin du sous-agent clôt sa section");
  assert.deepEqual(kinds(state.thread), ["user", "handoff"]);
});

test("une coupure fige la section, et la reprise du même message la poursuit sans la dupliquer", () => {
  const state = start();
  reduce(state, live("message_start", []));
  reduce(state, live("message_update", [thinking("Avant la coupure")]));
  reduce(state, hello);
  assert.deepEqual(kinds(state.thread), ["user", "thinking:partial"]);
  reduce(state, { type: "live", seq: 1 } as unknown as Frame);
  reduce(state, live("message_update", [thinking("Avant la coupure, puis après")]));
  assert.deepEqual(kinds(state.thread), ["user", "thinking:live"]);
  assert.deepEqual(thoughts(state.thread), ["Avant la coupure, puis après"]);
  reduce(state, { type: "result", turnId: "s1:1", ok: true, text: "Fini." } as unknown as Frame);
  assert.deepEqual(kinds(state.thread), ["user", "thinking:done", "assistant"]);
});

test("une coupure pendant laquelle le message se termine clôt sa section, et l'appel suivant en ouvre une autre après la cellule", () => {
  const state = start();
  reduce(state, event(2, "model_started", "main", { callId: "c1", purpose: "agent" }));
  reduce(state, live("message_start", []));
  reduce(state, live("message_update", [thinking("Pensée du message 1")]));
  reduce(state, hello);
  // Relu dans le journal : la fin du message 1, sa cellule, puis le début de l'appel suivant.
  reduce(state, event(3, "assistant_message", "main", { excerpt: excerpt("") }));
  reduce(state, event(4, "tool_started", "main", { toolName: "python_repl", toolCallId: "t1", code: excerpt("print(1)") }));
  reduce(state, event(5, "model_started", "main", { callId: "c2", purpose: "agent" }));
  reduce(state, { type: "live", seq: 5 } as unknown as Frame);
  reduce(state, live("message_update", [thinking("Pensée du message 2")]));
  assert.deepEqual(kinds(state.thread), ["user", "thinking:partial", "cell", "thinking:live"]);
  assert.deepEqual(thoughts(state.thread), ["Pensée du message 1", "Pensée du message 2"]);
});

test("une longue réponse donnée en cours de tour s'affiche en entier dès la fin du message", () => {
  const state = start(), long = "a".repeat(5000);
  const answers = (agentId?: string) => (agentId ? state.conversations[agentId] ?? [] : state.thread).flatMap(item => item.kind === "assistant" ? [[item.text.length, item.truncated]] : []);
  // Le journal ne garde qu'un extrait, et le résultat du tour ne vient compléter que la dernière réponse.
  const cut = { text: long.slice(0, 4096), truncated: true, redactedChars: long.length };
  reduce(state, event(2, "assistant_message", "main", { excerpt: cut, stopReason: "stop" }));
  assert.deepEqual(answers(), [[4096, true]]);
  reduce(state, live("message_end", [text(long)]));
  assert.deepEqual(answers(), [[5000, false]]);
  reduce(state, event(3, "assistant_message", "child:1", { excerpt: cut, stopReason: "stop" }));
  reduce(state, live("message_end", [text("un autre message")], "child:1"));
  assert.deepEqual(answers("child:1"), [[4096, true]], "un autre texte ne remplace pas l'extrait");
});
