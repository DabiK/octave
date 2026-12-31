import type { Api, Model } from "@earendil-works/pi-ai";

export const MIN_COMPACT_AT = 10_000;
export const MAX_WINDOW = 10_000_000;
export const COMPACT_AT_INVALID = `Invalid compaction threshold. Enter a whole number of at least ${MIN_COMPACT_AT.toLocaleString("en-US")} tokens.`;
export interface BudgetChoices {
  windowChoice?: number | "max";
  compactTarget?: number | string;
  /** Ancien réglage en jetons : il ne pouvait qu'abaisser le seuil automatique. */
  compactAt?: number;
}
export interface ContextLimits { maximum?: number; maxInput?: number; effectivePercent?: number; source: string }
export interface Percentages extends BudgetChoices {
  invite?: number; net?: number; windowCap?: number; inputLimit?: number;
}
export interface ContextBudget extends Omit<BudgetChoices, "compactAt"> {
  model: string; enabled: boolean; defaultWindow: number; window: number; maxWindow?: number; source?: string;
  net: number; automatic?: number; compactAt?: number; limit: number; windowReason?: string; compactReason?: string;
}

const tokens = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= MIN_COMPACT_AT && Number(value) <= MAX_WINDOW;
export const validWindow = (value: unknown): value is BudgetChoices["windowChoice"] => value === "max" || tokens(value);
export const validTarget = (value: unknown): value is BudgetChoices["compactTarget"] => tokens(value) || typeof value === "string" && /^(?:[1-9]\d?|100)%$/.test(value);
export function validChoices(value: unknown): value is BudgetChoices {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { windowChoice, compactTarget, compactAt } = value as BudgetChoices;
  return (windowChoice === undefined || windowChoice === 0 || validWindow(windowChoice))
    && (compactTarget === undefined || compactTarget === 0 || validTarget(compactTarget))
    && (compactAt === undefined || compactTarget === undefined && (compactAt === 0 || Number.isSafeInteger(compactAt) && compactAt >= MIN_COMPACT_AT));
}

/** On ne sauvegarde que les demandes, jamais une capacité acquise sur une autre connexion. */
export function choices({ windowChoice, compactTarget, compactAt }: BudgetChoices): BudgetChoices {
  return { ...(windowChoice ? { windowChoice } : {}), ...(compactTarget ? { compactTarget } : compactAt ? { compactAt } : {}) };
}
export function compactionPercentages({ invite = 60, net = 85 }: { invite?: number; net?: number } = {}) {
  if (![invite, net].every(value => Number.isInteger(value) && value >= 1 && value <= 100) || invite >= net) {
    throw new Error("Invalid compaction thresholds. Use whole percentages from 1 to 100 and set the reminder below the automatic threshold.");
  }
  return { invite, net };
}

/** Même calcul pour la prévisualisation et le service. Les marges se recouvrent, elles ne s'additionnent pas. */
export function thresholds(window: number, policy: Percentages, reserveTokens?: number) {
  const { invite, net } = compactionPercentages(policy);
  const { compactTarget, compactAt, inputLimit } = policy;
  if (!validChoices(policy) || compactAt === 0 || compactTarget === 0) throw new Error(COMPACT_AT_INVALID);
  // Pi garde 4 096 jetons fixes même en fin de fenêtre. Un réglage explicite doit encore laisser une réponse.
  const floor = (policy.windowChoice || compactTarget) && window >= MIN_COMPACT_AT ? 4096 + 512 : 1;
  const reserve = reserveTokens ?? Math.min(8192, Math.max(floor, Math.floor(window / 10)));
  const limit = Math.min(window - reserve, inputLimit ?? window);
  const full = Math.floor(window * net / 100), automatic = Math.min(full, limit);
  const requested = typeof compactTarget === "string" ? Math.floor(window * parseInt(compactTarget, 10) / 100) : compactTarget ?? compactAt ?? full;
  const minimum = Math.min(automatic, MIN_COMPACT_AT);
  const threshold = Math.max(minimum, Math.min(limit, compactAt === undefined ? requested : Math.min(requested, automatic)));
  const invitation = Math.min(threshold - 1, Math.floor(threshold * invite / net));
  const compactReason = requested < threshold ? "Raised to leave room for the system prompt." : requested === threshold ? undefined
    : compactAt !== undefined && requested > automatic
    ? "Legacy token settings cannot exceed Automatic. Choose a new target to raise it."
    : limit < window - reserve ? "Capped by the provider’s input budget." : "Capped to leave room for the reply.";
  return { threshold, invitation, reserve, automatic, net, limit, compactReason };
}

export function resolveBudget(model: Model<Api>, limits: ContextLimits | undefined, selection: BudgetChoices,
  policy: Percentages | undefined, reserveTokens?: number): ContextBudget {
  const { windowChoice, compactTarget, compactAt } = selection;
  const defaultWindow = model.contextWindow;
  const maximum = limits?.maximum ?? defaultWindow;
  const requested = windowChoice === "max" ? maximum : windowChoice ?? defaultWindow;
  const window = Math.min(requested, maximum, policy?.windowCap ?? Infinity);
  const windowReason = window < Math.min(requested, maximum) ? "Capped by OCTAVE_CONTEXT_WINDOW."
    : !limits?.maximum ? "No verified extended limit for this model and connection. The model default is the maximum."
    : requested > maximum ? "Capped by this model’s verified maximum." : undefined;
  const inputLimit = Math.min(limits?.maxInput ?? window, Math.floor(window * (limits?.effectivePercent ?? 100) / 100));
  const { threshold, automatic, net, limit, compactReason } = thresholds(window, { ...policy, windowChoice, compactTarget, compactAt, inputLimit }, reserveTokens);
  return { model: `${model.provider}/${model.id}`, defaultWindow, window, windowChoice, windowReason, maxWindow: limits?.maximum, source: limits?.source,
    enabled: Boolean(policy), net, limit, ...(policy ? { compactTarget: compactTarget ?? compactAt, automatic, compactAt: threshold, compactReason } : {}) };
}
