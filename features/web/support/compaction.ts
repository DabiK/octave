// Compaction demandée depuis la page, côté faux moteur : la session retient la demande, et le prochain appel du modèle
// l'exécute en écrivant au journal ce que la vraie compaction y écrit (déclencheur et jauges, ou motif du refus).
import { AgentRunError } from "../../../src/agent-run.ts";
import { compact } from "./context-reading.ts";
import type { Gauge } from "./context-reading.ts";
import type { OctaveWorld } from "./world.ts";

/** Ce que donne la prochaine synthèse : un contexte réduit, ou un refus avec le motif du service de compaction. */
export type CompactionOutcome = { after: Gauge } | { refused: string };

/** Session qui accepte les demandes de compaction ; la synthèse se fait au dernier appel du modèle du tour suivant. */
export function acceptCompaction(world: OctaveWorld, outcome: CompactionOutcome): void {
  const requests: (string | undefined)[] = [];
  let pending = false;
  world.engine.bind({ compact(instructions?: string) { requests.push(instructions); pending = true; } });
  world.engine.beforeAnswer = () => {
    if (!pending) return;
    pending = false;
    if ("after" in outcome) { compact(world, outcome.after, "user", requests.at(-1) !== undefined); return; }
    world.engine.trace({ type: "compaction_refused", agentId: "main", reason: outcome.refused, trigger: "user", durationMs: 800, requestedOutputTokens: 4000 } as never);
  };
}

/** Session lancée avec `--compaction off` : elle refuse la demande, comme la vraie. */
export function withoutCompaction(world: OctaveWorld): void {
  world.engine.bind({ compact() { throw new AgentRunError("Compaction désactivée pour cette session."); } });
}
