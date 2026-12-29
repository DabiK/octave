import { isAbsolute, join } from "node:path";
import { AgentRunError } from "./agent-run.ts";
import { compactionPercentages } from "./compaction/service.ts";
import type { CompactionOptions, CompactMode } from "./compaction/service.ts";
import type { SubagentPolicy } from "./subagents.ts";
import type { ModelRetryPolicy } from "./model-retry.ts";
import { DEFAULT_MODEL_RETRY, DEFAULT_PROVIDER_RETRY } from "./model-retry.ts";
import type { ProviderRetry } from "./model-retry.ts";
import { MAX_MODEL_RETRIES, MAX_MODEL_RETRY_WAIT } from "./preferences.ts";
import { EFFORT_LEVELS } from "./models.ts";
import { LIMITS } from "./session.ts";

const HERE_USAGE = "Usage: --resume id --here (only once). It continues in this folder a session saved in another one.";

/** Options precede the positional request; its text is preserved verbatim. */
export function parseSubagentsArgs(input: string[]): { args: string[]; subagents: SubagentPolicy; subagentsExplicit?: true; maxDepth?: 1 | 2; resume?: { id?: string; here?: true }; compaction?: CompactMode; modelRetries?: number; modelRetryMaxWait?: number;
  /** Modèle et effort choisis au lancement : ils passent avant PI_MODEL, la reprise et les préférences. */
  model?: string; effort?: (typeof EFFORT_LEVELS)[number] } {
  const args: string[] = [];
  let subagents: SubagentPolicy = "enabled", seen = false;
  let maxDepth: 1 | 2 | undefined;
  let resume: { id?: string; here?: true } | undefined, here = false;
  let compaction: CompactMode | undefined;
  const retry: { modelRetries?: number; modelRetryMaxWait?: number } = {};
  const choice: { model?: string; effort?: (typeof EFFORT_LEVELS)[number] } = {};
  for (let i = 0; i < input.length; i++) {
    const arg = input[i]!;
    if (!arg.startsWith("--")) { args.push(...input.slice(i)); break; }
    if (arg === "--resume") {
      if (resume) throw new AgentRunError("Usage: --resume [id] (only once).");
      const id = input[i + 1];
      resume = id !== undefined && !id.startsWith("--") ? { id: input[++i] } : {};
      continue;
    }
    if (arg === "--here") {
      if (here) throw new AgentRunError(HERE_USAGE);
      here = true;
      continue;
    }
    if (args[0] === "--serve" && (arg === "--port" || arg === "--allow-origin" || arg === "--widgets" || arg === "--bot") && input[i + 1] && !input[i + 1]!.startsWith("--")) {
      args.push(arg, input[++i]!);
      continue;
    }
    if (arg === "--max-depth") {
      const value = input[++i];
      if (maxDepth || (value !== "1" && value !== "2")) throw new AgentRunError("Usage: --max-depth 1|2");
      maxDepth = value === "1" ? 1 : 2;
      continue;
    }
    if (arg === "--compaction") {
      const value = input[++i];
      if (compaction || (value !== "on" && value !== "off")) throw new AgentRunError("Usage: --compaction on|off (only once).");
      compaction = value;
      continue;
    }
    if (arg === "--model-retries" || arg === "--model-retry-max-wait") {
      const key = arg === "--model-retries" ? "modelRetries" : "modelRetryMaxWait";
      if (retry[key] !== undefined) throw new AgentRunError(`Specify ${arg} only once.`);
      retry[key] = retryNumber(arg, input[++i], key);
      continue;
    }
    if (arg === "--model" || arg === "--effort") {
      const value = input[++i], effort = EFFORT_LEVELS.find(level => level === value);
      if (arg === "--model" ? choice.model !== undefined || !value?.trim() || value.startsWith("--") : choice.effort !== undefined || !effort)
        throw new AgentRunError(arg === "--model" ? "Usage: --model provider/model (only once)." : `Usage: --effort ${EFFORT_LEVELS.join("|")} (only once).`);
      if (arg === "--model") choice.model = value!.trim();
      else choice.effort = effort;
      continue;
    }
    if (arg !== "--subagents") { args.push(arg); continue; }
    const value = input[++i];
    if (seen || !["on", "off"].includes(value ?? "")) throw new AgentRunError("Usage: --subagents on|off (only once, before the request).");
    subagents = value === "off" ? "disabled" : "enabled";
    seen = true;
  }
  if (here) {
    if (!resume?.id) throw new AgentRunError(HERE_USAGE);
    resume.here = true;
  }
  return { args, subagents, ...(maxDepth ? { maxDepth } : {}), ...(resume ? { resume, ...(seen ? { subagentsExplicit: true } : {}) } : {}),
    ...(compaction ? { compaction } : {}), ...retry, ...choice };
}

function retryNumber(name: string, raw: string | undefined, key: "modelRetries" | "modelRetryMaxWait"): number {
  const [min, max] = key === "modelRetries" ? [0, MAX_MODEL_RETRIES] : [1, MAX_MODEL_RETRY_WAIT];
  const value = Number(raw);
  if (raw === undefined || !/^\d+$/.test(raw.trim()) || value < min || value > max) throw new AgentRunError(`${name} expects an integer from ${min} to ${max}.`);
  return value;
}

/**
 * Réglage des nouveaux essais : l'option de la ligne de commande, puis la variable d'environnement, puis la préférence, puis les valeurs de Pi.
 * `modelRetries` vaut pour chaque appel modèle (0 : aucun nouvel essai) ; `modelRetryMaxWait`, en secondes, borne l'attente entre deux essais
 * et celle demandée par le fournisseur. Les agents désactivent les essais internes du transport.
 */
