import { contentText } from "@earendil-works/pi-ai";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";

/** Le paquet Pi entoure la projection JSON d'Octave avec son prompt natif. */
export function summaryInput(context: TranscriptContext) {
  const last = context.messages.at(-1);
  assert.ok(last?.role === "user");
  const prompt = contentText(last.content);
  const match = /(?:<conversation>|# Conversation)\n\[User\]: (\{[^\n]+\})\n/.exec(prompt);
  assert.ok(match, "Archive absente du prompt Pi");
  return { ...JSON.parse(match[1]!), previousSummary: /<previous-summary>\n([\s\S]*?)\n<\/previous-summary>/.exec(prompt)?.[1] ?? null };
}
