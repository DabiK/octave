import type { AgentMessage } from "@earendil-works/pi-agent-core";

/** Portions du contexte d'un agent, dans l'ordre où les interfaces les montrent. */
export const CONTEXT_PARTS = ["system", "tools", "user", "assistant", "thinking", "tool_calls", "tool_results", "summary"] as const;
export type ContextPartId = (typeof CONTEXT_PARTS)[number];
export interface ContextPart { id: ContextPartId; tokens: number; count: number }
/** Ce qu'un agent envoie au modèle, en compteurs seulement : jamais un texte de l'invite, d'un message ou d'une sortie. */
export interface ContextBreakdown {
  /** Total : usage du fournisseur quand `source` vaut `usage`, estimation sinon. */
  tokens: number;
  window: number;
  percent: number;
  source: "usage" | "estimate";
  /** Toujours estimées (unités UTF-16 du JSON ÷ 4, comme la compaction) : leur somme peut différer du total mesuré. */
  parts: ContextPart[];
  compaction: { enabled: boolean; compactAt?: number; compacted?: number };
}

const size = (value: unknown) => value === undefined ? 0 : JSON.stringify(value).length;

/**
 * Répartit des messages Pi par portion. `added` désigne les messages que la compaction ajoute à sa projection (synthèse, état Python).
 * L'enveloppe d'un message (rôle, usage, horodatage) va à sa portion principale. Ce que l'hôte ajoute à chaque appel
 * (environnement, avis, images jointes) n'est pas dans l'historique : il n'est pas compté ici.
 */
export function contextParts(messages: readonly AgentMessage[], added: ReadonlySet<AgentMessage> = new Set()): ContextPart[] {
  const chars = Object.fromEntries(CONTEXT_PARTS.map(id => [id, 0])) as Record<ContextPartId, number>;
  const count = { ...chars };
  for (const message of messages) {
    // Un séparateur par message, comme dans le JSON du tableau.
    const total = size(message) + 1;
    if (added.has(message)) { chars.summary += total; count.summary++; continue; }
    if (message.role === "system") {
      const tools = message.toolsAdded?.length ? size(message.toolsAdded) : 0;
      chars.tools += tools; count.tools += message.toolsAdded?.length ?? 0;
      chars.system += total - tools; count.system++;
    } else if (message.role === "assistant") {
      let rest = total, text = 0, calls = 0, thoughts = 0;
      for (const block of message.content) {
        const length = size(block) + 1;
        if (block.type === "toolCall") { chars.tool_calls += length; rest -= length; calls++; }
        else if (block.type === "thinking") { chars.thinking += length; rest -= length; thoughts++; }
        else text++;
      }
      count.tool_calls += calls; count.thinking += thoughts;
      if (text) count.assistant++;
      chars[text || !(calls || thoughts) ? "assistant" : calls ? "tool_calls" : "thinking"] += rest;
    } else if (message.role === "toolResult") { chars.tool_results += total; count.tool_results++; }
    else { chars.user += total; count.user++; }
  }
  return CONTEXT_PARTS.map(id => ({ id, tokens: Math.ceil(chars[id] / 4), count: count[id] }));
}
