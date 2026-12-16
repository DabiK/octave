import type { StreamFn } from "@earendil-works/pi-agent-core";

/**
 * Analytique du fournisseur : ce que le moteur apprend des réponses qu'il reçoit, sans rien demander de plus.
 * Les limites viennent des seuls en-têtes de réponse ; la consommation, de l'usage que Pi rend à la fin de chaque appel.
 * Tout reste en mémoire, le temps du moteur : rien n'entre dans le journal, et aucun secret n'est retenu.
 */
export interface QuotaWindow {
  id: string;
  label: string;
  unit: "requests" | "tokens" | "percent";
  limit?: number;
  remaining?: number;
  usedPercent?: number;
  windowMinutes?: number;
  /** Heure ISO de la remise à zéro, quand le fournisseur la donne. */
  resetsAt?: string;
}
export interface LimitHeader { name: string; value: string }
export interface ProviderLimits { at: string; status: number; windows: QuotaWindow[]; other: LimitHeader[] }
export interface ModelConsumption { model: string; calls: number; input: number; output: number; cacheRead: number; cacheWrite: number }
export interface ProviderUsage { providers: { id: string; limits?: ProviderLimits; models: ModelConsumption[] }[] }

/** Bornes des en-têtes de limite non reconnus : nombre, longueur du nom, longueur de la valeur. */
export const OTHER_HEADERS = 16, OTHER_NAME_CHARS = 64, OTHER_VALUE_CHARS = 80;

// Seuls les noms qui parlent d'une limite sont lus ; tout le reste est jeté, pas gardé comme « inconnu ».
const admitted = /ratelimit|rate-limit|quota|used-percent|window-minutes|reset-at|retry-after|credits|allowance|limit-name/;
// Refus par-dessus l'admission : autorisation, cookie, clé, identifiant de requête, de compte ou de personne. Un nom qui finit par
// « token » est un jeton d'accès ; « tokens » au pluriel compte des jetons de modèle et reste lu.
const refused = /authorization|cookie|api-?key|secret|credential|session|request-id|bearer|account|organi[sz]ation|user|email|signature|(?:^|-)token$/;

// Limites de débit documentées par OpenAI : https://developers.openai.com/api/docs/guides/rate-limits
const RATE_SCOPES = [["requests", "Requêtes (limite de débit)", "requests"], ["tokens", "Jetons (limite de débit)", "tokens"],
  ["project-tokens", "Jetons du projet (limite de débit)", "tokens"]] as const;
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
  if (minutes % 10_080 === 0) return said(minutes / 10_080, "Semaine", "semaines");
  if (minutes % 1440 === 0) return said(minutes / 1440, "1 jour", "jours");
  if (minutes % 60 === 0) return said(minutes / 60, "1 heure", "heures");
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
    for (const [slot, fallback] of [["primary", "Fenêtre principale"], ["secondary", "Fenêtre secondaire"]] as const) {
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
  private readonly providers = new Map<string, { limits?: ProviderLimits; models: Map<string, ModelConsumption> }>();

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
      entry.limits = windows.length || !previous?.windows.length ? { at: new Date(at).toISOString(), status, windows, other } : { ...previous, other };
    } catch { /* Des en-têtes illisibles ne doivent jamais faire échouer un appel. */ }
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
    return { providers: [...this.providers].map(([id, entry]) => ({ id, ...(entry.limits ? { limits: structuredClone(entry.limits) } : {}),
      models: [...entry.models.values()].map(model => ({ ...model })) })) };
  }
}

/**
 * Observe un flux de modèle sans le changer : les en-têtes de chaque réponse (rappel `onResponse` de Pi, celui de l'appelant reste servi)
 * et l'usage du message final. Le principal, ses sous-agents et la compaction passent par le même flux.
 */
export function meterStream(stream: StreamFn, meter: ProviderUsageMeter): StreamFn {
  return (model, context, options) => {
    const own = options?.onResponse;
    const events = stream(model, context, { ...options, async onResponse(response, requested) {
      try { meter.response(model.provider, response.status, response.headers); } catch { /* Voir `response`. */ }
      await own?.(response, requested);
    } });
    void Promise.resolve(events).then(started => started.result()).then(message => meter.consumed(model.provider, model.id, message.usage)).catch(() => {});
    return events;
  };
}
