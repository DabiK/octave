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

test("la remise d'un worker conserve le résultat structuré et le direct complète un journal tronqué", () => {
  const state = initialState();
  const result = { status: "partial", artifact: { answer: "**Deux**", count: 2 }, checks: ["pytest"], remaining: ["docs"] };
  for (const id of ["a", "b"]) {
    reduce(state, event(state.lastSeq + 1, "worker_created", id, { name: "audit" }));
    reduce(state, event(state.lastSeq + 1, "task_finished", id, { status: "partial",
      result: id === "a" ? excerpt(JSON.stringify(result)) : { text: "{", truncated: true } }));
  }
  assert.deepEqual(state.agents.a?.artifact, result.artifact);
  assert.equal(state.agents.b?.artifact, undefined);
  reduce(state, { type: "trace", event: { type: "task_finished", agentId: "b", result } });
  assert.deepEqual(state.agents.b?.artifact, result.artifact);
  assert.deepEqual(state.agents.b?.remaining, ["docs"]);
  assert.equal(state.agents.b?.status, "running");
  reduce(state, event(5, "agent_settled", "b", { status: "done", resultStatus: "partial" }));
  assert.equal(state.agents.b?.status, "done");
  assert.equal(state.agents.b?.resultStatus, "partial");
});

test("les remises en direct appliquent le même masquage de champs que le journal", () => {
  const state = initialState();
  reduce(state, event(1, "worker_created", "a", { name: "audit" }));
  reduce(state, { type: "trace", event: { type: "task_finished", agentId: "a", result: {
    status: "done", artifact: { answer: "ok", token: "example", nested: [{ type: "thinking" }, { password: "example" }] },
    checks: [], remaining: [],
  } } });
  assert.deepEqual(state.agents.a?.artifact, { answer: "ok", token: "[REDACTED]", nested: [{ password: "[REDACTED]" }] });
});

test("la relecture ne réaffiche pas la capsule de fin et distingue le résultat tronqué d'une interruption", () => {
  const state = initialState();
  state.replaying = true;
  reduce(state, event(1, "worker_created", "a", { name: "audit" }));
  reduce(state, event(2, "task_finished", "a", { status: "blocked", result: { text: "{", truncated: true } }));
  reduce(state, event(3, "agent_settled", "a", { status: "done", resultStatus: "blocked" }));
  assert.equal(state.agents.a?.resultUnavailable, true);
  assert.equal(state.agents.a?.resultStatus, "blocked");
  assert.equal(state.lastSettledAgent, undefined);
  reduce(state, { type: "live", seq: 3 });
  reduce(state, event(4, "worker_created", "b", { name: "audit" }));
  reduce(state, event(5, "task_finished", "b", { result: excerpt("null") }));
  reduce(state, event(6, "agent_settled", "b", { status: "cancelled" }));
  assert.equal(state.agents.b?.artifact, undefined);
  assert.equal(state.agents.b?.status, "cancelled");
  assert.equal(state.lastSettledAgent, "b");
});

test("une relance sur le même worker garde la première remise dans le fil et remplace le résultat courant", () => {
  const state = initialState();
  const id = "child:1";
  const first = { status: "done", artifact: "A", checks: ["test A"], remaining: [] };
  reduce(state, event(1, "worker_created", id, { name: "lecture" }));
  reduce(state, event(2, "task_finished", id, { status: "done", result: excerpt(JSON.stringify(first)) }));
  assert.equal(state.agents[id]?.endedAt, at(2));
  reduce(state, event(3, "user_message", id, { excerpt: excerpt("Seconde mission") }));
  assert.equal(state.agents[id]?.artifact, undefined);
  assert.equal(state.agents[id]?.endedAt, undefined);
  assert.equal(state.agents[id]?.resultStatus, undefined);
  assert.equal(state.lastSettledAgent, undefined);
  assert.deepEqual(state.conversations[id]?.map(item => item.kind), ["agent-result", "user"]);
  reduce(state, event(4, "task_finished", id, { status: "partial", result: { text: "{", truncated: true } }));
  reduce(state, { type: "trace", event: { type: "task_finished", agentId: id,
    result: { status: "partial", artifact: "B", checks: [], remaining: ["suite"] } } });
  assert.equal(state.agents[id]?.artifact, "B");
  assert.deepEqual(state.agents[id]?.checks, []);
  const previous = state.conversations[id]?.[0];
  assert.equal(previous?.kind === "agent-result" && previous.agent.artifact, "A");
});

test("un rappel après une réponse libre réactive le worker sans nouvelle consigne", () => {
  const state = initialState();
  reduce(state, event(1, "worker_created", "a", { name: "audit" }));
  reduce(state, event(2, "assistant_message", "a", { excerpt: excerpt("Lecture"), stopReason: "stop" }));
  assert.equal(state.agents.a?.endedAt, at(2));
  reduce(state, event(3, "model_started", "a"));
  assert.equal(state.agents.a?.endedAt, undefined);
  assert.equal(state.lastSettledAgent, undefined);
  reduce(state, event(4, "assistant_message", "a", { excerpt: excerpt("Fin"), stopReason: "stop" }));
  assert.equal(state.agents.a?.endedAt, at(4));
});
