// Événements des workers et des appels au modèle, tels que la session réelle les trace : admission, remise, fin,
// nouvel essai du fournisseur. Ils passent par le vrai journal du faux moteur, que la page relit.
import type { ProviderFailure } from "../../../src/model-retry.ts";
import type { FakeEngine } from "./fake-engine.ts";

export interface WorkerSpec {
  id: string;
  name: string;
  model?: string;
  parent?: string;
  depth?: number;
  kind?: "spawn" | "fork";
  objective?: string;
}

/** Délégation admise : un worker (ou une branche) naît sous son parent. */
export function admitWorker(engine: FakeEngine, spec: WorkerSpec): void {
  engine.trace({ type: "child_admitted", agentId: spec.id, parentAgentId: spec.parent ?? "main", depth: spec.depth ?? 1, name: spec.name,
    kind: spec.kind ?? "spawn", model: spec.model ?? "openai/gpt-essai", objective: spec.objective ?? "" } as never);
}

/** Remise structurée du worker (`task_finished`). */
export function handIn(engine: FakeEngine, agentId: string, result: { status: string; artifact?: unknown; checks?: string[]; remaining?: string[] }): void {
  engine.trace({ type: "task_finished", agentId, result } as never);
}

/** Fin du worker, avec son état, sa durée et, en cas d'échec, l'erreur et la catégorie de l'échec du fournisseur. */
export function settleWorker(engine: FakeEngine, agentId: string, outcome: { status: "done" | "error" | "cancelled"; durationMs?: number;
  resultStatus?: string | null; error?: string; failure?: ProviderFailure }): void {
  engine.trace({ type: "agent_settled", agentId, durationMs: outcome.durationMs ?? 0, status: outcome.status, resultStatus: outcome.resultStatus ?? null,
    ...(outcome.error ? { error: outcome.error } : {}), ...(outcome.failure ? { failure: outcome.failure } : {}) } as never);
}

export interface RetrySpec { attempt: number; maxRetries: number; delayMs: number; category: ProviderFailure["category"]; status?: number }

/** Appel au modèle d'un agent, en attente de son nouvel essai. */
export function retryModelCall(engine: FakeEngine, agentId: string, callId: string, retry: RetrySpec): void {
  engine.trace({ type: "model_input", agentId, callId, purpose: "agent" } as never);
  engine.trace({ type: "model_retry", agentId, callId, purpose: "agent", ...retry } as never);
}
