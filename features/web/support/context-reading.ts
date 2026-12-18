// Mesures du contexte données par le faux moteur : jauges du journal, compaction, et répartition que la page demande.
// Le moteur ne livre que des compteurs ; la page les met en forme.
import type { ContextBreakdown } from "../../../src/context-breakdown.ts";
import type { FakeEngine } from "./fake-engine.ts";
import type { OctaveWorld } from "./world.ts";

export interface Gauge { tokens: number; window: number; percent: number; source: "usage" | "estimate" }

/** Portions telles que le scénario les nomme, vers l'identifiant que le moteur publie. Un nom absent passe tel quel. */
const PART_IDS: Record<string, string> = {
  "invite système": "system", "définitions d'outils": "tools", "messages de l'utilisateur": "user", "réponses de l'assistant": "assistant",
  "raisonnement": "thinking", "appels d'outil": "tool_calls", "résultats d'outil": "tool_results", "résumé de compaction": "summary",
};

const gauges = new WeakMap<OctaveWorld, Gauge>();

export function gauge(tokens: number, window: number, source: Gauge["source"]): Gauge {
  return { tokens, window, percent: Math.round(tokens / window * 100), source };
}

/** Jauge d'un agent, écrite au journal avant l'ouverture, comme après un appel du modèle. Celle du principal est retenue pour la répartition. */
export function measure(world: OctaveWorld, value: Gauge, agentId = "main"): void {
  world.engine.trace({ type: "context_gauge", agentId, ...value } as never);
  if (agentId === "main") gauges.set(world, value);
}

/** Compaction terminée du principal : la jauge d'après vaut jusqu'au prochain appel du modèle. Sans mesure antérieure, la jauge d'avant est celle d'après. */
export function compact(world: OctaveWorld, after: Gauge, trigger: "net" | "user" = "net", instructions = false): void {
  const before = gauges.get(world) ?? after;
  world.engine.trace({ type: "compaction_finished", agentId: "main", durationMs: 1200, requestedOutputTokens: 4000, trigger, before, after, instructions } as never);
  gauges.set(world, after);
}

/** Branche la répartition du contexte : le total est la dernière jauge du principal, les portions viennent du tableau du scénario. */
export function bindBreakdown(world: OctaveWorld, rows: { portion: string; jetons: string; éléments: string }[]): void {
  const total = gauges.get(world);
  if (!total) throw new Error("Mesurez d'abord le contexte du principal.");
  const parts = rows.map(row => ({ id: PART_IDS[row.portion] ?? row.portion, tokens: Number(row.jetons), count: Number(row.éléments) }));
  const engine: FakeEngine = world.engine;
  engine.hub.bindContext(() => ({ ...total, parts, compaction: { enabled: true } }) as unknown as ContextBreakdown);
}
