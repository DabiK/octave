import type { Agent } from "@earendil-works/pi-agent-core";
import { AgentRunError } from "../agent-run.ts";
import { inspectPython, inspectPythonValue } from "../chat-python.ts";
import type { PythonValue, PythonValueRequest, PythonVariables } from "../chat-python.ts";
import type { PythonRuntime } from "../python-runtime.ts";

/** Instantané des variables d'un agent : vivant (relu à la demande) ou enregistré à la fermeture de son Python. */
export interface VariablesSnapshot extends PythonVariables { closed: boolean; at: string }
/** Qui suit un Python en direct : `wanted` se lit avant toute cellule, `push` reçoit l'instantané. */
export interface VariablesWatch { wanted(agentId: string): boolean; push(agentId: string, snapshot: VariablesSnapshot): void }

/**
 * Inspection des Python de la session pour les interfaces détachées. Chaque lecture est une cellule interne :
 * ni numérotée, ni tracée, ni journalisée. Les valeurs ne quittent le moteur que dans la réponse au client qui les demande.
 */
export class EnginePythons {
  private readonly live = new Map<string, { agent: Agent; runtime: PythonRuntime }>();
  private readonly closed = new Map<string, VariablesSnapshot>();
  private readonly now: () => Date;
  private readonly before?: () => Promise<void>;
  /** Une inspection à la fois par Python : deux cellules dans le même Python se refuseraient l'une l'autre. */
  private readonly chains = new Map<PythonRuntime, Promise<unknown>>();
  private watching?: VariablesWatch;

  /** `before` : ce qui doit finir avant toute cellule d'inspection, comme la sauvegarde de reprise du tour précédent. */
  constructor(now = () => new Date(), before?: () => Promise<void>) { this.now = now; this.before = before; }

  /** Se résout quand aucune inspection ne tourne plus : un tour attend ce moment avant de démarrer. */
  idle(): Promise<void> { return Promise.all([...this.chains.values()]).then(() => {}, () => {}); }

  /** `wait` : faux pour un instantané en direct, pris pendant un tour où aucune sauvegarde de reprise n'est en cours. */
  private queue<T>(runtime: PythonRuntime, work: () => Promise<T>, wait = true): Promise<T> {
    const start = async () => { if (wait) await this.before?.(); return work(); };
    // Une file par Python : la lecture d'un agent dont le Python est retenu ne retarde pas celle d'un autre.
    const run = (this.chains.get(runtime) ?? Promise.resolve()).then(start, start);
    const settled = run.catch(() => {});
    this.chains.set(runtime, settled);
    void settled.then(() => { if (this.chains.get(runtime) === settled) this.chains.delete(runtime); });
    return run;
  }

  /** Branche le suivi en direct. Sans lui, ou sans abonné, aucune cellule interne ne s'ajoute à un tour. */
  watch(watch: VariablesWatch): void { this.watching = watch; }

  attach(agentId: string, agent: Agent, runtime: PythonRuntime): void {
    this.live.set(agentId, { agent, runtime });
    this.closed.delete(agentId);
    // Seul un worker qui aboutit passe par `capture` : arrêté ou en échec, son fil resterait en mémoire toute la vie du moteur.
    void runtime.exited.then(() => { if (this.live.get(agentId)?.runtime === runtime) this.live.delete(agentId); });
    runtime.afterCell = signal => this.snapshotAfterCell(agentId, agent, runtime, signal);
  }

  /**
   * Appelé par `python_repl` à la fin de chaque cellule de l'agent, avant qu'il ne rende son résultat : le Python est libre
   * et le reste tant que cette promesse court. Un instantané au plus par cellule ; un échec ne rend rien.
   * Pas de délai propre : il ne s'imposerait qu'en interrompant la cellule interne, et l'interruption lève KeyboardInterrupt
   * dans une tâche de fond de l'agent qui retient le Python. La lecture est bornée par construction ; si le Python est
   * retenu, elle attend ce que l'appel suivant au modèle aurait attendu de toute façon (lecture du dossier courant).
   */
  private async snapshotAfterCell(agentId: string, agent: Agent, runtime: PythonRuntime, signal?: AbortSignal): Promise<void> {
    const watching = this.watching;
    if (!watching?.wanted(agentId) || signal?.aborted || this.live.get(agentId)?.runtime !== runtime) return;
    try {
      // Seul l'arrêt du tour (signal de l'outil) interrompt la lecture.
      const snapshot = await this.queue(runtime, () => inspectPython({ agent, runtime }, signal ?? new AbortController().signal, { internal: true, betweenCells: true }), false);
      watching.push(agentId, { ...snapshot, closed: false, at: this.now().toISOString() });
    } catch { /* La page garde l'instantané précédent. */ }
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
      throw new AgentRunError("No known Python kernel for this agent.");
    }
    return this.queue(target.runtime, async () => ({ ...await inspectPython(target, signal, { internal: true }), closed: false, at: this.now().toISOString() }));
  }

  async detail(agentId: string, request: PythonValueRequest, signal: AbortSignal): Promise<PythonValue> {
    const target = this.target(agentId);
    if (!target) throw new AgentRunError(this.closed.has(agentId) ? "Python kernel closed. Only the preview saved at shutdown is available." : "No known Python kernel for this agent.");
    return this.queue(target.runtime, () => inspectPythonValue(target, request, signal, { internal: true }));
  }

  private target(agentId: string) {
    const target = this.live.get(agentId);
    if (target && !target.runtime.usable) { this.live.delete(agentId); return undefined; }
    return target;
  }
}
