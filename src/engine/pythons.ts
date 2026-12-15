import type { Agent } from "@earendil-works/pi-agent-core";
import { AgentRunError } from "../agent-run.ts";
import { inspectPython, inspectPythonValue } from "../chat-python.ts";
import type { PythonValue, PythonValueRequest, PythonVariables } from "../chat-python.ts";
import type { PythonRuntime } from "../python-runtime.ts";

/** Instantané des variables d'un agent : vivant (relu à la demande) ou enregistré à la fermeture de son Python. */
export interface VariablesSnapshot extends PythonVariables { closed: boolean; at: string }

/**
 * Inspection des Python de la session pour les interfaces détachées. Chaque lecture est une cellule interne :
 * ni numérotée, ni tracée, ni journalisée. Les valeurs ne quittent le moteur que dans la réponse au client qui les demande.
 */
export class EnginePythons {
  private readonly live = new Map<string, { agent: Agent; runtime: PythonRuntime }>();
  private readonly closed = new Map<string, VariablesSnapshot>();
  private readonly now: () => Date;
  private readonly before?: () => Promise<void>;
  /** Une inspection à la fois : deux cellules dans le même Python se refuseraient l'une l'autre. */
  private chain: Promise<unknown> = Promise.resolve();

  /** `before` : ce qui doit finir avant toute cellule d'inspection, comme la sauvegarde de reprise du tour précédent. */
  constructor(now = () => new Date(), before?: () => Promise<void>) { this.now = now; this.before = before; }

  /** Se résout quand aucune inspection ne tourne plus : un tour attend ce moment avant de démarrer. */
  idle(): Promise<void> { return this.chain.then(() => {}, () => {}); }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => { await this.before?.(); return work(); }, async () => { await this.before?.(); return work(); });
    this.chain = run.catch(() => {});
    return run;
  }

  attach(agentId: string, agent: Agent, runtime: PythonRuntime): void {
    this.live.set(agentId, { agent, runtime });
    this.closed.delete(agentId);
  }

  /** Avant la fermeture d'un worker : son dernier aperçu reste consultable, sans détail. */
  async capture(agentId: string, agent: Agent, runtime: PythonRuntime, signal: AbortSignal): Promise<void> {
    try {
      // Le Python d'un worker n'a que ses propres cellules : rien à attendre ici.
      const snapshot = await inspectPython({ agent, runtime }, signal, { internal: true });
      this.closed.set(agentId, { ...snapshot, closed: true, at: this.now().toISOString() });
    } finally { this.live.delete(agentId); }
  }

  async list(agentId: string, signal: AbortSignal): Promise<VariablesSnapshot> {
    const target = this.target(agentId);
    if (!target) {
      const saved = this.closed.get(agentId);
      if (saved) return saved;
      throw new AgentRunError("Aucun Python connu pour cet agent.");
    }
    return this.queue(async () => ({ ...await inspectPython(target, signal, { internal: true }), closed: false, at: this.now().toISOString() }));
  }

  async detail(agentId: string, request: PythonValueRequest, signal: AbortSignal): Promise<PythonValue> {
    const target = this.target(agentId);
    if (!target) throw new AgentRunError(this.closed.has(agentId) ? "Python fermé : seul l’aperçu enregistré à la fermeture reste disponible." : "Aucun Python connu pour cet agent.");
    return this.queue(() => inspectPythonValue(target, request, signal, { internal: true }));
  }

  private target(agentId: string) {
    const target = this.live.get(agentId);
    if (target && !target.runtime.usable) { this.live.delete(agentId); return undefined; }
    return target;
  }
}
