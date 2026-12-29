import type { StreamFn } from "@earendil-works/pi-agent-core";

/**
 * Analytique du fournisseur : ce que le moteur apprend des réponses qu'il reçoit, et, pour OpenCode Go seulement,
 * ce que répond son point d'usage documenté quand un client le demande (`UsageEndpoint`, au plus une requête par minute).
 * Les limites viennent des en-têtes de réponse ; la consommation, de l'usage que Pi rend à la fin de chaque appel.
 * Tout reste en mémoire, le temps du moteur : rien n'entre dans le journal, et aucun secret n'est retenu.
 */
export const QUOTA_FRESHNESS_MS = 5 * 60_000;
export interface QuotaWindow {
  /** Original timestamp when a later response omitted this window. */
  observedAt?: string;
  /** Optional model ID for a window scoped to a single model. */
  model?: string;
  id: string;
  label: string;
  unit: "requests" | "tokens" | "percent";
  limit?: number;
  remaining?: number;
  usedPercent?: number;
  windowMinutes?: number;
  /** Heure ISO de la remise à zéro, quand le fournisseur la donne. */
  resetsAt?: string;
  /** Le fournisseur dit la limite atteinte. */
  exhausted?: true;
}
/** Fenêtres lues au point d'usage du fournisseur à `at`. Sans fenêtre, `reason` dit pourquoi, en une phrase fixe. */
export interface ProviderQuota { source: "usage-endpoint"; at: string; windows: QuotaWindow[]; reason?: string }
export interface LimitHeader { name: string; value: string }
export interface ProviderLimits { at: string; status: number; windows: QuotaWindow[]; other: LimitHeader[] }
export interface ModelConsumption { model: string; calls: number; input: number; output: number; cacheRead: number; cacheWrite: number }
export type PlanLimit = "plan-or-app" | "workspace";
export interface ProviderUsage { providers: { id: string; planLimit?: PlanLimit; limits?: ProviderLimits; quota?: ProviderQuota; models: ModelConsumption[] }[] }

/** Bornes des en-têtes de limite non reconnus : nombre, longueur du nom, longueur de la valeur. */
export const OTHER_HEADERS = 16, OTHER_NAME_CHARS = 64, OTHER_VALUE_CHARS = 80;

// Seuls les noms qui parlent d'une limite sont lus ; tout le reste est jeté, pas gardé comme « inconnu ».
const admitted = /ratelimit|rate-limit|quota|used-percent|window-minutes|reset-at|retry-after|credits|allowance|limit-name/;
// Refus par-dessus l'admission : autorisation, cookie, clé, identifiant de requête, de compte ou de personne. Un nom qui finit par
// « token » est un jeton d'accès ; « tokens » au pluriel compte des jetons de modèle et reste lu.
const refused = /authorization|cookie|api-?key|secret|credential|session|request-id|bearer|account|organi[sz]ation|user|email|signature|(?:^|-)token$/;

// Limites de débit documentées par OpenAI : https://developers.openai.com/api/docs/guides/rate-limits
const RATE_SCOPES = [["requests", "Requests (rate limit)", "requests"], ["tokens", "Tokens (rate limit)", "tokens"],
  ["project-tokens", "Project tokens (rate limit)", "tokens"]] as const;
// Fenêtres en pourcentage utilisé, telles que le client Codex d'OpenAI les lit (codex-rs/codex-api/src/rate_limits.rs) :
// x-<famille>-<primary|secondary>-<used-percent|window-minutes|reset-at>, et x-<famille>-limit-name.
const percentWindow = /^x-([a-z0-9-]+?)-(primary|secondary)-(used-percent|window-minutes|reset-at)$/;

const integer = (value: string | undefined): number | undefined => value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : undefined;

/** Délai tel qu'OpenAI l'écrit (« 1s », « 6m0s », « 120ms ») en millisecondes ; illisible : rien. */
function delay(value: string | undefined): number | undefined {
  const match = value ? /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(value) : null;
  if (!match || !match[0]) return;
  const [hours, minutes, seconds, millis] = match.slice(1).map(part => Number(part ?? 0));
  const total = hours! * 3_600_000 + minutes! * 60_000 + seconds! * 1000 + millis!;
  return Number.isFinite(total) && total <= 366 * 86_400_000 ? total : undefined;
}
const iso = (ms: number): string | undefined => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : undefined;

