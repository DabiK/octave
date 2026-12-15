import assert from "node:assert/strict";
import test from "node:test";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";

const at = (seq: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
const event = (seq: number, type: string, agentId: string, data: Record<string, unknown> = {}) =>
  ({ type: "event", event: { schemaVersion: 1, sessionId: "s1", seq, at: at(seq), turnId: "s1:1", type, agentId, data } }) as unknown as Frame;
const excerpt = (text: string) => ({ text, truncated: false, redactedChars: text.length });

test("la page garde la conversation de chaque sous-agent à part du fil du principal", () => {
  const state = initialState();
  const frames: Frame[] = [
    { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "m", activity: "turn" } as unknown as Frame,
    event(1, "user_message", "main", { excerpt: excerpt("Analyse le dépôt") }),
    event(2, "worker_created", "child:1", { name: "analyste", parentAgentId: "main", kind: "spawn", depth: 1, objective: excerpt("Lire src/") }),
    event(3, "user_message", "child:1", { excerpt: excerpt("Lis src/ et résume") }),
    event(4, "tool_started", "child:1", { toolName: "python_repl", toolCallId: "t1", code: excerpt("print(1)") }),
    event(5, "tool_finished", "child:1", { toolCallId: "t1" }),
    event(6, "worker_created", "child:2", { name: "petit", parentAgentId: "child:1", kind: "spawn", depth: 2, objective: excerpt("Compter") }),
    event(7, "agent_settled", "child:2", { status: "done" }),
    event(8, "assistant_message", "child:1", { excerpt: excerpt("## Résumé\nTrois modules.") }),
    event(9, "agent_settled", "child:1", { status: "done" }),
  ];
  for (const frame of frames) reduce(state, frame);
  const worker = state.conversations["child:1"] ?? [];
  assert.deepEqual(worker.map(item => item.kind), ["user", "cell", "delegation", "handoff", "assistant"]);
  assert.equal(worker[0]?.kind === "user" && worker[0].text, "Lis src/ et résume");
  assert.equal(worker.at(-1)?.kind === "assistant" && worker.at(-1)!.kind === "assistant" ? (worker.at(-1) as { text: string }).text : "", "## Résumé\nTrois modules.");
  assert.deepEqual(state.thread.map(item => item.kind), ["user", "delegation", "handoff"], "le principal ne voit que sa délégation et la remise");
  assert.equal(state.cells[state.cellOrder[0]!]?.agentId, "child:1");
});
