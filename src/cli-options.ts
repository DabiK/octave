import { AgentRunError } from "./agent-run.ts";
import type { SubagentPolicy } from "./subagents.ts";

/** Options precede the positional request; its text is preserved verbatim. */
export function parseSubagentsArgs(input: string[]): { args: string[]; subagents: SubagentPolicy } {
  const args: string[] = [];
  let subagents: SubagentPolicy = "enabled", seen = false;
  for (let i = 0; i < input.length; i++) {
    const arg = input[i]!;
    if (!arg.startsWith("--")) { args.push(...input.slice(i)); break; }
    if (arg !== "--subagents") { args.push(arg); continue; }
    const value = input[++i];
    if (seen || !["on", "off"].includes(value ?? "")) throw new AgentRunError("Usage : --subagents on|off (une seule fois, avant la demande).");
    subagents = value === "off" ? "disabled" : "enabled";
    seen = true;
  }
  return { args, subagents };
}