/** Nom d'une fenêtre tiré de sa durée annoncée, sans rien supposer de son rang. */
function durationLabel(minutes: number): string {
  const said = (count: number, one: string, many: string) => count === 1 ? one : `${count} ${many}`;
  if (minutes % 10_080 === 0) return said(minutes / 10_080, "Week", "weeks");
  if (minutes % 1440 === 0) return said(minutes / 1440, "1 day", "days");
  if (minutes % 60 === 0) return said(minutes / 60, "1 hour", "hours");
  return `${minutes} min`;
}
const short = (value: string, max: number): string => {
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
};

/**
 * Range les en-têtes de limite d'une réponse reçue à `at` (millisecondes). Fonction pure.
 * Un en-tête reconnu et lisible entre dans une fenêtre ; un en-tête de limite non reconnu, ou reconnu mais illisible,
 * reste visible dans `other`, borné. Les autres en-têtes ne sont pas lus.
 */
export function readLimitHeaders(headers: Record<string, string>, at: number): { windows: QuotaWindow[]; other: LimitHeader[] } {
  const kept = new Map<string, string>();
  for (const [raw, value] of Object.entries(headers)) {
    const name = raw.toLowerCase();
    if (typeof value !== "string" || name.length > OTHER_NAME_CHARS || !admitted.test(name) || refused.test(name)) continue;
    kept.set(name, value.trim());
  }
  const windows: QuotaWindow[] = [];
  const take = <T>(name: string, read: (value: string | undefined) => T | undefined): T | undefined => {
    const parsed = read(kept.get(name));
    if (parsed !== undefined) kept.delete(name);
    return parsed;
  };

  const families = new Set<string>();
  for (const name of kept.keys()) { const match = percentWindow.exec(name); if (match) families.add(match[1]!); }
  for (const family of [...families].sort()) {
    const named: string[] = [];
    for (const [slot, fallback] of [["primary", "Primary window"], ["secondary", "Secondary window"]] as const) {
      const prefix = `x-${family}-${slot}`;
      // Comme le client Codex : sans pourcentage lisible, pas de fenêtre.
      const usedPercent = take(`${prefix}-used-percent`, value => { const percent = value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN; return Number.isFinite(percent) ? percent : undefined; });
      if (usedPercent === undefined) continue;
      const windowMinutes = take(`${prefix}-window-minutes`, value => { const minutes = integer(value); return minutes ? minutes : undefined; });
      const resetsAt = take(`${prefix}-reset-at`, value => { const seconds = integer(value); return seconds ? iso(seconds * 1000) : undefined; });
      named.push(slot);
      windows.push({ id: `${family}:${slot}`, label: windowMinutes === undefined ? fallback : durationLabel(windowMinutes), unit: "percent", usedPercent,
        ...(windowMinutes !== undefined ? { windowMinutes } : {}), ...(resetsAt ? { resetsAt } : {}) });
    }
    if (!named.length) continue;
    const name = take(`x-${family}-limit-name`, value => value ? short(value, 40) : undefined) ?? (family === "codex" ? undefined : family);
    if (name) for (const window of windows.slice(-named.length)) window.label += ` · ${name}`;
  }

  for (const [scope, label, unit] of RATE_SCOPES) {
    const limit = take(`x-ratelimit-limit-${scope}`, integer), remaining = take(`x-ratelimit-remaining-${scope}`, integer);
    if (limit === undefined && remaining === undefined) continue;
    const wait = take(`x-ratelimit-reset-${scope}`, delay), resetsAt = wait === undefined ? undefined : iso(at + wait);
    windows.push({ id: scope, label, unit, ...(limit !== undefined ? { limit } : {}), ...(remaining !== undefined ? { remaining } : {}), ...(resetsAt ? { resetsAt } : {}) });
  }

  const other = [...kept].sort(([a], [b]) => a < b ? -1 : 1).slice(0, OTHER_HEADERS).map(([name, value]) => ({ name, value: short(value, OTHER_VALUE_CHARS) }));
  return { windows, other };
}

const COUNTS = ["input", "output", "cacheRead", "cacheWrite"] as const;

/** Mémoire de l'analytique, par fournisseur. Aucune méthode ne lève : elle est appelée sur le chemin des appels au modèle. */
export class ProviderUsageMeter {
  private readonly providers = new Map<string, { planLimit?: PlanLimit; limits?: ProviderLimits; models: Map<string, ModelConsumption> }>();

  private readonly versions = new Map<string, number>();

  private readonly chatGPTAccount?: () => string;
  private lastAccount?: string;

  constructor(chatGPTAccount?: () => string) { this.chatGPTAccount = chatGPTAccount; }

  // Une autre session peut remplacer la connexion sans passer par le login de ce moteur.
  generation(provider: string): number {
    if (provider === "openai" && this.chatGPTAccount) {
      const current = this.chatGPTAccount();
      if (this.lastAccount !== undefined && this.lastAccount !== current) this.resetLimits(provider);
      this.lastAccount = current;
    }
    return this.versions.get(provider) ?? 0;
  }

