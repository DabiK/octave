import { DEFAULT_MAX_AGENT_RETRY_DELAY_MS, appendAssistantMessageDiagnostic, createAssistantMessageEventStream, isContextOverflow,
  isRetryableAssistantError, retryAssistantCall } from "@earendil-works/pi-ai";
import type { AssistantMessage, RetryPolicy } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";

/**
 * Nouveaux essais d'un appel au modèle : les briques sont celles de Pi, avec les valeurs par défaut de `pi-coding-agent`
 * (`settings-defaults.js`, `retry`). Octave ne fait que les activer, les relier au journal et nommer l'échec final.
 */
export const DEFAULT_MODEL_RETRY: RetryPolicy = { enabled: true, maxRetries: 3, baseDelayMs: 2000, maxAgentDelayMs: DEFAULT_MAX_AGENT_RETRY_DELAY_MS };
/**
 * Essais du transport de Pi (`retryProviderRequest`), le seul niveau qui lit `retry-after`. Comme chez Pi, aucun par défaut : ils se
 * multiplieraient avec ceux de l'appel, sans rien annoncer au journal. Une attente demandée au-delà de `maxRetryDelayMs` est refusée par Pi
 * et revient à la politique ci-dessus.
 */
export const DEFAULT_PROVIDER_RETRY = { maxRetries: 0, maxRetryDelayMs: 60_000 };
export type ProviderRetry = typeof DEFAULT_PROVIDER_RETRY;

export const FAILURE_LABELS = {
  rate_limit: "limite de débit", server: "erreur du serveur", network: "réseau ou flux interrompu", timeout: "délai dépassé",
  auth: "accès refusé", quota: "quota ou abonnement épuisé", invalid_request: "requête refusée", context_overflow: "contexte trop long",
  unknown: "erreur non classée",
} as const;
export type FailureCategory = keyof typeof FAILURE_LABELS;
/** Ce qu'Octave garde d'un échec du fournisseur : jamais son message. `retries` compte les nouveaux essais déjà faits. */
export interface ProviderFailure { category: FailureCategory; status?: number; retries: number }
export interface ModelRetry { attempt: number; maxRetries: number; delayMs: number; category: FailureCategory; status?: number }

const DIAGNOSTIC = "octave_provider_failure";

/**
 * Nomme un échec sans classer à la place de Pi : le dépassement de contexte et les motifs (passager, limite d'abonnement) sont les siens,
 * le statut HTTP est celui que son transport a remis à `onResponse`.
 */
export function failureCategory(message: AssistantMessage, status?: number, contextWindow?: number): FailureCategory {
  if (isContextOverflow(message, contextWindow)) return "context_overflow";
  // Pi refuse de réessayer une limite d'abonnement même sous un 429 : avec ce statut ajouté, seul ce motif répond encore non.
  if (!isRetryableAssistantError({ ...message, errorMessage: `${message.errorMessage ?? ""} 429` })) return "quota";
  if (status === undefined) return isRetryableAssistantError(message) ? "network" : "unknown";
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  return status === 409 || status >= 500 ? "server" : "invalid_request";
}

export function failureLabel(failure: { category: FailureCategory; status?: number }): string {
  return `${FAILURE_LABELS[failure.category] ?? FAILURE_LABELS.unknown}${failure.status ? ` (${failure.status})` : ""}`;
}

export function failureMessage(failure: ProviderFailure): string {
  const tries = failure.retries === 0 ? "" : failure.retries === 1 ? " après 1 nouvel essai" : ` après ${failure.retries} nouveaux essais`;
  return `Échec du fournisseur${tries} : ${failureLabel(failure)}.${failure.category === "unknown" ? " Vérifiez la clé, l'accès au modèle et le réseau." : ""}`;
}

