import { AgentRunError } from "./agent-run.ts";
import type { Worker } from "./worker.ts";

interface Selection {
  selected: Worker[];
  corrected: () => boolean;
}

/** Un seul ensemble d'écouteurs par demande, sans sondage ni nouvel appel au modèle. */
export class TurnEvents {
  private readonly listeners = new Set<() => void>();

  get size() { return this.listeners.size; }
  wake() { for (const notify of this.listeners) notify(); }

  /**
   * Le tour tenu relit toutes ses sources au premier signal. Une cellule en attente de workers
   * continue d'attendre leurs promesses, sauf si une correction doit d'abord être lue par le modèle.
   */
  wait(signal: AbortSignal, timeoutMs?: number, selection?: Selection): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(), timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.listeners.delete(notify);
      };
      const finish = () => { cleanup(); resolve(); };
      const fail = (error: unknown) => { cleanup(); reject(error); };
      const abort = () => selection ? fail(new AgentRunError("Interrupted while waiting for child agents.")) : finish();
      const notify = () => {
        if (!selection) return finish();
        const running = selection.selected.filter(worker => worker.status === "running").map(worker => worker.name);
        if (!running.length || !selection.corrected()) return;
        fail(new AgentRunError(`Wait interrupted by a correction to your request. You will read it after the current batch of cells. Workers still running: ${running.join(", ")}. Apply the correction, then resume with task.wait(name).`));
      };
      signal.addEventListener("abort", abort, { once: true });
      this.listeners.add(notify);
      if (selection) {
        void Promise.all(selection.selected.map(worker => worker.wait())).then(finish, fail);
        notify();
      }
    });
  }
}
