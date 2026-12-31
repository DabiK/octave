import type { Api, Model } from "@earendil-works/pi-ai";
import { MAX_WINDOW, type ContextLimits } from "./context-budget.ts";

// Métadonnées publiées pour Responses avec clé, jamais pour l’abonnement ChatGPT.
// https://developers.openai.com/api/docs/models/gpt-6.3-astra (consulté le 01/01/2027)
const responses: Readonly<Record<string, { maximum: number; maxInput: number }>> = {
  "gpt-6.3-astra": { maximum: 1_050_000, maxInput: 922_000 },
};
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));

/** Uniquement les cartes du connecteur actif, pas les tarifs par tranche, les limites de sortie ni les caches globaux. */
export function catalogLimits(model: Model<Api>, method?: string, codex?: unknown): ContextLimits | undefined {
  const { provider, id, api, baseUrl, contextWindow } = model;
  const native = model as Model<Api> & { maxContextWindow?: number; max_context_window?: number; effective_context_window_percent?: number };
  const maxima: unknown[] = [native.maxContextWindow, native.max_context_window].filter(n => n !== undefined);
  let effective: unknown = native.effective_context_window_percent, maxInput: number | undefined, source = "Provider catalog";
  if (provider === "openai" && method !== "api_key") return;
  if (provider === "openai-codex" && method !== "oauth") return;
  if (provider === "openai" && api === "openai-responses" && baseUrl === "https://api.openai.com/v1" && Object.hasOwn(responses, id)) {
    const entry = responses[id]!;
    maxima.push(entry.maximum);
    maxInput = entry.maxInput;
    source = "OpenAI API · published limit, subject to account access";
  }
  if (provider === "openai-codex" && api === "openai-codex-responses" && baseUrl === "https://chatgpt.com/backend-api" && Array.isArray(codex)) {
    const entries = codex.filter(item => record(item) && item.slug === id);
    if (entries.length !== 1 || entries[0].context_window !== contextWindow) return;
    const row = entries[0];
    maxima.push(row.max_context_window);
    if (effective !== undefined && effective !== row.effective_context_window_percent) return;
    effective = row.effective_context_window_percent === undefined ? 95 : row.effective_context_window_percent; // Défaut du protocole Codex, pas un second facteur sur le seuil.
    source = "Codex · connected account catalog";
  }
  const maximum = maxima[0];
  if (effective !== undefined && (!positive(effective) || effective > 100)) return;
  if (!positive(maximum) || maximum <= contextWindow || maximum > MAX_WINDOW || maxima.some(n => n !== maximum)) {
    // Un plafond d'entrée reste valable même sans extension de la fenêtre totale.
    return effective === undefined && maxInput === undefined ? undefined : { maxInput, effectivePercent: effective, source };
  }
  return { maximum, maxInput, effectivePercent: effective, source };
}

/** GET de métadonnées, sans inférence. Ne conserver que les champs numériques et le nom. */
export async function codexCatalog(fetcher: typeof fetch, bearer: string, account: string, signal: AbortSignal) {
  const response = await fetcher("https://chatgpt.com/backend-api/codex/models?client_version=0.1.0", {
    signal, redirect: "error", headers: { Authorization: `Bearer ${bearer}`, "ChatGPT-Account-Id": account, originator: "pi" },
  });
  if (!response.ok) return;
  const data: unknown = await response.json();
  if (record(data) && Array.isArray(data.models)) return data.models.filter(record).map(({ slug, context_window, max_context_window, effective_context_window_percent }) =>
    ({ slug, context_window, max_context_window, effective_context_window_percent }));
}
