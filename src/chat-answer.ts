import type { TaskResult } from "./task-result.ts";

/** Use the host result, never infer a task envelope from arbitrary assistant JSON. */
export function renderChatAnswer(answer: string, result?: TaskResult): string {
  if (!result) return answer;
  const artifact = result.artifact;
  const body = artifact && typeof artifact === "object" && !Array.isArray(artifact)
    ? (artifact as Record<string, unknown>).answer ?? (artifact as Record<string, unknown>).source ?? artifact
    : artifact;
  return [`[${result.status}]`, typeof body === "string" ? body : JSON.stringify(body, null, 2),
    ...(result.checks.length ? [`Checks: ${result.checks.join(", ")}`] : []),
    ...(result.remaining.length ? [`Remaining: ${result.remaining.join(", ")}`] : [])].join("\n");
}