  private entry(provider: string) {
    let entry = this.providers.get(provider);
    if (!entry) this.providers.set(provider, entry = { models: new Map() });
    return entry;
  }

  /**
   * Retient les limites d'une réponse, refus compris. Une réponse sans fenêtre garde les fenêtres déjà vues, avec leur heure :
   * un refus qui ne porte que `retry-after` ne doit pas effacer les quotas au moment où ils comptent.
   */
  response(provider: string, status: number, headers: Record<string, string>, at = Date.now()): void {
    try {
      const { windows, other } = readLimitHeaders(headers, at);
      if (!windows.length && !other.length) return;
      const entry = this.entry(provider), previous = entry.limits;
      if (windows.length && previous) {
        // A rate-limit response or a partial update must not silently lift a subscription reserve.
        const updated = new Set(windows.map(window => window.id));
        for (const window of previous.windows) {
          if (window.unit !== "percent" || updated.has(window.id)) continue;
          const observedAt = window.observedAt ?? previous.at;
          if (at - Date.parse(observedAt) > QUOTA_FRESHNESS_MS || (window.resetsAt && Date.parse(window.resetsAt) <= at)) continue;
          windows.push({ ...window, observedAt });
        }
      }
      entry.limits = windows.length || !previous?.windows.length ? { at: new Date(at).toISOString(), status, windows, other } : { ...previous, other };
    } catch { /* Des en-têtes illisibles ne doivent jamais faire échouer un appel. */ }
  }

  /** A new account must not inherit limits reported by the previous one. */
  resetLimits(provider: string) {
    this.versions.set(provider, (this.versions.get(provider) ?? 0) + 1);
    const entry = this.providers.get(provider);
    if (entry) { delete entry.limits; delete entry.planLimit; }
  }

  /** Un refus peut arriver en fin de flux, même après un HTTP 200. Ne jamais retenir le message ni déduire la fenêtre épuisée. */
  chatGPTResult(stop: string, error?: string): void {
    const entry = this.entry("openai");
    if (stop === "error") {
      if (error?.includes("subscription_sharing_usage_limit_exceeded")) entry.planLimit = "plan-or-app";
      else if (error?.includes("subscription_sharing_workplace_individual_usage_limit_exceeded")) entry.planLimit = "workspace";
    } else if (stop === "stop" || stop === "length" || stop === "toolUse") delete entry.planLimit;
  }

