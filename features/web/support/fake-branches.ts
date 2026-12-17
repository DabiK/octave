// Branches isolées simulées pour la vue Branches : diff Git, intégration et abandon, refus comme le moteur réel.
// Le journal reçoit ce que la session écrit pour une branche : admission du worker (`fork`), remise et fin s'il a terminé,
// puis `branch_settled` quand l'interface la règle. Deux branches qui touchent le même fichier se heurtent :
// la seconde intégrée est refusée par un conflit et reste ouverte.
import { AgentRunError } from "../../../src/agent-run.ts";
import type { Branch, EngineBranches } from "../../../src/engine/protocol.ts";
import type { FakeEngine } from "./fake-engine.ts";

interface BranchPlan { name: string; running: boolean; patch: string; files: string[] }
interface FakeBranch extends BranchPlan { id: string }

export class FakeBranches implements EngineBranches {
  private readonly engine: FakeEngine;
  private readonly planned: BranchPlan[] = [];
  private readonly open: FakeBranch[] = [];
  private readonly merged = new Set<string>();
  private count = 0;

  constructor(engine: FakeEngine) { this.engine = engine; }

  /** Branche qu'un worker lancé avec `workspace="isolated"` ouvrira au prochain tour ; `files` sont les chemins que son diff touche. */
  plan(branch: BranchPlan): void { this.planned.push(branch); }

  /**
   * Pendant le tour : le principal lance ses branches. Chacune est admise comme un `task.fork` ; celle qui a terminé
   * remet son travail puis se ferme, sa copie restant ouverte jusqu'à son intégration ou son abandon.
   */
  launch(): void {
    for (const plan of this.planned.splice(0)) {
      const id = `child:${++this.count}`;
      this.engine.trace({ type: "child_admitted", agentId: id, parentAgentId: "main", depth: 1, name: plan.name, kind: "fork", base: "tip",
        model: "openai/gpt-essai", objective: `Branche ${plan.name}`, access: {} } as never);
      if (!plan.running) {
        this.engine.trace({ type: "task_finished", agentId: id, result: { status: "done", artifact: { value: 1 }, checks: [], remaining: [] } } as never);
        this.engine.trace({ type: "agent_settled", agentId: id, durationMs: 0, status: "done", resultStatus: "done" } as never);
      }
      this.open.push({ id, ...plan });
    }
  }

  branches(): Branch[] {
    return this.open.map(({ id, name, running }) => ({ id, name, running, status: running ? "running" : "done" }) as Branch);
  }

  async branchDiff(id: string): Promise<string> { return this.find(id).patch; }

  async settleBranch(id: string, action: "merge" | "discard"): Promise<void> {
    const branch = this.find(id);
    if (branch.running) throw new AgentRunError("La branche travaille encore : attendez sa remise.");
    if (action === "merge") {
      if (branch.files.some(file => this.merged.has(file))) throw new AgentRunError("Conflit de fusion : vérifiez les fichiers du parent. La branche reste disponible.");
      for (const file of branch.files) this.merged.add(file);
    }
    this.open.splice(this.open.indexOf(branch), 1);
    this.engine.trace({ type: "branch_settled", agentId: id, action, source: "interface" } as never);
  }

  private find(id: string): FakeBranch {
    const branch = this.open.find(item => item.id === id);
    if (!branch) throw new AgentRunError("Branche isolée indisponible.");
    return branch;
  }
}

/** Diff Git d'une branche qui ajoute une ligne à chacun des fichiers donnés. */
export function lineAddedPatch(branch: string, files: string[]): string {
  return files.map(file => [`diff --git a/${file} b/${file}`, "index 1..2 100644", `--- a/${file}`, `+++ b/${file}`, "@@ -1 +1,2 @@", " départ",
    `+ligne de ${branch}`].join("\n")).join("\n") + "\n";
}

const fakes = new WeakMap<FakeEngine, FakeBranches>();

/** Branches simulées du faux moteur du scénario, branchées sur son hub au premier appel. */
export function branchesOf(engine: FakeEngine): FakeBranches {
  let branches = fakes.get(engine);
  if (!branches) {
    branches = new FakeBranches(engine);
    engine.hub.bindBranches(branches);
    fakes.set(engine, branches);
  }
  return branches;
}
