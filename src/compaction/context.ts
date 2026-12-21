import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SourceRef } from "./archive.ts";

export interface MessageGroup { id: string; closed: boolean; sources: SourceRef[]; messages: AgentMessage[]; protected: boolean }
/** Assistant calls and ALL matching results are indivisible. No transcript repair. */
export function messageGroups(messages: AgentMessage[], reference: (message: AgentMessage) => SourceRef,
  keeps: (message: AgentMessage) => boolean = () => false): MessageGroup[] {
  const groups: MessageGroup[] = [];
  let firstUser = true;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    const members = [message];
    let closed = message.role !== "toolResult";
    if (message.role === "assistant") {
      const calls = message.content.filter(block => block.type === "toolCall");
      if (calls.length) {
        const expected = new Set(calls.map(call => call.id));
        closed = expected.size === calls.length;
        let count = 0;
        while (messages[i + 1]?.role === "toolResult") {
          const result = messages[++i]!;
          members.push(result);
          if (result.role !== "toolResult" || !expected.delete(result.toolCallId)) closed = false;
          count++;
        }
        closed = closed && count === calls.length && expected.size === 0;
      }
    }
    const protectedGroup = message.role === "system" || (message.role === "user" && firstUser) || members.some(keeps);
    if (message.role === "user") firstUser = false;
    const sources = members.map(reference);
    groups.push({ id: `g:${sources[0]!.id}`, closed, sources, messages: members, protected: protectedGroup });
  }
  return groups;
}
export function contextSize(messages: unknown) {
  const json = JSON.stringify(messages);
  return { messages: Array.isArray(messages) ? messages.length : null, bytes: Buffer.byteLength(json), utf16: json.length,
    estimatedTokens: Math.ceil(json.length / 4), estimation: "UTF-16 characters / 4; NOT tokenizer or provider usage" };
}
