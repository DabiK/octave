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
export interface ProviderFailure { category: FailureCategory; status?: number; retries: number; retryAt?: number; code?: FailureCode; partial?: boolean }
export interface ModelRetry { attempt: number; maxRetries: number; delayMs: number; category: FailureCategory; status?: number }

const DIAGNOSTIC = "octave_provider_failure";

// Codes stables uniquement : les champs code, type, message et cause du transport sont tous non fiables.
const CODES = {
  ECONNREFUSED: "network", ECONNABORTED: "network", EAI_AGAIN: "network", ENOTFOUND: "network",
  UND_ERR_SOCKET: "network", ERR_STREAM_PREMATURE_CLOSE: "network", ECONNRESET: "network", EPIPE: "network",
  stream_disconnected: "network", upstream_stream_read_error: "network", websocket_connection_limit_reached: "network",
  UND_ERR_CONNECT_TIMEOUT: "timeout", UND_ERR_HEADERS_TIMEOUT: "timeout", UND_ERR_BODY_TIMEOUT: "timeout", ETIMEDOUT: "timeout",
  rate_limit_exceeded: "rate_limit", server_error: "server", overloaded_error: "server",
  invalid_api_key: "auth", api_key_expired: "auth", authentication_error: "auth", permission_denied: "auth",
  invalid_request_error: "invalid_request", model_not_found: "invalid_request",
  subscription_sharing_usage_limit_exceeded: "quota", subscription_sharing_workplace_individual_usage_limit_exceeded: "quota",
  usage_limit_reached: "quota", insufficient_quota: "quota", quota_exceeded: "quota", billing_hard_limit_reached: "quota",
} as const;
type FailureCode = keyof typeof CODES;
const safeCode = (value: unknown): value is FailureCode => typeof value === "string" && Object.hasOwn(CODES, value);
const codePattern = new RegExp(`\\b(?:${Object.keys(CODES).join("|")})\\b`, "g");
const httpError = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599 ? value : undefined;

// Un refus permanent imbriqué prime sur l'erreur passagère d'une passerelle.
const transientStatus = (status: number) => [408, 429, 500, 502, 503, 504, 520, 522, 524, 525, 529].includes(status);
function preferRefusal(current?: number, next?: number) {
  return current === undefined || transientStatus(current) && next !== undefined && !transientStatus(next) ? next : current;
}

/** Pi conserve parfois le statut dans le préfixe de l'erreur SDK uniquement. Pas de nombre pris au milieu du texte. */
function sdkStatus(text: string) {
  return httpError(Number(/^(?:(?:[\w.-]+ )*API error \(|HTTP )?([45]\d\d)(?:\)?:|\s|$)/i.exec(text)?.[1]));
}

// Pi reconnaît la limite d'abonnement Z.ai uniquement sous la forme d'un champ JSON.
function providerCode(value: unknown) {
  if (value === 1308 || value === "1308") return '"code":1308';
  if (value === "GoUsageLimitError" || value === "FreeUsageLimitError" || safeCode(value)) return value;
}

