// Une session passée relue depuis son journal, sans moteur : les mêmes événements que la relecture d'un moteur.
import type { Frame } from "../protocol/frames.ts";
import { initialState, reduce } from "./reducer.ts";
import type { AppState } from "./state.ts";

export function replayJournal(sessionId: string, model: string, events: unknown[]): AppState {
  const state = initialState();
  reduce(state, { type: "hello", protocol: 1, schemaVersion: 1, sessionId, model, activity: "closed" } as Frame);
  let seq = 0, last: string | undefined;
  for (const event of events) {
    if (typeof event !== "object" || event === null || (event as { sessionId?: unknown }).sessionId !== sessionId) continue;
    reduce(state, { type: "event", event } as Frame);
    const at = (event as { seq?: unknown }).seq;
    if (typeof at === "number") seq = Math.max(seq, at);
    const time = (event as { at?: unknown }).at;
    if (typeof time === "string") last = time;
  }
  // Un journal qui s'arrête en plein travail (moteur arrêté, fin tronquée) ne laisse rien « en cours » : rien ne reprendra.
  for (const cell of Object.values(state.cells)) if (cell.status === "running") { cell.status = "interrupted"; if (last) cell.endedAt = last; }
  for (const agent of Object.values(state.agents)) if (agent.status === "running") agent.status = agent.endedAt ? "done" : "cancelled";
  state.streaming = {};
  reduce(state, { type: "live", seq } as Frame);
  if (state.session) state.session.activity = "closed";
  return state;
}
