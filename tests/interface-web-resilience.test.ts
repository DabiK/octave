import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { FAILURE_LABELS as PAGE_LABELS, retryNotice } from "../gui/src/lib/format.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { FAILURE_LABELS, failureMessage } from "../src/model-retry.ts";
import { SessionLog } from "../src/session-log.ts";

/** Un vrai journal : la page lit les événements tels que le moteur les écrit. */
function journal(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-page-resilience-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-4.1-mini", environment: {} });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const state = initialState();
  log.subscribe(event => reduce(state, { type: "event", event } as unknown as Frame));
  return { log, state };
}

test("la page montre le nouvel essai en attente puis le retire", t => {
  const { log, state } = journal(t);
  log.onTrace({ type: "model_input", agentId: "main", callId: "c1", purpose: "agent" });
  log.onTrace({ type: "model_retry", agentId: "main", callId: "c1", purpose: "agent", attempt: 2, maxRetries: 3, delayMs: 4000, category: "rate_limit", status: 429 });
  const retry = state.agents.main?.retry;
  assert.deepEqual(retry, { attempt: 2, maxRetries: 3, delayMs: 4000, category: "rate_limit", status: 429 });
  assert.equal(retryNotice(retry!), "Nouvel essai 2/3 dans 4 s · limite de débit (429)");
  assert.equal(retryNotice({ attempt: 1, maxRetries: 3, delayMs: 2000, category: "network" }), "Nouvel essai 1/3 dans 2 s · réseau ou flux interrompu");
  reduce(state, { type: "event", event: { seq: state.lastSeq + 1, at: "", turnId: null, type: "assistant_message", agentId: "main", data: { stopReason: "stop" } } } as unknown as Frame);
  assert.equal(state.agents.main?.retry, undefined);
  // Une catégorie inconnue d'une version plus récente ou un événement mal formé ne cassent pas la page.
  reduce(state, { type: "event", event: { seq: state.lastSeq + 1, at: "", turnId: null, type: "model_retry", agentId: "main", data: { attempt: "2" } } } as unknown as Frame);
  assert.equal(state.agents.main?.retry, undefined);
  assert.equal(retryNotice({ attempt: 1, maxRetries: 1, delayMs: 500, category: "nouvelle" }), "Nouvel essai 1/1 dans 0,5 s · erreur non classée");
  assert.deepEqual(PAGE_LABELS, FAILURE_LABELS);
});

test("la page affiche la catégorie de l'échec d'un worker", t => {
  const { log, state } = journal(t);
  const failure = { category: "rate_limit", status: 429, retries: 3 } as const;
  const error = `${failureMessage(failure)} Python du worker fermé : seule une nouvelle délégation peut reprendre.`;
  log.onTrace({ type: "child_admitted", agentId: "child:1", parentAgentId: "main", depth: 1, name: "ouvrier", kind: "spawn", model: "openai/gpt-4.1-mini", objective: "mission" });
  log.onTrace({ type: "model_retry", agentId: "child:1", callId: "c1", purpose: "agent", attempt: 3, maxRetries: 3, delayMs: 8000, category: "rate_limit", status: 429 });
  assert.equal(state.agents["child:1"]?.retry?.attempt, 3);
  log.onTrace({ type: "agent_settled", agentId: "child:1", durationMs: 12, status: "error", resultStatus: null, error, failure });
  const worker = state.agents["child:1"]!;
  assert.deepEqual([worker.status, worker.retry, worker.error],
    ["error", undefined, "Échec du fournisseur après 3 nouveaux essais : limite de débit (429). Python du worker fermé : seule une nouvelle délégation peut reprendre."]);
  reduce(state, { type: "event", event: { seq: state.lastSeq + 1, at: "", turnId: "s:1", type: "turn_failed", agentId: "main",
    data: { reason: { text: failureMessage({ category: "auth", status: 401, retries: 0 }), truncated: false } } } } as unknown as Frame);
  const failed = state.thread.findLast(item => item.kind === "failure");
  assert.equal(failed?.kind === "failure" && failed.reason, "Échec du fournisseur : accès refusé (401).");
});
