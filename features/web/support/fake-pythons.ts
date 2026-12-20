// Python simulés pour la vue Variables : des lignes nom, type et aperçu par agent, lues sans kernel.
// Une fin de cellule pousse l'instantané aux seules pages qui suivent ce Python, comme le moteur réel.
import { AgentRunError } from "../../../src/agent-run.ts";
import type { PythonValue, PythonValueRequest, PythonVariable } from "../../../src/chat-python.ts";
import { EnginePythons } from "../../../src/engine/pythons.ts";
import type { VariablesSnapshot, VariablesWatch } from "../../../src/engine/pythons.ts";
import type { FakeEngine } from "./fake-engine.ts";

export class FakePythons extends EnginePythons {
  private readonly rows = new Map<string, PythonVariable[]>();
  private follower?: VariablesWatch;

  override watch(watch: VariablesWatch): void { this.follower = watch; }
  override idle(): Promise<void> { return Promise.resolve(); }

  override async list(agentId: string): Promise<VariablesSnapshot> {
    const rows = this.rows.get(agentId);
    if (!rows) throw new AgentRunError("No known Python kernel for this agent.");
    return this.snapshot(rows);
  }

  /** Détail sans enfants : la page montre le type, la taille et l'aperçu lus à cet instant. */
  override async detail(agentId: string, request: PythonValueRequest): Promise<PythonValue> {
    const row = this.rows.get(agentId)?.find(variable => variable.name === request.name);
    if (!row) throw new AgentRunError(`Variable inconnue : ${request.name}.`);
    return { ...request, type: row.type, preview: row.preview, total: 0, omitted: 0, next: null, children: [] };
  }

  /** Pose ou remplace des variables dans le Python d'un agent, dans l'ordre où elles arrivent. */
  set(agentId: string, variables: PythonVariable[]): void {
    const rows = this.rows.get(agentId) ?? [];
    for (const variable of variables) {
      const index = rows.findIndex(row => row.name === variable.name);
      if (index >= 0) rows[index] = { ...variable };
      else rows.push({ ...variable });
    }
    this.rows.set(agentId, rows);
  }

  /**
   * Fin d'une cellule de l'agent : l'instantané part aux pages abonnées. Le moteur ne lit rien tant qu'aucune page
   * ne suit ce Python ; la mise en place attend donc l'abonnement de la vue ouverte, borné à quelques secondes.
   */
  async cellEnded(agentId: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!this.follower?.wanted(agentId)) {
      if (Date.now() > deadline) throw new Error(`Aucune page ne suit le Python de ${agentId}.`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    this.follower.push(agentId, this.snapshot(this.rows.get(agentId) ?? []));
  }

  private snapshot(rows: PythonVariable[]): VariablesSnapshot {
    return { variables: rows.map(row => ({ ...row })), omitted: 0, closed: false, at: new Date().toISOString() };
  }
}

const fakes = new WeakMap<FakeEngine, FakePythons>();

/** Python simulés du faux moteur du scénario, branchés sur son hub au premier appel. */
export function pythonsOf(engine: FakeEngine): FakePythons {
  let pythons = fakes.get(engine);
  if (!pythons) {
    pythons = new FakePythons();
    engine.hub.bindPythons(pythons);
    fakes.set(engine, pythons);
  }
  return pythons;
}
