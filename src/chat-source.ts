import { AgentRunError } from "./agent-run.ts";
import type { ContextBreakdown } from "./context-breakdown.ts";
import type { ProviderUsage } from "./provider-usage.ts";
import type { EventsOverview } from "./session-events.ts";
import type { AgentSession } from "./session.ts";

export type Coordination = ReturnType<AgentSession["coordination"]>;
export type Branch = ReturnType<AgentSession["branches"]>[number];
/** Au-delà, un diff ne se lit plus dans un terminal : la fin est coupée et l'écran le dit. */
const DIFF_CHARS = 262_144;

/**
 * Ce que le panneau lit de la session, qu'elle vive dans ce processus ou dans un moteur rattaché.
 * Toutes ces lectures sont possibles pendant un tour. Les textes arrivent déjà masqués.
 */
export interface ChatSource {
  context(): Promise<{ context: ContextBreakdown; usage?: ProviderUsage }>;
  lots(): Promise<{ coordination: Coordination; events?: EventsOverview }>;
  branches(): Promise<Branch[]>;
  diff(agentId: string): Promise<{ patch: string; truncated: boolean }>;
  settle(agentId: string, action: "merge" | "discard"): Promise<void>;
}

function masked<T>(value: T, mask: (text: string) => string): T {
  if (typeof value === "string") return mask(value) as T;
  if (Array.isArray(value)) return value.map(item => masked(item, mask)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [mask(key), masked(item, mask)])) as T;
  return value;
}

/** La session de ce processus. `usage` lit l'analytique du fournisseur, quand l'accès au modèle l'offre. */
export function sessionSource(session: AgentSession, signal: AbortSignal, mask: (text: string) => string = text => text,
  usage?: () => ProviderUsage | Promise<ProviderUsage>): ChatSource {
  return {
    async context() {
      // Une limite illisible ne cache pas le contexte, qui ne dépend pas du fournisseur.
      const read = await Promise.resolve(usage?.()).catch(() => undefined);
      return { context: session.context(), ...(read ? { usage: masked(read, mask) } : {}) };
    },
    async lots() { return { coordination: masked(session.coordination(), mask) }; },
    async branches() { return masked(session.branches(), mask); },
    async diff(agentId) {
      const patch = mask(await session.branchDiff(agentId, signal));
      return { patch: patch.slice(0, DIFF_CHARS), truncated: patch.length > DIFF_CHARS };
    },
    async settle(agentId, action) {
      if (session.closed) throw new AgentRunError("Session closed.");
      await session.settleBranch(agentId, action, signal);
    },
  };
}
