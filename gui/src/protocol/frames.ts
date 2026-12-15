// Trames du protocole moteur v1 (docs/protocole-moteur.md), vues du client web.
// Tout ce qui arrive du socket est validé ici : une trame inconnue ou mal formée rend `undefined` et le client l'ignore.

export const ENGINE_PROTOCOL = 1;
export const SCHEMA_VERSION = 1;

export type Activity = "idle" | "turn" | "closed";
export type Fields = Record<string, unknown>;

export interface JournalEvent {
  seq: number;
  at: string;
  turnId: string | null;
  type: string;
  agentId?: string;
  data: Fields;
}

export interface TaskResult {
  status: string;
  artifact: unknown;
  checks: string[];
  remaining: string[];
}

export type UserEvent =
  | { type: "question"; id: string; text: string; options: string[] }
  | { type: "notification"; text: string }
  | { type: "answered" | "expired"; id: string };

export type Frame =
  | { type: "hello"; protocol: number; schemaVersion: number; sessionId: string; model: string; activity: Activity }
  | { type: "event"; event: JournalEvent }
  | { type: "live"; seq: number }
  | { type: "ack"; id: string; ok: boolean; reason?: string }
  | { type: "error"; reason: string }
  | { type: "result"; turnId: string; ok: true; text: string; task?: TaskResult }
  | { type: "result"; turnId: string; ok: false; reason: string }
  | { type: "agent"; agentId: string; event: Fields & { type: string } }
  | { type: "user"; event: UserEvent }
  | { type: "trace"; event: Fields & { type: string } }
  | { type: "closing"; reason: string };

export type Command =
  | { type: "send" | "steer"; id: string; text: string }
  | { type: "interrupt"; id: string }
  | { type: "answer"; id: string; question: string; text: string };

export const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string";
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function task(value: unknown): TaskResult | undefined {
  if (!isFields(value) || !text(value.status)) return;
  return { status: value.status, artifact: value.artifact, checks: texts(value.checks) ? value.checks : [], remaining: texts(value.remaining) ? value.remaining : [] };
}

function userEvent(value: unknown): UserEvent | undefined {
  if (!isFields(value)) return;
  if (value.type === "notification" && text(value.text)) return { type: "notification", text: value.text };
  if (value.type === "question" && text(value.id) && text(value.text))
    return { type: "question", id: value.id, text: value.text, options: texts(value.options) ? value.options : [] };
  if ((value.type === "answered" || value.type === "expired") && text(value.id)) return { type: value.type, id: value.id };
}

/** Rend la trame si elle est d'un type connu et bien formée, `undefined` sinon. Ne lève jamais. */
export function parseFrame(raw: string): Frame | undefined {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return; }
  if (!isFields(value)) return;
  switch (value.type) {
    case "hello":
      if (!text(value.sessionId) || !text(value.model) || typeof value.protocol !== "number" || typeof value.schemaVersion !== "number") return;
      return { type: "hello", protocol: value.protocol, schemaVersion: value.schemaVersion, sessionId: value.sessionId, model: value.model,
        activity: value.activity === "turn" || value.activity === "closed" ? value.activity : "idle" };
    case "event": {
      const event = value.event;
      if (!isFields(event) || !count(event.seq) || event.seq < 1 || !text(event.type)) return;
      return { type: "event", event: { seq: event.seq, type: event.type, at: text(event.at) ? event.at : "",
        turnId: text(event.turnId) ? event.turnId : null, ...(text(event.agentId) ? { agentId: event.agentId } : {}),
        data: isFields(event.data) ? event.data : {} } };
    }
    case "live": return count(value.seq) ? { type: "live", seq: value.seq } : undefined;
    case "ack":
      if (!text(value.id) || typeof value.ok !== "boolean") return;
      return { type: "ack", id: value.id, ok: value.ok, ...(text(value.reason) ? { reason: value.reason } : {}) };
    case "error": return { type: "error", reason: text(value.reason) ? value.reason : "Erreur du moteur." };
    case "result": {
      if (!text(value.turnId)) return;
      if (value.ok === true && text(value.text)) {
        const remise = task(value.task);
        return { type: "result", turnId: value.turnId, ok: true, text: value.text, ...(remise ? { task: remise } : {}) };
      }
      if (value.ok === false) return { type: "result", turnId: value.turnId, ok: false, reason: text(value.reason) ? value.reason : "Échec de la requête." };
      return;
    }
    case "agent": {
      const event = value.event;
      if (!text(value.agentId) || !isFields(event) || !text(event.type)) return;
      return { type: "agent", agentId: value.agentId, event: event as Fields & { type: string } };
    }
    case "user": {
      const event = userEvent(value.event);
      return event ? { type: "user", event } : undefined;
    }
    case "trace": {
      const event = value.event;
      if (!isFields(event) || !text(event.type)) return;
      return { type: "trace", event: event as Fields & { type: string } };
    }
    case "closing": return { type: "closing", reason: text(value.reason) ? value.reason : "Arrêt du moteur." };
  }
}
