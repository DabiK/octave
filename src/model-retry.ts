import { DEFAULT_MAX_AGENT_RETRY_DELAY_MS, appendAssistantMessageDiagnostic, createAssistantMessageEventStream, isContextOverflow,
  isRetryableAssistantError } from "@earendil-works/pi-ai";
import type { AssistantMessage, RetryPolicy } from "@earendil-works/pi-ai";
import { setTimeout as sleep } from "node:timers/promises";
import type { StreamFn } from "@earendil-works/pi-agent-core";

/** Budget par appel, partagé par les essais simultanés du même fournisseur dans une session. Un succès le rend. */
export interface ModelRetryPolicy extends RetryPolicy { timeoutMs?: number; idleMs?: number }
export const DEFAULT_MODEL_RETRY: RetryPolicy = { enabled: true, maxRetries: 3, baseDelayMs: 2000, maxAgentDelayMs: DEFAULT_MAX_AGENT_RETRY_DELAY_MS };
/** Uniquement pour les appels directs au transport, hors boucle agent. */
export const DEFAULT_PROVIDER_RETRY = { maxRetries: 0, maxRetryDelayMs: 60_000 };
export type ProviderRetry = typeof DEFAULT_PROVIDER_RETRY;

export const FAILURE_LABELS = {
  rate_limit: "rate limit", server: "server error", network: "network or stream interrupted", timeout: "timeout",
  auth: "access denied", quota: "quota or subscription exhausted", invalid_request: "request rejected", context_overflow: "context too long",
  unknown: "unclassified error",
} as const;
export type FailureCategory = keyof typeof FAILURE_LABELS;
/** Ce qu'Octave garde d'un échec du fournisseur : jamais son message. `retries` compte les nouveaux essais déjà faits. */
export interface ProviderFailure { category: FailureCategory; status?: number; retries: number; retryAt?: number }
export interface ModelRetry { attempt: number; maxRetries: number; delayMs: number; category: FailureCategory; status?: number }

const DIAGNOSTIC = "octave_provider_failure";

/**
 * Nomme un échec sans classer à la place de Pi : le dépassement de contexte et les motifs (passager, limite d'abonnement) sont les siens,
 * le statut HTTP est celui que son transport a remis à `onResponse`.
 */
export function failureCategory(message: AssistantMessage, status?: number, contextWindow?: number): FailureCategory {
  if (status === 401 || status === 403) return "auth";
  if (status === 402 || /\b(insufficient_quota|billing_hard_limit_reached|quota_exceeded)\b/i.test(message.errorMessage ?? "")) return "quota";
  if (isContextOverflow(message, contextWindow)) return "context_overflow";
  // Pi refuse de réessayer une limite d'abonnement même sous un 429 : avec ce statut ajouté, seul ce motif répond encore non.
  if (!isRetryableAssistantError({ ...message, errorMessage: `${message.errorMessage ?? ""} 429` })) return "quota";
  if (status === undefined) return isRetryableAssistantError(message) ? "network" : "unknown";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  return status === 409 || status >= 500 ? "server" : "invalid_request";
}

export function failureLabel(failure: { category: FailureCategory; status?: number }): string {
  return `${FAILURE_LABELS[failure.category] ?? FAILURE_LABELS.unknown}${failure.status ? ` (${failure.status})` : ""}`;
}

export function failureMessage(failure: ProviderFailure): string {
  const tries = failure.retries === 0 ? "" : failure.retries === 1 ? " after 1 retry" : ` after ${failure.retries} retries`;
  const later = failure.retryAt ? " Next retry available at " + new Date(failure.retryAt).toISOString() + "." : "";
  return `Provider error${tries}: ${failureLabel(failure)}.${failure.category === "unknown" ? " Check your key, model access and network connection." : ""}${later}`;
}

/** L'échec nommé par `withModelRetry` sur un message d'assistant en erreur. */
export function providerFailure(message: { stopReason?: string; diagnostics?: { type: string; details?: Record<string, unknown> }[] }): ProviderFailure | undefined {
  if (message.stopReason !== "error") return;
  const details = message.diagnostics?.findLast(item => item.type === DIAGNOSTIC)?.details;
  if (!details || typeof details.category !== "string" || !(details.category in FAILURE_LABELS)) return;
  return { category: details.category as FailureCategory, retries: typeof details.retries === "number" ? details.retries : 0,
    ...(typeof details.retryAt === "number" ? { retryAt: details.retryAt } : {}),
    ...(typeof details.status === "number" ? { status: details.status } : {}) };
}

