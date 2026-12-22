import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contextSize, messageGroups } from "../src/compaction/context.ts";
import { outputBudget, planCompaction, summaryBudget, tokenDensity, visibleGroups } from "../src/compaction/planner.ts";
import { projectSummary } from "../src/compaction/summary-input.ts";

const limits = { contextWindow: 16000, ceiling: 8000, density: 1, interactive: true };
const user = (content: string): AgentMessage => ({ role: "user", content, timestamp: 1 });
function groups(messages: AgentMessage[], pinned?: AgentMessage) {
  return messageGroups(messages, message => ({ id: String(messages.indexOf(message)), digest: "0".repeat(64) }), message => message === pinned);
}

test("la coupe respecte les références cachées, la mission et les demandes aux deux extrémités", () => {
  const messages = ["objectif", "déjà résumé", "ancien", "mission", "x".repeat(4000)].map(user);
  const visible = visibleGroups(groups(messages, messages[3]), new Set(["1"]));
  const plan = planCompaction(messages, visible, 0, limits);
  assert.deepEqual(plan.candidates.map(group => group.id), ["g:2"]);
  assert.equal(plan.firstKeptEntryId, "4");
  assert.deepEqual(plan.requests.map(request => request.ref.id), ["0", "3", "4"]);
  assert.equal(plan.requests.at(-1)?.omitted, true);
  assert.equal(messages[4]?.content, "x".repeat(4000));
});

test("les appels et résultats restent inséparables quand une correction suit le dernier outil", () => {
  const messages: AgentMessage[] = [user("objectif"), user("ancien"), {
    role: "assistant", api: "openai-responses", provider: "openai", model: "test", timestamp: 1, stopReason: "toolUse",
    content: [{ type: "toolCall", id: "a", name: "python_repl", arguments: {} }],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  }];
  assert.throws(() => visibleGroups(groups(messages)), /incomplete_tool_batch/);
  messages.push({ role: "toolResult", toolCallId: "a", toolName: "python_repl", isError: false, timestamp: 1,
    content: [{ type: "text", text: "résultat".repeat(4000) }] });
  const overflow = planCompaction(messages, groups(messages), 2, { ...limits, recovery: true });
  assert.deepEqual(overflow.candidates.at(-1)?.sources.map(ref => ref.id), ["2", "3"]);
  messages.push(user("correction"));
  const plan = planCompaction(messages, groups(messages), 3, { ...limits, protectLatestTools: true });
  assert.equal(plan.firstKeptEntryId, "2");
  assert.deepEqual(plan.candidates.map(group => group.id), ["g:1"]);
});

test("un passage ne consomme que ses références et arrête la lecture au premier groupe qui dépasse", () => {
  const candidates = groups([user("un"), user("x".repeat(5000)), user("inutilisé")]);
  function* captured() {
    yield candidates[0]!;
    yield candidates[1]!;
    assert.fail("lecture après épuisement du budget");
  }
  const result = projectSummary(captured(), 100);
  assert.deepEqual(result.selectedRefs.map(ref => ref.id), ["0"]);
  assert.equal(result.conversation.length, 1);
  assert.equal(result.serialization.sourceSize.messages, 1);
  assert.equal(result.serialization.omittedToolOutputChars, 0);
});

test("la densité, la synthèse précédente et le plafond du modèle bornent le passage", () => {
  const options = { contextWindow: 16000, reserveTokens: 2000, summaryTokens: 1000 };
  assert.equal(tokenDensity(8000, undefined, { input: 500, estimated: 1000 }), 1);
  assert.equal(tokenDensity(8000, 16000, { input: 1500, estimated: 1000 }), 2);
  assert.equal(tokenDensity(8000, 16000, { input: 3000, estimated: 1000 }), 3);
  assert.equal(summaryBudget(options, 2, "ancien"), 5600 - contextSize("ancien").estimatedTokens);
  assert.equal(outputBudget(options, 15000), 500);
  assert.equal(outputBudget(options, 15000, 300), 300);
  assert.throws(() => outputBudget(options, 15001), /summary_input_over_budget/);
});
