import { join } from "node:path";
import { AgentRunError } from "./agent-run.ts";
import { compactionPercentages } from "./compaction/service.ts";
import type { CompactionOptions, CompactMode } from "./compaction/service.ts";
import type { SubagentPolicy } from "./subagents.ts";

/** Options precede the positional request; its text is preserved verbatim. */
export function parseSubagentsArgs(input: string[]): { args: string[]; subagents: SubagentPolicy; subagentsExplicit?: true; maxDepth?: 1 | 2; resume?: { id?: string }; compaction?: CompactMode } {
  const args: string[] = [];
  let subagents: SubagentPolicy = "enabled", seen = false;
  let maxDepth: 1 | 2 | undefined;
  let resume: { id?: string } | undefined;
  let compaction: CompactMode | undefined;
  for (let i = 0; i < input.length; i++) {
    const arg = input[i]!;
    if (!arg.startsWith("--")) { args.push(...input.slice(i)); break; }
    if (arg === "--resume") {
      if (resume) throw new AgentRunError("Usage : --resume [identifiant] (une seule fois).");
      const id = input[i + 1];
      resume = id !== undefined && !id.startsWith("--") ? { id: input[++i] } : {};
      continue;
    }
    if (args[0] === "--serve" && (arg === "--port" || arg === "--allow-origin") && input[i + 1] && !input[i + 1]!.startsWith("--")) {
      args.push(arg, input[++i]!);
      continue;
    }
    if (arg === "--max-depth") {
      const value = input[++i];
      if (maxDepth || (value !== "1" && value !== "2")) throw new AgentRunError("Usage : --max-depth 1|2");
      maxDepth = value === "1" ? 1 : 2;
      continue;
    }
    if (arg === "--compaction") {
      const value = input[++i];
      if (compaction || (value !== "on" && value !== "off")) throw new AgentRunError("Usage : --compaction on|off (une seule fois).");
      compaction = value;
      continue;
    }
    if (arg !== "--subagents") { args.push(arg); continue; }
    const value = input[++i];
    if (seen || !["on", "off"].includes(value ?? "")) throw new AgentRunError("Usage : --subagents on|off (une seule fois, avant la demande).");
    subagents = value === "off" ? "disabled" : "enabled";
    seen = true;
  }
  return { args, subagents, ...(maxDepth ? { maxDepth } : {}), ...(resume ? { resume, ...(seen ? { subagentsExplicit: true } : {}) } : {}),
    ...(compaction ? { compaction } : {}) };
}

/** `compactAt` : seuil préféré du compactage automatique, en jetons ; la fenêtre du modèle le borne. */
export function interactiveCompaction(interactive: boolean, directory: string, mode: CompactMode, env: NodeJS.ProcessEnv, compactAt?: number): CompactionOptions | undefined {
  if (!interactive || mode === "off") return;
  const integer = (name: string) => {
    const raw = env[name]?.trim();
    if (raw === undefined) return;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) throw new AgentRunError(`${name} doit être un entier positif.`);
    return value;
  };
  try {
    const percentages = compactionPercentages({ invite: integer("OCTAVE_COMPACTION_INVITE"), net: integer("OCTAVE_COMPACTION_NET") });
    return { directory: join(directory, "compaction"), objective: "Poursuivre la conversation avec l’utilisateur et traiter ses demandes en cours.",
      useProviderUsage: true, percentages: { ...percentages, windowCap: integer("OCTAVE_CONTEXT_WINDOW"), ...(compactAt !== undefined ? { compactAt } : {}) } };
  } catch (error) { throw new AgentRunError((error as Error).message); }
}

export function parseServeArgs(args: string[]): { port?: number; allowedOrigins: string[] } {
  const allowedOrigins: string[] = [];
  let port: number | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i], value = args[i + 1];
    if (option === "--port" && port === undefined && value && /^\d+$/.test(value) && Number(value) <= 65535) {
      port = Number(value);
    } else if (option === "--allow-origin" && value) {
      const url = URL.parse(value);
      if (!url || url.origin === "null" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
        throw new AgentRunError("--allow-origin attend une origine, sans chemin ni paramètres.");
      }
      allowedOrigins.push(url.origin);
    } else throw new AgentRunError("Usage : --serve [--port N] [--allow-origin URL]…");
  }
  return { port, allowedOrigins };
}
