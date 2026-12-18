import assert from "node:assert/strict";
import test from "node:test";
import { compactionNote } from "../gui/src/lib/context.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";

const hello = { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "openai/gpt-essai", activity: "idle" } as Frame;
const event = (seq: number, type: string, data: Record<string, unknown>, agentId = "main") =>
  ({ type: "event", event: { seq, at: "", turnId: "s1:1", type, agentId, data } }) as Frame;
const gauge = (tokens: number) => ({ tokens, window: 400_000, percent: Math.round(tokens / 4000), source: "estimate" });

test("le fil dit qui a voulu chaque compaction et ce qu'elle a donné", () => {
  const state = initialState();
  reduce(state, hello);
  reduce(state, event(1, "compaction_finished", { trigger: "user", before: gauge(117_900), after: gauge(21_400), instructions: true }));
  reduce(state, event(2, "compaction_finished", { trigger: "net", before: gauge(340_000), after: gauge(30_000) }));
  reduce(state, event(3, "compaction_finished", { trigger: "agent", before: gauge(30_000), after: gauge(30_000), instructions: true }));
  reduce(state, event(4, "compaction_finished", { trigger: "overflow", after: gauge(12_000) }));
  reduce(state, event(5, "compaction_refused", { trigger: "user", reason: { text: "no_compactable_groups", truncated: false } }));
  reduce(state, event(6, "compaction_refused", { trigger: "user", reason: { text: "summary_timeout", truncated: false } }));
  reduce(state, event(7, "compaction_refused", { trigger: "user", reason: { text: "archive_failed", truncated: false } }));
  // Masqués : les refus que la personne n'a pas demandés, une demande remplacée par une plus récente, un worker.
  reduce(state, event(8, "compaction_refused", { trigger: "net", reason: { text: "no_compactable_groups", truncated: false } }));
  reduce(state, event(9, "compaction_refused", { trigger: "agent", reason: { text: "summary_timeout", truncated: false } }));
  reduce(state, event(10, "compaction_refused", { trigger: "user", reason: { text: "superseded", truncated: false } }));
  reduce(state, event(11, "compaction_finished", { trigger: "user", before: gauge(9_000), after: gauge(2_000) }, "child:1"));
  // Journaux du 11 au 12 décembre : l'événement suivait chaque appel de synthèse, sans déclencheur ni jauges.
  reduce(state, event(12, "compaction_finished", { durationMs: 900, requestedOutputTokens: 4000 }));
  const notes = state.thread.flatMap(item => item.kind === "compaction" ? [compactionNote(item)] : []);
  assert.deepEqual(notes, [
    "Contexte compacté à ta demande, avec ta consigne · 117,9 k → 21,4 k jetons",
    "Contexte compacté automatiquement · 340 k → 30 k jetons",
    "Contexte compacté par l’agent, avec une consigne · 30 k jetons",
    "Contexte compacté après un dépassement de la fenêtre · 12 k jetons",
    "Compaction refusée : historique trop court.",
    "Compaction refusée : délai de synthèse dépassé.",
    "Compaction refusée : synthèse non publiée.",
  ]);
  assert.equal(state.session?.gauge?.tokens, 12_000, "la jauge suit la dernière compaction du principal");
  assert.equal(compactionNote({ trigger: "constructor" }), "Contexte compacté", "un déclencheur inconnu reste muet");
});