function classify(message: AssistantMessage, status?: number, contextWindow?: number, streamCode?: string) {
  const text = (message.errorMessage ?? "").replace(/(?:https?|wss?):\/\/[^\s"'<>]+/gi, "[url]");
  status = preferRefusal(status, sdkStatus(text));
  const reason = streamCode ? `${streamCode} ${text}` : text;
  const codes = reason.match(codePattern)?.filter(safeCode) ?? [];
  const code = codes.find(value => ["auth", "quota", "invalid_request"].includes(CODES[value])) ?? codes[0];
  const category = categoryOf(message, reason, status, contextWindow, code);
  return { category, status, code: code && CODES[code] === category ? code : undefined };
}

export function failureCategory(message: AssistantMessage, status?: number, contextWindow?: number): FailureCategory {
  return classify(message, status, contextWindow).category;
}

function categoryOf(message: AssistantMessage, text: string, status?: number, contextWindow?: number, code?: FailureCode): FailureCategory {
  const known = code && CODES[code];
  if (status === 401 || status === 403 || known === "auth" ||
    /\b(unauthorized|forbidden|account (?:has been |is )?(?:terminated|suspended|disabled))\b/i.test(text)) return "auth";
  if (status === 402 || known === "quota" || /\b(insufficient_quota|billing_hard_limit_reached|quota_exceeded|usage_limit_reached|you have no credits remaining)\b/i.test(text)) return "quota";
  if (isContextOverflow(message, contextWindow)) return "context_overflow";
  // Pi refuse de réessayer une limite d'abonnement même sous un 429.
  if (!isRetryableAssistantError({ ...message, errorMessage: `${text} 429` })) return "quota";
  if (known === "invalid_request" || /\b(invalid_request_error|model_not_found|content_filter)\b/i.test(text)) return "invalid_request";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  if (status !== undefined) return transientStatus(status) ? "server" : "invalid_request";
  if (known) return known;
  if (/WebSocket stream closed before response\.completed/i.test(text)) return "network";
  // Pi reconnaît le « terminated » d'Undici, mais aussi « Unterminated string » et les nombres isolés.
  if (/^(?:TypeError: )?terminated$/i.test(text.trim())) return "network";
  const reason = text.replace(/(?<![a-z0-9])[45]\d\d(?![a-z0-9])|provider returned (?:an )?error|terminated/gi, "");
  if (!isRetryableAssistantError({ ...message, errorMessage: reason })) return "unknown";
  if (/timed? out|timeout/i.test(reason)) return "timeout";
  if (/rate.?limit|too many requests/i.test(reason)) return "rate_limit";
  return /overloaded|service unavailable|server.?error/i.test(reason) ? "server" : "network";
}

export function failureLabel(failure: { category: FailureCategory; status?: number; code?: FailureCode }): string {
  const details = [httpError(failure.status), safeCode(failure.code) ? failure.code : undefined].filter(Boolean);
  return `${FAILURE_LABELS[failure.category] ?? FAILURE_LABELS.unknown}${details.length ? ` (${details.join(", ")})` : ""}`;
}

export function failureMessage(failure: ProviderFailure): string {
  const tries = failure.retries === 0 ? "" : failure.retries === 1 ? " after 1 retry" : ` after ${failure.retries} retries`;
  const later = failure.retryAt ? " Next retry available at " + new Date(failure.retryAt).toISOString() + "." : "";
  const advice = failure.partial ? " Output started. No automatic retry. Check completed actions before continuing."
    : failure.category === "unknown" ? " No automatic retry. Check provider status and any completed actions before continuing."
    : !later && ["network", "timeout"].includes(failure.category) ? " Check provider status before continuing." : "";
  return `Provider error${tries}: ${failureLabel(failure)}.${advice}${later}`;
}

/** L'échec nommé par `withModelRetry` sur un message d'assistant en erreur. */
export function providerFailure(message: { stopReason?: string; diagnostics?: { type: string; details?: Record<string, unknown> }[] }): ProviderFailure | undefined {
  if (message.stopReason !== "error") return;
  const details = message.diagnostics?.findLast(item => item.type === DIAGNOSTIC)?.details;
  if (!details || typeof details.category !== "string" || !Object.hasOwn(FAILURE_LABELS, details.category)) return;
  return { category: details.category as FailureCategory, retries: typeof details.retries === "number" ? details.retries : 0,
    ...(typeof details.retryAt === "number" ? { retryAt: details.retryAt } : {}),
    ...(safeCode(details.code) ? { code: details.code } : {}), ...(details.partial === true ? { partial: true } : {}),
    ...(httpError(details.status) ? { status: Number(details.status) } : {}) };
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
  const values = new Map(Object.entries(headers).filter(([, value]) => typeof value === "string").map(([name, value]) => [name.toLowerCase(), value.trim()]));
  const raw = values.get("retry-after"), ms = values.get("retry-after-ms");
  const now = Date.now();
  const date = raw && !Number.isFinite(Number(raw)) ? Date.parse(raw) : now + Number(raw ?? 0) * 1000;
  const valid = (at: number) => Number.isFinite(at) && at > now ? Math.min(Math.ceil(at), 8.64e15) : 0;
  return Math.max(valid(date), valid(now + Number(ms ?? 0)));
}

/** Les SDK n'exposent pas tous leur erreur à la même profondeur. Ne pas sérialiser la requête ni suivre un cycle. */
function transportError(error: unknown) {
  let status: number | undefined, hint = 0, aborted = false;
  const parts: string[] = [];
  for (let depth = 0; error && depth < 5; depth++) {
    if (typeof error === "string") { status = preferRefusal(status, sdkStatus(error)); parts.push(error); break; }
    if (typeof error !== "object") break;
    const detail = error as { name?: string; code?: unknown; type?: unknown; message?: unknown; cause?: unknown; error?: { code?: unknown; type?: unknown; message?: unknown };
      status?: number; statusCode?: number; headers?: Headers | Record<string, string>; response?: { status?: number; headers?: Headers | Record<string, string> } };
    aborted ||= detail.name === "AbortError" || detail.code === "ABORT_ERR" || detail.code === "ERR_CANCELED";
    for (const value of [detail.status, detail.statusCode, detail.response?.status]) status = preferRefusal(status, httpError(value));
    for (const headers of [detail.headers, detail.response?.headers]) {
      if (headers) hint = Math.max(hint, retryAfter(headers instanceof Headers ? Object.fromEntries(headers.entries()) : headers));
    }
    for (const value of [detail.code, detail.type, detail.error?.code, detail.error?.type]) {
      const code = providerCode(value);
      if (code) parts.push(code);
    }
    for (const message of [detail.message, detail.error?.message]) {
      if (typeof message !== "string") continue;
      status = preferRefusal(status, sdkStatus(message));
      parts.push(message);
    }
    error = detail.cause;
  }
  return { status, hint, aborted, text: parts.join(" ") };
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
    let category: FailureCategory = "unknown", code: FailureCode | undefined, streamCode: string | undefined;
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
        const response = await stream(model, context, {
          ...options, signal: request, maxRetries: 0,
          onProviderStreamEvent(data, requested) {
            if (request.aborted) return;
            // Codex peut omettre le code de response.failed, ou Pi ne pas projeter un outil exécuté côté serveur.
            type Detail = { code?: unknown; type?: unknown };
            const frame = data as { type?: string; code?: unknown; error?: Detail; response?: { error?: Detail; output?: unknown[] } };
            const type = typeof frame?.type === "string" ? frame.type : "";
            const detail = type === "response.failed" ? frame.response?.error : frame?.error;
            streamCode = type === "error" || type === "response.failed"
              ? [frame.code, detail?.code, detail?.type].map(providerCode).filter(Boolean).join(" ") : undefined;
            // Hors métadonnées initiales et refus, une trame Responses peut déjà engager un outil distant.
            if (frame?.response?.output?.length || type.startsWith("response.") &&
              !["response.created", "response.queued", "response.in_progress", "response.failed"].includes(type)) streamed = true;
            return options?.onProviderStreamEvent?.(data, requested);
          },
          onResponse(received, requested) {
            if (request.aborted) return;
            reset();
            streamCode = undefined;
            status = httpError(received.status);
            if (status && transientStatus(status)) {
              hint = Math.max(hint, retryAfter(received.headers));
              window.until = Math.max(window.until, hint);
            }
            return options?.onResponse?.(received, requested);
          },
        });
        for await (const event of response) {
          request.throwIfAborted();
          reset();
          if (event.type === "done" || event.type === "error") continue;
          if (event.type === "start") {
            streamed ||= event.partial.content.length > 0;
            if (started) continue;
            started = true;
          } else { streamed = true; recovered(); }
          // Pi peut ajouter après coup le diagnostic brut au même objet, dès l'événement start.
          events.push({ ...event, partial: { ...event.partial, diagnostics: undefined, errorMessage: undefined } });
        }
        return await response.result();
      };
      const cancelled = new Promise<never>((_, reject) => {
        request.addEventListener("abort", () => reject(request.reason), { once: true });
      });
      try { return await Promise.race([read(), cancelled]); }
      catch (error) {
        if (request.aborted) return failure("timeout", !!options?.signal?.aborted);
        const detail = transportError(error);
        status = preferRefusal(status, detail.status);
        hint = Math.max(hint, detail.hint);
        return failure(detail.text, detail.aborted);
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
        code = streamCode = undefined;
        const message = await attempt();
        if (message.stopReason !== "error") return message;
        streamed ||= message.content.length > 0;
        ({ category, status, code } = classify(message, status, model.contextWindow, streamCode));
        if (!["network", "timeout", "server", "rate_limit"].includes(category)) return message;
        if (hint) window.until = Math.max(window.until, hint);
        if (streamed || recovery || retries >= max || window.remaining <= 0 || signal.aborted) return message;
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
      // Ne pas propager les diagnostics du SDK à l'agent. runPrompt reconnaît deux conseils spécialisés.
      if (final.stopReason === "error" || final.stopReason === "aborted") {
        const credits = category === "quota" && /\byou have no credits remaining\b/i.test(final.errorMessage ?? "");
        final = { ...final, diagnostics: undefined, errorMessage: final.stopReason === "aborted" ? "Call interrupted."
          : credits ? "insufficient_quota" : code ?? FAILURE_LABELS[category] };
      }
      if (final.stopReason === "error") {
        const retryAt = Math.max(window.until, attempted ? 0 : recovery?.at ?? 0);
        appendAssistantMessageDiagnostic(final, { type: DIAGNOSTIC, timestamp: Date.now(),
          details: { category, retries, ...(code ? { code } : {}), ...(streamed ? { partial: true } : {}),
            ...(status ? { status } : {}), ...(retryAt > Date.now() ? { retryAt } : {}) } });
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
