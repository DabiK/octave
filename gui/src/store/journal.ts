// Une session passée relue depuis son journal, sans moteur : les mêmes événements que la relecture d'un moteur.
import type { Frame } from "../protocol/frames.ts";
import { initialState, reduce } from "./reducer.ts";
import type { AppState } from "./state.ts";

export function replayJournal(sessionId: string, model: string, events: unknown[]): AppState {
  const state = initialState();
  reduce(state, { type: "hello", protocol: 1, schemaVersion: 1, sessionId, model, activity: "closed" } as Frame);
  let seq = 0;
  for (const event of events) {
    if (typeof event !== "object" || event === null || (event as { sessionId?: unknown }).sessionId !== sessionId) continue;
    reduce(state, { type: "event", event } as Frame);
    const at = (event as { seq?: unknown }).seq;
    if (typeof at === "number") seq = Math.max(seq, at);
  }
  reduce(state, { type: "live", seq } as Frame);
  if (state.session) state.session.activity = "closed";
  return state;
}
