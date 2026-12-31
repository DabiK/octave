// Lecture du contexte du principal : mises en forme et calculs purs, partagés par la zone de saisie, son panneau et les réglages.
import type { ContextBreakdown, ContextGauge, ContextPartId } from "../protocol/frames.ts";

const number = (value: number, digits: number) => value.toLocaleString("en-US", { maximumFractionDigits: digits }).replace(/[  ]/g, " ");

/** Nombre de jetons lisible : « 850 », « 117,9 k », « 400 k », « 1,05 M ». */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return number(Math.max(0, Math.round(tokens)), 0);
  return tokens < 999_950 ? `${number(tokens / 1000, 1)} k` : `${number(tokens / 1_000_000, 2)} M`;
}

const COMPACTED_BY = new Map([["user", "at your request"], ["agent", "by the agent"], ["net", "automatically"], ["overflow", "after a context window overflow"]]);
const REFUSAL = new Map([["no_compactable_groups", "history too short"], ["summary_timeout", "summary timed out"]]);

/** Ligne du fil après une compaction du principal : qui l'a voulue et ce qu'elle a donné, ou pourquoi elle a été refusée. */
export function compactionNote(item: { trigger: string; before?: ContextGauge; after?: ContextGauge; instructions?: boolean; refused?: string }): string {
  if (item.refused !== undefined) return `Compaction declined: ${REFUSAL.get(item.refused) ?? "summary not published"}.`;
  const by = COMPACTED_BY.get(item.trigger), { before, after } = item;
  const sizes = after ? ` · ${before && before.tokens > after.tokens ? `${formatTokens(before.tokens)} → ` : ""}${formatTokens(after.tokens)} tokens` : "";
  return `Context compacted${by ? ` ${by}` : ""}${item.instructions ? item.trigger === "user" ? ", with your instructions" : ", with instructions" : ""}${sizes}`;
}

export const formatPercent = (percent: number) => `${number(percent, percent < 10 ? 1 : 0)}%`;

/** Une mesure du journal peut précéder le changement de fenêtre. On conserve son total, pas son ancien dénominateur. */
export function withinWindow<T extends ContextGauge>(gauge: T | undefined, window?: number): T | undefined {
  if (!gauge || !window || window === gauge.window) return gauge;
  return { ...gauge, window, percent: gauge.tokens / window * 100 };
}

/** Indicateur de la zone de saisie : jetons utilisés, fenêtre et part occupée ; le seul pourcentage si le journal n'a rien d'autre. */
export function gaugeLabel(session: { gauge?: ContextGauge; contextPercent?: number }): string {
  const gauge = session.gauge;
  if (gauge) return `${formatTokens(gauge.tokens)} / ${formatTokens(gauge.window)} · ${Math.round(gauge.percent)}%`;
  return session.contextPercent === undefined ? "Context" : `Context ${Math.round(session.contextPercent)}%`;
}

export const PART_LABEL: Record<ContextPartId, string> = {
  system: "System prompt", tools: "Tool definitions", user: "User messages", assistant: "Assistant responses",
  thinking: "Assistant reasoning", tool_calls: "Tool calls", tool_results: "Tool results (cells)", summary: "Compaction summary",
};
/** Ce que compte chaque portion, au singulier puis au pluriel. */
export const PART_UNIT: Record<ContextPartId, [string, string]> = {
  system: ["prompt", "prompts"], tools: ["tool", "tools"], user: ["message", "messages"], assistant: ["response", "responses"],
  thinking: ["block", "blocks"], tool_calls: ["call", "calls"], tool_results: ["result", "results"], summary: ["message", "messages"],
};

export interface ContextRow { id: ContextPartId; label: string; tokens: number; percent: number; count: number }
export interface ContextView {
  rows: ContextRow[];
  free: number;
  freePercent: number;
  /** Vrai quand les portions estimées ont été ramenées au total mesuré par le fournisseur. */
  scaled: boolean;
  note: string;
}

/**
 * Lignes du panneau. Le moteur estime chaque portion (caractères ÷ 4) ; quand le total vient de l'usage du fournisseur, les portions sont
 * ramenées à ce total au prorata, pour que la barre et les lignes disent la même chose que l'indicateur. Les portions vides sont omises.
 */
export function contextRows(context: ContextBreakdown): ContextView {
  const estimated = context.parts.reduce((total, part) => total + part.tokens, 0);
  const scaled = context.source === "usage" && estimated > 0;
  const share = (tokens: number) => scaled ? Math.round(tokens * context.tokens / estimated) : tokens;
  const percent = (tokens: number) => context.window > 0 ? Math.round(tokens / context.window * 1000) / 10 : 0;
  const rows = context.parts.filter(part => part.tokens > 0).map(part => ({ id: part.id, label: PART_LABEL[part.id], tokens: share(part.tokens), percent: 0, count: part.count }));
  if (scaled && rows.length) {
    // L'arrondi ne doit pas décaler la somme : l'écart va à la plus grande portion.
    const largest = rows.reduce((best, row) => row.tokens > best.tokens ? row : best);
    largest.tokens += context.tokens - rows.reduce((total, row) => total + row.tokens, 0);
  }
  for (const row of rows) row.percent = percent(row.tokens);
  const free = Math.max(0, context.window - context.tokens);
  const note = scaled
    ? "The provider measured the total on the last call. The breakdown is estimated (characters ÷ 4) and scaled to that total."
    : "The total and breakdown are estimates (characters ÷ 4). No measured usage is available yet.";
  return { rows, free, freePercent: percent(free), scaled, note };
}

const STEPS = [50_000, 100_000, 150_000, 200_000, 300_000, 500_000, 750_000];
/** Paliers proposés pour le compactage automatique : sous le seuil d'origine, avec le seuil déjà choisi s'il n'en fait pas partie. */
export function compactionChoices(automatic: number, chosen?: number): number[] {
  const steps = STEPS.filter(step => step < automatic);
  if (chosen !== undefined && chosen > 0 && !steps.includes(chosen)) steps.push(chosen);
  return steps.sort((a, b) => a - b);
}
