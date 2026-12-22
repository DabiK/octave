import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { MAX_CELL_CHARS } from "../python-runtime.ts";
import type { SourceRef } from "./archive.ts";
import { contextSize, type MessageGroup } from "./context.ts";

/** Only the summarizer projection is lossy. Active messages and archived records are untouched. */
/** Tout ce qu'une cellule peut montrer à l'agent : ce qu'il a lu arrive entier, sinon il le relit et le reperd. */
export const MAX_SUMMARY_TOOL_CHARS = MAX_CELL_CHARS;

export function summaryMessage(message: AgentMessage, ref: SourceRef, max = MAX_SUMMARY_TOOL_CHARS) {
  if (message.role === "toolResult") {
    const text = message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    const nonTextBlocksOmitted = message.content.filter(block => block.type !== "text").length;
    const common = { role: message.role, ref, toolCallId: message.toolCallId, toolName: message.toolName,
      isError: message.isError, originalChars: text.length, nonTextBlocksOmitted };
    if (text.length <= max) return { ...common, text, omittedChars: 0 };
    // UTF-16 budget, with surrogate pairs kept intact at both cut boundaries.
    let head = text.slice(0, max / 2);
    let tail = text.slice(-max / 2);
    if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
    if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
    return { ...common, head, tail, omittedChars: text.length - head.length - tail.length,
      omission: "Middle omitted from your input only. The agent may have read it: do not report it as missing. Say where to reread it if the task needs it." };
  }
  if (message.role === "assistant") {
    return { role: message.role, ref, content: message.content.flatMap(block => {
      if (block.type === "text") return [{ type: "text" as const, text: block.text }];
      return [];
    }), toolCalls: message.content.filter(block => block.type === "toolCall")
      .map(call => ({ id: call.id, name: call.name, arguments: call.arguments })) };
  }
  // User requests/constraints are never shortened by this serializer.
  return { role: message.role, ref, content: message.content };
}

/** Les groupes arrivent déjà masqués, du plus ancien au plus récent. Arrêter la lecture dès que le passage est rempli. */
export function projectSummary(groups: Iterable<MessageGroup>, budget: number) {
  let left = budget;
  const conversation: ReturnType<typeof summaryMessage>[][] = [];
  const sourceMessages: AgentMessage[] = [];
  const selectedRefs: SourceRef[] = [];
  for (const group of groups) {
    const project = (max?: number) => group.messages.map((message, i) => summaryMessage(message, group.sources[i]!, max));
    let rows = project();
    // Le contenu est encodé une seconde fois dans le message envoyé à Pi.
    let cost = contextSize(JSON.stringify(rows)).estimatedTokens;
    // Raccourcir les aperçus d'un gros lot si le passage est encore à moitié vide.
    for (let max = MAX_SUMMARY_TOOL_CHARS / 2; (!conversation.length || left > budget / 2) && cost > left && max >= 1024; max /= 2) {
      rows = project(max);
      cost = contextSize(JSON.stringify(rows)).estimatedTokens;
    }
    left -= cost;
    if (left < 0 && conversation.length) break;
    conversation.push(rows);
    selectedRefs.push(...group.sources);
    sourceMessages.push(...group.messages);
  }
  const serialization = { strategy: "tool-previews-v1", maxToolOutputChars: MAX_SUMMARY_TOOL_CHARS,
    sourceSize: contextSize(sourceMessages), projectedSize: contextSize(conversation),
    omittedToolOutputChars: conversation.flat().reduce((sum, row) => sum + ("omittedChars" in row ? row.omittedChars : 0), 0) };
  return { selectedRefs, conversation, serialization };
}
