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

/** Cellules en échec d'un lot : identifiant et type d'exception, jamais le texte ni la trace (ils peuvent porter des données). */
function failedCells(turn: AgentTurnContext): string[] {
  return turn.toolResults.filter(result => result.isError).map(result => {
    const details = result.details as { id?: unknown; errorType?: unknown } | undefined;
    const id = typeof details?.id === "string" ? details.id : "a python_repl call";
    return typeof details?.errorType === "string" && details.errorType ? `${id} raised ${details.errorType}` : `${id} failed`;
  });
}

/** Protocol and lifecycle only. No interpretation of the declared checks/artifact. */
export class TaskCompletion {
  private pending?: TaskResult;
  private pendingCell?: string;
  private accepted?: TaskResult;
  private failure?: string;

  /** Called by the session only between settled requests. */
  reset(): void {
    this.pending = undefined;
    this.pendingCell = undefined;
    this.accepted = undefined;
    this.failure = undefined;
  }

  submit(data: Record<string, unknown>, activeCellId?: string, deferFinish?: () => { unread: number; reminder: boolean } | undefined) {
    if (!activeCellId || data.cell !== activeCellId) throw new AgentRunError("task.finish must originate from the active cell.");
    if (this.pending || this.accepted) throw new AgentRunError("task.finish already requested for this run.");
    if (!envelope.check(data.result)) throw new AgentRunError("task.finish requires a status of done, partial or blocked, a JSON artifact and lists of strings for checks and remaining.");
    const serialized = JSON.stringify(data.result);
    if (serialized.length > MAX_CELL_CHARS) throw new AgentRunError("task.finish result too large. Use references.");
    const copy: TaskResult = JSON.parse(serialized);
    const deferred = deferFinish?.();
    if (deferred) return { pending: false, unread: deferred.unread, message: deferred.unread
      ? "Read the messages with await team.messages(unread=True), then submit your result."
      : "Checkpoint requested. Review the reminder on the next call, then submit your result." };
    freeze(copy);
    this.pending = copy;
    this.pendingCell = activeCellId;
    return { pending: true };
  }

  finishTurn(turn: AgentTurnContext, signal?: AbortSignal): { action: "end" } | undefined {
    if (!this.pending) return;
    const candidate = this.pending, cell = this.pendingCell;
    this.pending = undefined;
    this.pendingCell = undefined;
    // The entire tool batch must settle successfully: the agent never sees a later error, so the remise cannot account for it.
    // A yielded tool result is not a successful batch. Let Pi collect the result and resubmit.
    if (turn.toolResults.some(result => (result.details as { status?: string } | undefined)?.status === "running")) return;
    const failed = failedCells(turn);
    if (failed.length) {
      this.failure = `task.finish accepted in ${cell}, but an error occurred in the batch: ${failed.join(", ")}. `
        + "A submission is delivered only when all cells in the batch succeed. No final result was transferred.";
    } else if (signal?.aborted || ["error", "aborted", "length"].includes(turn.message.stopReason)) {
      this.failure = `task.finish accepted in ${cell}, but the submission was interrupted or the model response was incomplete. No final result was transferred.`;
    } else this.accepted = candidate;
    return { action: "end" };
  }

  get result(): TaskResult | undefined { return this.accepted; }
  /** Une remise attend la fin du lot pour être acceptée. */
  get submitted(): boolean { return this.pending !== undefined; }
  assertSuccess(): void { if (this.failure) throw new AgentRunError(this.failure); }
}
