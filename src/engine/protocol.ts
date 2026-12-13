import type { UserEvent } from "../user-channel.ts";
import type { SessionEvent } from "../session-log.ts";
import type { ChatAgentEvent } from "../chat-ui.ts";
import type { ReplObserver } from "../repl-tool.ts";
import type { TaskResult } from "../task-result.ts";

export const ENGINE_PROTOCOL = 1;
export type EngineActivity = "idle" | "turn" | "closed";
export type EngineCommand = { type: "send" | "steer"; id: string; text: string } | { type: "interrupt"; id: string }
  | { type: "answer"; id: string; question: string; text: string };
export type EngineResult =
  | { type: "result"; turnId: string; ok: true; text: string; task?: TaskResult }
  | { type: "result"; turnId: string; ok: false; reason: string };

export type EngineLiveMessage =
  | { type: "agent"; agentId: string; event: ChatAgentEvent }
  | { type: "trace"; event: Parameters<ReplObserver>[0] };

export type EngineMessage =
  | { type: "user"; event: UserEvent }
  | { type: "hello"; protocol: 1; schemaVersion: 1; sessionId: string; model: string; activity: EngineActivity }
  | { type: "event"; event: SessionEvent }
  | { type: "live"; seq: number }
  | { type: "ack"; id: string; ok: true }
  | { type: "ack"; id: string; ok: false; reason: string }
  | { type: "error"; reason: string }
  | EngineLiveMessage
  | EngineResult
  | { type: "closing"; reason: string };

export function parseCommand(text: string): EngineCommand | Extract<EngineMessage, { ok: false; id: string } | { type: "error" }> {
  let value: Partial<EngineCommand> | null;
  try { value = JSON.parse(text); } catch { return { type: "error", reason: "JSON invalide." }; }
  if (typeof value?.id !== "string") return { type: "error", reason: "Identifiant de commande manquant ou invalide." };
  const { id } = value;
  if (value.type === "answer" && typeof value.question === "string" && typeof value.text === "string")
    return { type: "answer", id, question: value.question, text: value.text };
  if (value.type === "interrupt") return { type: "interrupt", id };
  if ((value.type === "send" || value.type === "steer") && typeof value.text === "string") return { type: value.type, id, text: value.text };
  return { type: "ack", id, ok: false, reason: "Commande inconnue ou invalide." };
}