  /** Compte un appel terminé. Comme Pi : `input` exclut le cache. Un compteur absent ou illisible n'ajoute rien. */
  consumed(provider: string, model: string, usage: unknown): void {
    const models = this.entry(provider).models;
    let total = models.get(model);
    if (!total) models.set(model, total = { model, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    total.calls++;
    const reported = usage && typeof usage === "object" ? usage as Record<string, unknown> : {};
    for (const key of COUNTS) { const count = reported[key]; if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) total[key] += count; }
  }

  snapshot(): ProviderUsage {
    if (this.providers.has("openai")) this.generation("openai");
    return { providers: [...this.providers].map(([id, entry]) => ({ id, ...(entry.planLimit ? { planLimit: entry.planLimit } : {}),
      ...(entry.limits ? { limits: structuredClone(entry.limits) } : {}),
      models: [...entry.models.values()].map(model => ({ ...model })) })) };
  }
}

/**
 * Observe un flux de modèle sans le changer : les en-têtes de chaque réponse (rappel `onResponse` de Pi, celui de l'appelant reste servi)
 * et l'usage du message final. Le principal, ses sous-agents et la compaction passent par le même flux.
 */
export function meterStream(stream: StreamFn, meter: ProviderUsageMeter): StreamFn {
  return (model, context, options) => {
    const generation = meter.generation(model.provider);
    const current = () => generation === meter.generation(model.provider);
    const own = options?.onResponse;
    const events = stream(model, context, { ...options, async onResponse(response, requested) {
      try { if (current()) meter.response(model.provider, response.status, response.headers); } catch { /* Voir `response`. */ }
      await own?.(response, requested);
    } });
    void Promise.resolve(events).then(started => started.result()).then(message => {
      meter.consumed(model.provider, model.id, message.usage);
      if (model.provider === "openai" && current()) meter.chatGPTResult(message.stopReason, message.errorMessage);
    }).catch(() => {});
    return events;
  };
}

/** Point d'usage d'OpenCode Go : https://opencode.ai/docs/go.md (« Check how much of your usage limits you've used »). */
export const GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
/** Durée pendant laquelle une lecture du point d'usage, réussie ou non, est resservie sans nouvelle requête. */
export const USAGE_ENDPOINT_TTL_MS = 60_000;
const USAGE_TIMEOUT_MS = 3000, USAGE_BODY_BYTES = 16_384;
const GO_METERS = [["rolling", "5 hours", 300], ["weekly", "Week", 10_080], ["monthly", "Month", undefined]] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Range la réponse du point d'usage d'OpenCode Go en trois fenêtres. Fonction pure et stricte : `status` vaut `ok` ou `rate-limited`,
 * `percent` est un nombre de 0 à 100, `resetsAt` une date ISO 8601. Une seule fenêtre mal formée écarte toute la réponse ;
 * tout autre champ est ignoré.
 */
export function readGoUsage(body: unknown): QuotaWindow[] | undefined {
  const fields = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const usage = fields(fields(body)?.usage);
  if (!usage) return;
  const windows: QuotaWindow[] = [];
  for (const [name, label, windowMinutes] of GO_METERS) {
    const meter = fields(usage[name]);
    if (!meter) return;
    const { status, percent, resetsAt } = meter;
    if (status !== "ok" && status !== "rate-limited") return;
    if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return;
    const reset = typeof resetsAt === "string" && ISO_DATE.test(resetsAt) ? iso(Date.parse(resetsAt)) : undefined;
    if (!reset) return;
    windows.push({ id: `go:${name}`, label, unit: "percent", usedPercent: percent, ...(windowMinutes ? { windowMinutes } : {}), resetsAt: reset, ...(status === "rate-limited" ? { exhausted: true as const } : {}) });
  }
  return windows;
}

/** Corps d'une réponse, lu jusqu'à `max` octets ; au-delà, la lecture est abandonnée et rien n'est rendu. */
async function boundedText(response: Response, max: number): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) { void reader.cancel().catch(() => {}); return; }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * Lecture bornée du point d'usage d'un fournisseur : une requête au plus par `USAGE_ENDPOINT_TTL_MS`, partagée par les demandes simultanées,
 * et seulement quand `read` est appelé. La clé ne sert qu'à l'en-tête de la requête. `read` ne lève jamais : un échec devient une raison fixe,
 * sans rien reprendre de la réponse ni de l'erreur.
 */
export class UsageEndpoint {
  private cached?: { startedAt: number; quota: ProviderQuota };
  private pending?: Promise<ProviderQuota | undefined>;
  private generation = 0;
  private readonly options: { key(signal: AbortSignal): Promise<string | undefined>; fetch?: typeof fetch; now?: () => number };

  constructor(options: UsageEndpoint["options"]) { this.options = options; }

  /** Oublie la lecture gardée : la clé a changé ou a été retirée. */
  reset(): void { this.generation++; this.cached = undefined; this.pending = undefined; }

  /** Rien quand aucune clé n'est disponible : aucune requête ne part. */
  read(): Promise<ProviderQuota | undefined> {
    const now = (this.options.now ?? Date.now)();
    if (this.cached && now - this.cached.startedAt < USAGE_ENDPOINT_TTL_MS) return Promise.resolve(structuredClone(this.cached.quota));
    if (this.pending) return this.pending.then(quota => quota && structuredClone(quota));
    const generation = this.generation;
    const pending = this.fetchOnce(now).then(quota => {
      if (generation === this.generation) { this.pending = undefined; this.cached = quota ? { startedAt: now, quota } : undefined; }
      return quota && structuredClone(quota);
    });
    this.pending = pending;
    return pending;
  }

  private async fetchOnce(now: number): Promise<ProviderQuota | undefined> {
    const at = new Date(now).toISOString();
    const failed = (reason: string): ProviderQuota => ({ source: "usage-endpoint", at, windows: [], reason: `Quotas unavailable: ${reason}` });
    const signal = AbortSignal.timeout(USAGE_TIMEOUT_MS);
    let response: Response;
    try {
      const key = await this.options.key(signal);
      if (!key) return;
      response = await (this.options.fetch ?? fetch)(GO_USAGE_URL, { signal, redirect: "error", headers: { Authorization: `Bearer ${key}` } });
    } catch { return failed("provider unreachable"); }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      return failed(response.status === 401 ? "key rejected" : response.status === 403 ? "outside subscription" : `response ${response.status}`);
    }
    try {
      const text = await boundedText(response, USAGE_BODY_BYTES);
      const windows = text === undefined ? undefined : readGoUsage(JSON.parse(text));
      return windows ? { source: "usage-endpoint", at, windows } : failed("unreadable response");
    } catch { return failed("unreadable response"); }
  }
}
