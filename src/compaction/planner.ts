import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contextSize, type MessageGroup } from "./context.ts";

/** Comparer le dernier préfixe mesuré à son estimation. Un dépassement remplit au moins la fenêtre. */
export function tokenDensity(estimated: number, overflowWindow?: number, measured?: { input: number; estimated: number }) {
  return Math.max(1, measured ? measured.input / measured.estimated : 1, overflowWindow ? overflowWindow / estimated : 1);
}

export function visibleGroups(groups: MessageGroup[], hidden?: ReadonlySet<string>) {
  if (groups.some(group => !group.closed)) throw new Error("incomplete_tool_batch");
  return groups.filter(group => !group.sources.every(ref => hidden?.has(ref.id)));
}

interface Limits {
  contextWindow: number;
  ceiling: number;
  density: number;
  interactive: boolean;
  recovery?: boolean;
  protectLatestTools?: boolean;
}

/** Décider sur des groupes entiers, sans lire l'archive ni appeler le modèle. */
export function planCompaction(messages: AgentMessage[], visible: MessageGroup[], piCut: number, limits: Limits) {
  const { ceiling, contextWindow, density, interactive, recovery, protectLatestTools } = limits;
  const latestUser = messages.findLast(message => message.role === "user");
  const current = (group: MessageGroup) => latestUser !== undefined && group.messages.includes(latestUser);
  const pinned = (group: MessageGroup) => group.protected || current(group);
  const size = (groups: MessageGroup[]) => contextSize(groups.flatMap(group => group.messages)).estimatedTokens;
  const last = Math.max(0, visible.length - 1);

  // Pi peut garder à lui seul un lot qui remplit la fenêtre ou ne laisser aucun passé à résumer.
  let suffix = piCut;
  if (visible.slice(0, suffix).every(pinned)) suffix = last;
  if (size(visible.filter((group, i) => i >= suffix || pinned(group))) >= ceiling) suffix = last;

  const protectedGroups = visible.filter(pinned);
  if (protectLatestTools) {
    // Une correction peut suivre des images qui attendent encore leur premier envoi.
    const tools = visible.findLastIndex(group => group.messages.some(message => message.role === "toolResult"));
    if (tools >= 0) suffix = Math.min(suffix, tools);
  } else if (messages.at(-1)?.role === "toolResult" && (recovery ||
    Math.ceil(size([...protectedGroups, visible.at(-1)!]) * density) >= (interactive ? ceiling : contextWindow))) {
    suffix = visible.length;
  }
  const candidates = visible.slice(0, suffix).filter(group => !pinned(group));
  if (!candidates.length) throw new Error("no_compactable_groups");

  // Les demandes protégées restent intégrales dans le contexte, même si la synthèse ne reçoit que leur référence.
  const requests = protectedGroups.flatMap(group => group.messages.flatMap((message, index) => {
    if (message.role !== "user") return [];
    const ref = group.sources[index]!;
    return [contextSize(message).estimatedTokens > Math.min(2048, contextWindow / 20)
      ? { ref, omitted: true } : { ref, content: message.content }];
  }));
  // Frontière du suffixe pour Pi. Seules les sources effectivement projetées seront masquées.
  const firstKept = visible[suffix] ?? visible.find(current);
  if (!firstKept) throw new Error("compaction_failed");
  return { candidates, requests, firstKeptEntryId: firstKept.sources[0]!.id };
}

interface Budget {
  contextWindow: number;
  summaryTokens: number;
  reserveTokens: number;
}

/** Garder la place pour la réponse et son raisonnement, en tenant compte de la passation précédente. */
export function summaryBudget({ contextWindow, summaryTokens }: Budget, density: number, previousSummary?: string) {
  const room = Math.max(contextWindow / 2, Math.min(contextWindow * 0.7, contextWindow - 2 * summaryTokens));
  return room / density - contextSize(previousSummary ?? "").estimatedTokens;
}

export function outputBudget({ contextWindow, reserveTokens, summaryTokens }: Budget, input: number, modelLimit = Infinity) {
  const room = contextWindow - input;
  if (room < Math.min(4096, reserveTokens, summaryTokens)) throw new Error("summary_input_over_budget");
  return Math.min(summaryTokens, Math.ceil(room / 2), modelLimit);
}
