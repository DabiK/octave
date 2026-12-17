// Branches isolées simulées pour la vue Branches : diff Git, intégration et abandon, refus comme le moteur réel.
// Deux branches qui touchent le même fichier se heurtent : la seconde intégrée est refusée par un conflit et reste ouverte.
import { AgentRunError } from "../../../src/agent-run.ts";
import type { Branch, EngineBranches } from "../../../src/engine/protocol.ts";
import type { FakeEngine } from "./fake-engine.ts";

interface FakeBranch { id: string; name: string; running: boolean; patch: string; files: string[] }

export class FakeBranches implements EngineBranches {
  private readonly open: FakeBranch[] = [];
  private readonly merged = new Set<string>();
  private count = 0;

  /** Branche d'un worker lancé avec `workspace="isolated"` ; `files` sont les chemins que son diff touche. */
  add(branch: { name: string; running: boolean; patch: string; files: string[] }): void {
    this.open.push({ id: `child:${++this.count}`, ...branch });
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
    branches = new FakeBranches();
    engine.hub.bindBranches(branches);
    fakes.set(engine, branches);
  }
  return branches;
}
