// Analytique du fournisseur : mises en forme et calculs purs, partagés par la zone de saisie et les réglages.
// La page ne montre que ce que le moteur a reçu du fournisseur : aucun quota n'est supposé.
import { formatPercent, formatTokens } from "./context.ts";
import { plural } from "./format.ts";
import type { ProviderUsage, QuotaWindow } from "./protocol/frames.ts";

export const NO_LIMITS = "Aucune limite reçue de ce fournisseur pour l’instant : elles apparaissent après le premier appel, si le fournisseur les envoie.";

export interface QuotaRow { id: string; label: string; /** Part utilisée, de 0 à 100 ; absente quand le fournisseur ne donne pas de quoi la calculer. */ percent: number | undefined; detail: string; reset: string }
export interface ConsumptionRow { model: string; calls: string; input: string; output: string; cache: string }
export interface ProviderView {
  windows: QuotaRow[];
  other: { name: string; value: string }[];
  models: ConsumptionRow[];
  /** « reçues il y a 2 min » : âge des limites affichées. */
  seen: string;
  /** Statut HTTP de la réponse qui portait ces limites. */
  status: number | undefined;
  /** Message à afficher quand aucune limite n'a été reçue. */
  empty: string | undefined;
}

function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
  return plural(Math.floor(minutes / 1440), "jour");
}

/** Remise à zéro en temps relatif : « remise à zéro dans 2 h 04 », « remise à zéro échue », rien si l'heure est illisible. */
export function resetIn(resetsAt: string | undefined, now: number): string {
  const at = resetsAt === undefined ? NaN : Date.parse(resetsAt);
  if (!Number.isFinite(at)) return "";
  return at <= now ? "remise à zéro échue" : `remise à zéro dans ${span(at - now)}`;
}

function quotaRow(window: QuotaWindow, now: number): QuotaRow | undefined {
  const { limit, remaining } = window, reset = resetIn(window.resetsAt, now);
  const amount = (value: number) => window.unit === "tokens" ? formatTokens(value) : value.toLocaleString("fr-FR");
  const left = window.unit === "requests" ? "restantes" : "restants";
  if (window.usedPercent !== undefined) return { id: window.id, label: window.label, percent: Math.min(100, window.usedPercent), detail: `${formatPercent(window.usedPercent)} utilisés`, reset };
  if (limit !== undefined && limit > 0 && remaining !== undefined)
    return { id: window.id, label: window.label, percent: Math.min(100, Math.max(0, Math.round((limit - remaining) / limit * 1000) / 10)), detail: `${amount(remaining)} / ${amount(limit)} ${left}`, reset };
  if (remaining !== undefined) return { id: window.id, label: window.label, percent: undefined, detail: `${amount(remaining)} ${left}`, reset };
  if (limit !== undefined) return { id: window.id, label: window.label, percent: undefined, detail: `limite de ${amount(limit)}`, reset };
  // Une fenêtre sans aucun chiffre n'a rien à montrer.
  return undefined;
}

/** Ce que la page montre d'un fournisseur à l'instant `now` : fenêtres de quota, en-têtes non reconnus, consommation de la session par modèle. */
export function providerView(usage: ProviderUsage | undefined, providerId: string, now: number): ProviderView {
  const provider = usage?.providers.find(item => item.id === providerId), limits = provider?.limits;
  const windows = (limits?.windows ?? []).flatMap(window => quotaRow(window, now) ?? []);
  const other = limits?.other ?? [];
  const age = limits ? now - Date.parse(limits.at) : NaN;
  return {
    windows, other,
    models: (provider?.models ?? []).map(model => ({ model: model.model, calls: plural(model.calls, "appel"), input: formatTokens(model.input + model.cacheRead + model.cacheWrite),
      output: formatTokens(model.output), cache: formatTokens(model.cacheRead) })),
    seen: Number.isFinite(age) ? `reçues il y a ${span(age)}` : "",
    status: limits?.status,
    empty: windows.length || other.length ? undefined : NO_LIMITS,
  };
}

/** Indicateur de la zone de saisie : le fournisseur, et la part utilisée de sa fenêtre la plus entamée quand il en annonce une. */
export function providerChip(view: ProviderView, name: string): string {
  const used = view.windows.flatMap(window => window.percent ?? []);
  return used.length ? `${name} · ${Math.round(Math.max(...used))} %` : name;
}
