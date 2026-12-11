import { AgentRunError } from "./agent-run.ts";

export type SubagentPolicy = "enabled" | "disabled";

export function subagentPolicy(value: SubagentPolicy = "enabled"): SubagentPolicy {
  if (value !== "enabled" && value !== "disabled") throw new AgentRunError("subagents : enabled ou disabled requis.");
  return value;
}

export class SubagentsDisabledError extends AgentRunError {
  constructor(operation: string) { super(`Sous-agents désactivés (subagents=disabled) : ${operation} indisponible.`); }
}

/** Runs before dispatch, validation, model resolution or child admission. */
export function assertSubagentOperation(policy: SubagentPolicy, operation: unknown): void {
  if (policy === "disabled" && typeof operation === "string" &&
    (operation.startsWith("team.") || operation.startsWith("rlm.") || operation.startsWith("task.") && !["task.request", "task.finish"].includes(operation))) {
    throw new SubagentsDisabledError(operation);
  }
}
