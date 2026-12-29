// Analytique du fournisseur : mises en forme et calculs purs, partagés par la zone de saisie et les réglages.
// La page ne montre que ce que le moteur a reçu du fournisseur, dans ses en-têtes ou à son point d'usage : aucun quota n'est supposé.
import { formatPercent, formatTokens } from "./context.ts";
import { plural } from "./format.ts";
import type { PlanLimit, ProviderAccess, ProviderUsage, QuotaWindow } from "../protocol/frames.ts";

export const NO_LIMITS = "This provider has not reported any limits yet. They appear after the first call if the provider sends them.";

export interface QuotaRow { id: string; label: string; /** Part utilisée, de 0 à 100 ; absente quand le fournisseur ne donne pas de quoi la calculer. */ percent: number | undefined; detail: string; reset: string;
  /** Le fournisseur dit la limite atteinte. */ exhausted?: true }
export const QUOTA_SOURCE = "Provider usage endpoint";
export interface ConsumptionRow { model: string; calls: string; input: string; output: string; cache: string }
export interface ProviderView {
  plan?: { windows: QuotaRow[]; summary: string; limit?: PlanLimit };
  windows: QuotaRow[];
  other: { name: string; value: string }[];
  models: ConsumptionRow[];
  /** « reçues il y a 2 min » : âge des limites affichées. */
  seen: string;
  /** Statut HTTP de la réponse qui portait ces limites. */
  status: number | undefined;
  /** Message à afficher quand aucune limite n'a été reçue. */
  empty: string | undefined;
  /** Fenêtres lues au point d'usage du fournisseur, à part des limites des en-têtes ; `reason` quand elles sont indisponibles. */
  quota?: { source: string; seen: string; windows: QuotaRow[]; reason: string | undefined };
}

function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
  return plural(Math.floor(minutes / 1440), "day");
}

/** Remise à zéro en temps relatif : « remise à zéro dans 2 h 04 », « remise à zéro échue », rien si l'heure est illisible. */
export function resetIn(resetsAt: string | undefined, now: number): string {
  const at = resetsAt === undefined ? NaN : Date.parse(resetsAt);
  if (!Number.isFinite(at)) return "";
  return at <= now ? "reset due" : `resets in ${span(at - now)}`;
}

function quotaRow(window: QuotaWindow, now: number): QuotaRow | undefined {
  const { limit, remaining } = window, reset = resetIn(window.resetsAt, now);
  const amount = (value: number) => window.unit === "tokens" ? formatTokens(value) : value.toLocaleString("en-US");
  const observed = window.observedAt ? Date.parse(window.observedAt) : NaN;
  const age = Number.isFinite(observed) ? ` · received ${span(now - observed)} ago` : "";
  if (window.usedPercent !== undefined) return { id: window.id, label: window.label, percent: Math.min(100, window.usedPercent), detail: `${formatPercent(window.usedPercent)} used${age}`, reset, ...(window.exhausted ? { exhausted: true as const } : {}) };
  if (limit !== undefined && limit > 0 && remaining !== undefined)
    return { id: window.id, label: window.label, percent: Math.min(100, Math.max(0, Math.round((limit - remaining) / limit * 1000) / 10)), detail: `${amount(remaining)} / ${amount(limit)} remaining`, reset };
  if (remaining !== undefined) return { id: window.id, label: window.label, percent: undefined, detail: `${amount(remaining)} remaining`, reset };
  if (limit !== undefined) return { id: window.id, label: window.label, percent: undefined, detail: `limit of ${amount(limit)}`, reset };
  // Une fenêtre sans aucun chiffre n'a rien à montrer.
  return undefined;
}

/** Ce que la page montre d'un fournisseur à l'instant `now` : fenêtres de quota, en-têtes non reconnus, consommation de la session par modèle. */
export function providerView(usage: ProviderUsage | undefined, providerId: string, now: number, connection?: ProviderAccess["connection"]): ProviderView {
  const provider = usage?.providers.find(item => item.id === providerId), limits = provider?.limits;
  // Les quotas d’autres familles (par exemple un seul modèle) restent nommés dans le panneau, hors résumé du plan.
  const plan = providerId === "openai" && connection === "oauth";
  const windows: QuotaRow[] = [];
  const periods: { minutes: number; row: QuotaRow; current: boolean }[] = [];
  for (const window of limits?.windows ?? []) {
    const row = quotaRow(window, now);
    if (!row) continue;
    const minutes = window.windowMinutes;
    if (plan && /^(?:codex|openai):(?:primary|secondary)$/.test(window.id) && window.unit === "percent"
      && window.usedPercent !== undefined && (minutes === 300 || minutes === 10_080)) {
      periods.push({ minutes, row, current: !window.resetsAt || Date.parse(window.resetsAt) > now });
    } else windows.push(row);
  }
  periods.sort((a, b) => a.minutes - b.minutes);
  const summary = periods.filter(period => period.current)
    .map(({ minutes, row }) => `${minutes === 300 ? "5h" : "Week"} ${Math.round(row.percent!)}%`).join(" · ");
  const other = limits?.other ?? [];
  const age = limits ? now - Date.parse(limits.at) : NaN;
  const read = provider?.quota;
  return {
    ...(plan ? { plan: { windows: periods.map(period => period.row), summary, limit: provider?.planLimit } } : {}),
    ...(read ? { quota: { source: QUOTA_SOURCE, seen: `read ${span(now - Date.parse(read.at))} ago`, windows: read.windows.flatMap(window => quotaRow(window, now) ?? []), reason: read.reason } } : {}),
    windows, other,
    models: (provider?.models ?? []).map(model => ({ model: model.model, calls: plural(model.calls, "call"), input: formatTokens(model.input + model.cacheRead + model.cacheWrite),
      output: formatTokens(model.output), cache: formatTokens(model.cacheRead) })),
    seen: Number.isFinite(age) ? `received ${span(age)} ago` : "",
    status: limits?.status,
    empty: plan || windows.length || other.length || read ? undefined : NO_LIMITS,
  };
}

/** Indicateur de la zone de saisie : les deux périodes du plan ChatGPT, sinon la fenêtre la plus entamée. */
export function providerChip(view: ProviderView, name: string): string {
  if (view.plan) {
    if (view.plan.limit) return `${name} · Limit reached`;
    return view.plan.summary ? `${name} · ${view.plan.summary}` : name;
  }
  const used = [...view.windows, ...(view.quota?.windows ?? [])].flatMap(window => window.percent ?? []);
  return used.length ? `${name} · ${Math.round(Math.max(...used))}%` : name;
}