interface Window {
  version?: string; active: number; remaining: number; until: number;
  /** Panne constatée. `probe` se résout au verdict de l'appel qui vérifie le retour du service, ou à son abandon. */
  recovery?: { at: number; category: FailureCategory; probe?: Promise<void> };
}
export class RetryCoordinator {
  private windows = new Map<string, Window>();
  private readonly version?: (provider: string) => string | undefined;
  /** `version` : celle de la connexion au fournisseur, relue à chaque appel. */
  constructor(version?: (provider: string) => string | undefined) { this.version = version; }

  enter(provider: string, budget: number): Window {
    const version = this.version?.(provider);
    let current = this.windows.get(provider);
    // Un autre compte n'hérite pas de la suspension du précédent, et les appels encore en cours de celui-ci n'y touchent plus.
    if (!current || current.version !== version) this.windows.set(provider, current = { version, active: 0, remaining: budget, until: 0 });
    if (!current.active) current.remaining = budget;
    current.active++;
    return current;
  }
}

function retryAfter(headers: Record<string, string>) {
  const values = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value.trim()]));
  const raw = values.get("retry-after"), ms = values.get("retry-after-ms");
  const now = Date.now();
  const date = raw && !Number.isFinite(Number(raw)) ? Date.parse(raw) : now + Number(raw ?? 0) * 1000;
  const valid = (at: number) => Number.isFinite(at) && at > now ? Math.min(Math.ceil(at), 8.64e15) : 0;
  return Math.max(valid(date), valid(now + Number(ms ?? 0)));
}

function settled(probe: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void probe.then(() => { signal.removeEventListener("abort", abort); resolve(); });
  });
}

/** Le transport reçoit zéro essai interne. Une seule horloge couvre les requêtes et les attentes.
 * Même si le flux ignore le signal, le consommateur est libéré et les événements tardifs sont écartés. */