/** L'échec nommé par `withModelRetry` sur un message d'assistant en erreur. */
export function providerFailure(message: { stopReason?: string; diagnostics?: { type: string; details?: Record<string, unknown> }[] }): ProviderFailure | undefined {
  if (message.stopReason !== "error") return;
  const details = message.diagnostics?.findLast(item => item.type === DIAGNOSTIC)?.details;
  if (!details || typeof details.category !== "string" || !(details.category in FAILURE_LABELS)) return;
  return { category: details.category as FailureCategory, retries: typeof details.retries === "number" ? details.retries : 0,
    ...(typeof details.status === "number" ? { status: details.status } : {}) };
}

/** Réponse en erreur que `retryAssistantCall` ne doit pas voir : il ne juge que le texte du message. */
class Definitive { readonly message: AssistantMessage; constructor(message: AssistantMessage) { this.message = message; } }
/** La règle du transport de Pi (`isRetryableProviderError`, `provider-retry.js`) : un 4xx autre que 408, 409 et 429 ne se relance pas. */
const refused = (status: number | undefined) => status !== undefined && status < 500 && ![408, 409, 429].includes(status);

/**
 * Passe chaque appel par `retryAssistantCall` de Pi : une erreur passagère, avant ou pendant la réponse, relance l'appel après l'attente
 * de la politique ; l'arrêt du tour coupe cette attente et rend un message `aborted`. Une réponse en erreur n'a exécuté aucun outil,
 * et l'essai suivant remplace le message partiel au lieu d'en ouvrir un second. Le message final en erreur porte sa catégorie.
 */
export function withModelRetry(stream: StreamFn, policy: RetryPolicy, onRetry?: (retry: ModelRetry) => void): StreamFn {
  return (model, context, options) => {
    const events = createAssistantMessageEventStream();
    let started = false, status: number | undefined, retries = 0, failed: AssistantMessage | undefined;
    const category = (message: AssistantMessage) => failureCategory(message, status, model.contextWindow);
    const attempt = async (): Promise<AssistantMessage> => {
      status = undefined;
      const response = await stream(model, context, { ...options, async onResponse(received, requested) {
        status = received.status >= 400 ? received.status : undefined;
        await options?.onResponse?.(received, requested);
      } });
      for await (const event of response) {
        if (event.type === "done" || event.type === "error") continue;
        // La boucle de Pi ajoute un message à chaque `start` : un nouvel essai poursuit le même.
        if (event.type === "start") { if (started) continue; started = true; }
        events.push(event);
      }
      const message = await response.result();
      // Comme `pi-coding-agent` : le dépassement de contexte est écarté avant le test des erreurs passagères. Un statut que le transport
      // de Pi refuse de relancer l'est aussi, même si le texte de l'erreur ressemble à une panne passagère.
      if (message.stopReason === "error" && (refused(status) || isContextOverflow(message, model.contextWindow))) throw new Definitive(message);
      return failed = message;
    };
    void (async () => {
      let final: AssistantMessage;
      try {
        final = await retryAssistantCall(attempt, policy, options?.signal, { onRetryScheduled(rank, maxRetries, delayMs) {
          retries = rank;
          if (failed) onRetry?.({ attempt: rank, maxRetries, delayMs, category: category(failed), ...(status ? { status } : {}) });
        } });
      } catch (error) {
        final = error instanceof Definitive ? error.message : { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: options?.signal?.aborted ? "aborted" : "error", errorMessage: error instanceof Error ? error.message : String(error), timestamp: Date.now() };
      }
      if (final.stopReason === "error") {
        appendAssistantMessageDiagnostic(final, { type: DIAGNOSTIC, timestamp: Date.now(),
          details: { category: category(final), retries, ...(status ? { status } : {}) } });
      }
      if (final.stopReason === "error" || final.stopReason === "aborted") events.push({ type: "error", reason: final.stopReason, error: final });
      else events.push({ type: "done", reason: final.stopReason as "stop" | "length" | "toolUse", message: final });
      events.end();
    })();
    return events;
  };
}