export function modelRetrySettings(options: { modelRetries?: number; modelRetryMaxWait?: number }, env: NodeJS.ProcessEnv,
  preferences: { modelRetries?: number; modelRetryMaxWait?: number } = {}): { policy: ModelRetryPolicy; provider: ProviderRetry } {
  const fromEnv = (name: string, key: "modelRetries" | "modelRetryMaxWait") => env[name]?.trim() ? retryNumber(name, env[name], key) : undefined;
  const retries = options.modelRetries ?? fromEnv("OCTAVE_MODEL_RETRIES", "modelRetries") ?? preferences.modelRetries ?? DEFAULT_MODEL_RETRY.maxRetries;
  const wait = options.modelRetryMaxWait ?? fromEnv("OCTAVE_MODEL_RETRY_MAX_WAIT", "modelRetryMaxWait") ?? preferences.modelRetryMaxWait;
  const seconds = (name: string) => {
    const raw = env[name]?.trim();
    if (!raw) return;
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 86400) throw new AgentRunError(name + " expects an integer from 1 to 86400 seconds.");
    return Number(raw) * 1000;
  };
  const timeoutMs = seconds("OCTAVE_MODEL_TIMEOUT"), idleMs = seconds("OCTAVE_MODEL_IDLE_TIMEOUT");
  const maxDelayMs = wait === undefined ? undefined : wait * 1000;
  return {
    policy: { ...DEFAULT_MODEL_RETRY, ...(timeoutMs ? { timeoutMs } : {}), ...(idleMs ? { idleMs } : {}), enabled: retries > 0, maxRetries: retries, ...(maxDelayMs ? { maxAgentDelayMs: maxDelayMs } : {}) },
    provider: { maxRetries: retries === 0 ? 0 : fromEnv("OCTAVE_PROVIDER_RETRIES", "modelRetries") ?? DEFAULT_PROVIDER_RETRY.maxRetries,
      maxRetryDelayMs: maxDelayMs ?? DEFAULT_PROVIDER_RETRY.maxRetryDelayMs },
  };
}

/** Widgets de l'agent, pour un moteur seulement : `--widgets on` (passé par le lanceur de la GUI) les donne, `OCTAVE_WIDGETS` tranche s'il est posé. */
export function widgetsEnabled(serve: { widgets?: boolean } | undefined, env: NodeJS.ProcessEnv): boolean {
  if (!serve) return false;
  const value = env.OCTAVE_WIDGETS?.trim();
  if (value === "on" || value === "off") return value === "on";
  if (value) throw new AgentRunError("OCTAVE_WIDGETS expects on or off.");
  return serve.widgets === true;
}

function positiveInteger(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) throw new AgentRunError(`${name} must be a positive integer.`);
  return value;
}

/** Enfants lancés par demande et enfants simultanés, pour tout l'arbre d'agents. */
export function childLimits(env: NodeJS.ProcessEnv): { children: number; concurrent: number } {
  return { children: positiveInteger(env, "OCTAVE_MAX_CHILDREN") ?? LIMITS.children,
    concurrent: positiveInteger(env, "OCTAVE_MAX_CONCURRENT_CHILDREN") ?? LIMITS.concurrent };
}

/** `compactAt` : seuil préféré du compactage automatique, en jetons ; la fenêtre du modèle le borne. */
export function interactiveCompaction(interactive: boolean, directory: string, mode: CompactMode, env: NodeJS.ProcessEnv, compactAt?: number): CompactionOptions | undefined {
  if (!interactive || mode === "off") return;
  try {
    const percentages = compactionPercentages({ invite: positiveInteger(env, "OCTAVE_COMPACTION_INVITE"), net: positiveInteger(env, "OCTAVE_COMPACTION_NET") });
    return { directory: join(directory, "compaction"), objective: "Continue the conversation with the user and handle their outstanding requests.",
      useProviderUsage: true, percentages: { ...percentages, windowCap: positiveInteger(env, "OCTAVE_CONTEXT_WINDOW"), ...(compactAt !== undefined ? { compactAt } : {}) } };
  } catch (error) { throw new AgentRunError((error as Error).message); }
}

/** `stopWithStdin` : le moteur appartient au processus qui tient son entrée et s'arrête proprement quand elle se ferme. */
export function parseServeArgs(args: string[]): { port?: number; allowedOrigins: string[]; widgets?: boolean; stopWithStdin?: true; /** Dossier privé du bot persistant que ce moteur fait vivre. */ bot?: string } {
  const allowedOrigins: string[] = [];
  let port: number | undefined, widgets: boolean | undefined, stopWithStdin = false, bot: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i], value = args[i + 1];
    if (option === "--stop-with-stdin" && !stopWithStdin) { stopWithStdin = true; i--; }
    else if (option === "--port" && port === undefined && value && /^\d+$/.test(value) && Number(value) <= 65535) {
      port = Number(value);
    } else if (option === "--allow-origin" && value) {
      const url = URL.parse(value);
      if (!url || url.origin === "null" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
        throw new AgentRunError("--allow-origin expects an origin without a path or parameters.");
      }
      allowedOrigins.push(url.origin);
    } else if (option === "--widgets" && widgets === undefined && (value === "on" || value === "off")) {
      widgets = value === "on";
    } else if (option === "--bot" && bot === undefined && value && isAbsolute(value)) bot = value;
    else throw new AgentRunError("Usage: --serve [--port N] [--allow-origin URL]… [--widgets on|off] [--stop-with-stdin]");
  }
  return { port, allowedOrigins, ...(widgets !== undefined ? { widgets } : {}), ...(stopWithStdin ? { stopWithStdin } : {}), ...(bot ? { bot } : {}) };
}
