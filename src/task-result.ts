import { arr, compile, obj, oneOf, str, unknown } from "@earendil-works/pi-schema";
import type { AgentTurnContext } from "@earendil-works/pi-agent-core";
import { MAX_CELL_CHARS } from "./python-runtime.ts";
import { AgentRunError } from "./agent-run.ts";

export interface TaskResult {
  status: "done" | "partial" | "blocked";
  artifact: unknown;
  checks: string[];
  remaining: string[];
}
const envelope = compile(obj({ status: oneOf(["done", "partial", "blocked"]), artifact: unknown(), checks: arr(str()), remaining: arr(str()) }));

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
}

/** Protocol and lifecycle only. No interpretation of the declared checks/artifact. */
export class TaskCompletion {
  private pending?: TaskResult;
  private accepted?: TaskResult;
  private failure?: string;

  /** Called by the session only between settled requests. */
  reset(): void {
    this.pending = undefined;
    this.accepted = undefined;
    this.failure = undefined;
  }

  submit(data: Record<string, unknown>, activeCellId?: string, deferFinish?: () => { unread: number; reminder: boolean } | undefined) {
    if (!activeCellId || data.cell !== activeCellId) throw new AgentRunError("task.finish doit provenir de la cellule active.");
    if (this.pending || this.accepted) throw new AgentRunError("task.finish déjà demandé pour ce run.");
    if (!envelope.check(data.result)) throw new AgentRunError("task.finish : status done|partial|blocked, artifact JSON, checks et remaining listes de textes requis.");
    const serialized = JSON.stringify(data.result);
    if (serialized.length > MAX_CELL_CHARS) throw new AgentRunError("Résultat task.finish trop volumineux ; utiliser des références.");
    const copy: TaskResult = JSON.parse(serialized);
    const deferred = deferFinish?.();
    if (deferred) return { pending: false, unread: deferred.unread, message: deferred.unread
      ? "Consulte les messages avec await team.messages(unread=True), puis remets ton résultat."
      : "Point de contrôle demandé. Examine le rappel au prochain appel, puis remets ton résultat." };
    freeze(copy);
    this.pending = copy;
    return { pending: true };
  }

  finishTurn(turn: AgentTurnContext, signal?: AbortSignal): { action: "end" } | undefined {
    if (!this.pending) return;
    const candidate = this.pending;
    this.pending = undefined;
    // The entire tool batch must settle successfully. A later cell error wins.
    if (signal?.aborted || ["error", "aborted", "length"].includes(turn.message.stopReason) || turn.toolResults.some(r => r.isError)) {
      this.failure = "Remise interrompue ou erreur dans le lot après task.finish ; aucun résultat final transféré.";
    } else this.accepted = candidate;
    return { action: "end" };
  }

  get result(): TaskResult | undefined { return this.accepted; }
  assertSuccess(): void { if (this.failure) throw new AgentRunError(this.failure); }
}

export const TASK_INSTRUCTIONS = `Remise : await task.finish(dict(status='done', artifact=donnees_ou_references, checks=['vérifications réellement effectuées'], remaining=[])). Les statuts partial et blocked sont aussi terminaux : précise les lacunes/contradictions dans remaining et conserve le travail utile dans artifact. L'hôte contrôle seulement le format et le transfert, jamais la justesse métier. Une remise acceptée est copiée à l'appel ; la fin intervient après réussite de toute la cellule et du lot d'outils, sans réponse assistant supplémentaire. N'imprime pas tout l'artifact pour le recopier. Pour du code complet, utilise artifact={'source': texte_complet} ; pour un texte, artifact={'answer': texte}.`;