export function withModelRetry(stream: StreamFn, policy: ModelRetryPolicy, onRetry?: (retry: ModelRetry) => void,
  coordinator = new RetryCoordinator(), onAttempt?: (rank: number) => void,
  recoverOverflow?: () => Promise<Awaited<ReturnType<StreamFn>> | undefined>): StreamFn {
  return (model, context, options) => {
    const events = createAssistantMessageEventStream();
    const max = policy.enabled ? policy.maxRetries : 0;
    const window = coordinator.enter(model.provider, max);
    const cap = policy.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS;
    const total = policy.timeoutMs ?? 1_800_000;
    const deadline = Date.now() + total;
    const lifetime = new AbortController();
    const timer = setTimeout(() => lifetime.abort(), total);
    const signal = options?.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal;
    let started = false, streamed = false, retries = 0, status: number | undefined, hint = 0;
    let category: FailureCategory = "unknown";
    let attempted = false;
    /** Pendant les essais, la panne dont cet appel vérifie la fin ; il est alors le seul à envoyer une requête. */
    let recovery: Window["recovery"], verdict = () => {};
    /** Le service répond : cet appel redevient ordinaire et les autres partent sans attendre la fin de sa génération. */
    const recovered = () => {
      if (!recovery) return;
      window.recovery = recovery = undefined;
      window.remaining = max;
      verdict();
    };
    const failure = (text: string, aborted = false): AssistantMessage => ({
      role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: aborted ? "aborted" : "error", errorMessage: text,
    });

    async function attempt() {
      const idle = new AbortController(), request = AbortSignal.any([signal, idle.signal]);
      let watchdog: ReturnType<typeof setTimeout>;
      const reset = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => idle.abort(), policy.idleMs ?? 900_000);
      };
      reset();
      const read = async () => {
        request.throwIfAborted();
        attempted = true;
        onAttempt?.(retries + 1);
        const response = await stream(model, context, { ...options, signal: request, maxRetries: 0, async onResponse(received, requested) {
          if (request.aborted) return;
          reset();
          status = received.status >= 400 ? received.status : undefined;
          if (status && ([408, 409, 429].includes(status) || status >= 500)) {
            hint = Math.max(hint, retryAfter(received.headers));
            window.until = Math.max(window.until, hint);
          }
          await options?.onResponse?.(received, requested);
        } });
        for await (const event of response) {
          request.throwIfAborted();
          reset();
          if (event.type === "done" || event.type === "error") continue;
          if (event.type === "start") { if (started) continue; started = true; }
          else { streamed = true; recovered(); }
          events.push(event);
        }
        return await response.result();
      };
      const cancelled = new Promise<never>((_, reject) => {
        request.addEventListener("abort", () => reject(request.reason), { once: true });
      });
      try { return await Promise.race([read(), cancelled]); }
      catch (error) {
        if (request.aborted) {
          status = undefined;
          return failure("timeout", !!options?.signal?.aborted);
        }
        const detail = error as { status?: number; code?: string; error?: { code?: string; type?: string }; headers?: Record<string, string> };
        if (typeof detail?.status === "number") status = detail.status;
        if (detail?.headers) hint = Math.max(hint, retryAfter(detail.headers instanceof Headers ? Object.fromEntries(detail.headers.entries()) : detail.headers));
        return failure([detail?.code, detail?.error?.code, detail?.error?.type, error instanceof Error ? error.message : String(error)].join(" "));
      } finally { clearTimeout(watchdog!); idle.abort(); }
    }

    async function run(): Promise<AssistantMessage> {
      for (let awaited: Window["recovery"]; (recovery = window.recovery); awaited = recovery) {
        signal.throwIfAborted();
        const wait = Math.max(0, recovery.at - Date.now());
        // Une autre panne que celle dont on attendait la fin : le contrôle a échoué.
        if (awaited && awaited !== recovery || wait > cap || recovery.at >= deadline) {
          category = recovery.category;
          return failure("Provider temporarily suspended.");
        }
        if (!recovery.probe) {
          // Aucune suspension entre ce test et la prise du contrôle : si le précédent est abandonné, un seul appel le reprend.
          const checked = recovery;
          checked.probe = new Promise(resolve => { verdict = () => { checked.probe = undefined; resolve(); }; });
          if (wait) await sleep(wait, undefined, { signal });
          break;
        }
        await settled(recovery.probe, signal);
      }
      for (;;) {
        signal.throwIfAborted();
        while (window.until > Date.now()) {
          const wait = window.until - Date.now();
          if (wait > cap || window.until >= deadline) {
            category = "rate_limit";
            return failure("rate limit");
          }
          await sleep(wait, undefined, { signal });
        }
        status = undefined;
        hint = 0;
        const message = await attempt();
        if (message.stopReason !== "error") return message;
        category = failureCategory(message, status, model.contextWindow);
        if (!status && /timed? out|timeout|ETIMEDOUT/i.test(message.errorMessage ?? "") && category === "network") category = "timeout";
        if (!["network", "timeout", "server", "rate_limit"].includes(category)) return message;
        if (hint) window.until = Math.max(window.until, hint);
        if (recovery || retries >= max || window.remaining <= 0 || signal.aborted) return message;
        const base = Math.min(cap, policy.baseDelayMs * 2 ** retries);
        const delayMs = Math.max(Math.ceil(base * (0.8 + Math.random() * 0.2)), window.until - Date.now());
        if (delayMs > cap || Date.now() + delayMs >= deadline) return message;
        window.remaining--;
        onRetry?.({ attempt: retries + 1, maxRetries: max, delayMs, category, ...(status ? { status } : {}) });
        await sleep(delayMs, undefined, { signal });
        retries++;
      }
    }

    void run().catch(() => {
      category = lifetime.signal.aborted ? "timeout" : "unknown";
      return failure("Call interrupted.", !!options?.signal?.aborted);
    }).then(async final => {
      clearTimeout(timer);
      window.active--;
      // Sans cela, des agents qui se relaient sans répit épuiseraient en quelques heures un budget prévu pour une panne.
      if (final.stopReason !== "error" && final.stopReason !== "aborted") window.remaining = max;
      if (attempted && final.stopReason !== "aborted") {
        if (final.stopReason !== "error" || !["network", "timeout", "server", "rate_limit"].includes(category)) recovered();
        // Une panne déjà constatée garde son contrôle en cours : seul celui-ci peut la prolonger.
        else if (recovery || retries >= 2 && !window.recovery) {
          const at = Date.now() + Math.min(cap, policy.baseDelayMs * 4);
          window.recovery = { at: Math.max(at, window.until), category };
        }
      }
      verdict();
      if (final.stopReason === "error") {
        const retryAt = Math.max(window.until, attempted ? 0 : recovery?.at ?? 0);
        appendAssistantMessageDiagnostic(final, { type: DIAGNOSTIC, timestamp: Date.now(),
          details: { category, retries, ...(status ? { status } : {}), ...(retryAt > Date.now() ? { retryAt } : {}) } });
      }
      // Un refus avant le premier fragment peut être récupéré en changeant la
      // projection. La requête reconstruite a son propre budget, sans récursion.
      if (recoverOverflow && !streamed && !final.content.length && !signal.aborted &&
        final.stopReason === "error" && category === "context_overflow") {
        try {
          const replacement = await recoverOverflow();
          if (replacement) {
            for await (const event of replacement) {
              if (started && event.type === "start") continue;
              events.push(event);
            }
            events.end();
            return;
          }
        } catch { /* En cas de refus, rendre l'erreur initiale sans exposer de détail. */ }
        if (signal.aborted) final = failure("Call interrupted.", true);
      }
      if (final.stopReason === "error" || final.stopReason === "aborted") events.push({ type: "error", reason: final.stopReason, error: final });
      else events.push({ type: "done", reason: final.stopReason as "stop" | "length" | "toolUse", message: final });
      events.end();
    });
    return events;
  };
}
