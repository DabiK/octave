import type { Agent, AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { BtwInbox } from "./btw-inbox.ts";
import type { PythonRuntime } from "./python-runtime.ts";
import type { ReplObserver } from "./repl-tool.ts";
import type { TaskCompletion } from "./task-result.ts";
import type { Turn } from "./turn.ts";
import type { SessionEvents } from "./session-events.ts";
import type { UserChannel } from "./user-channel.ts";
import type { WidgetBoard } from "./widgets.ts";

interface Inputs {
  user?: UserChannel;
  widgets?: WidgetBoard;
  btwInbox?: BtwInbox;
  events?: SessionEvents;
}

export interface TurnEndOptions extends Inputs {
  completion?: TaskCompletion;
  observe?: ReplObserver;
  maxModelCalls?: number;
  afterBatch?: () => Promise<void>;
  holdTurn?: (signal: AbortSignal) => Promise<boolean>;
  deferFinish?: () => { unread: number; reminder: boolean } | undefined;
}

/** Décision de Pi en fin de lot, commune au principal et aux workers. */
export async function finishBatch(batch: AgentTurnContext, signal: AbortSignal | undefined, agent: Pick<Agent, "hasQueuedMessages">,
  options: TurnEndOptions, budget: () => { used: number }) {
  if (batch.toolResults.length && !signal?.aborted) await options.afterBatch?.();
  const { completion, widgets, maxModelCalls } = options;
  if (!completion) return;
  const reason = batch.message.stopReason;
  const canResume = (maxModelCalls === undefined || budget().used < maxModelCalls)
    && (reason === "stop" || reason === "toolUse") && !batch.toolResults.some(result => result.isError);

  // Une correction invalide la remise en préparation. Un clic la laisse partir et réveillera le tour suivant.
  const message = canResume && (options.user?.hasUnread || options.btwInbox?.pending.length);
  const click = canResume && !completion.submitted && widgets?.wakePending && widgets.wakeDelay(0) === 0;
  if (click) widgets.markWake();
  if (!signal?.aborted && (agent.hasQueuedMessages() || message || click)) {
    completion.reset();
    return { action: "continue" } as const;
  }

  const decision = completion.finishTurn(batch, signal);
  if (decision) {
    options.observe?.({ type: "task_finished", result: completion.result ?? null });
    return decision;
  }
  if (reason !== "stop" || batch.toolResults.length || signal?.aborted) return;
  // Une réponse libre attend les workers avant de consommer l'unique relecture de fin de tour.
  if (canResume && signal && await options.holdTurn?.(signal)) return { action: "continue" } as const;
  if (!signal?.aborted && options.deferFinish?.()) return { action: "continue" } as const;
}

const FINISHED = "[Worker ";

export function clearWorkerNotices(notices: string[]) {
  notices.splice(0, Infinity, ...notices.filter(notice => !notice.startsWith(FINISHED)));
}

interface Host extends Inputs {
  agent: Pick<Agent, "abort" | "hasQueuedMessages">;
  runtime: Pick<PythonRuntime, "usable" | "processNotices">;
}

/** Après une réponse libre, vrai si le principal a du nouveau à lire. */
export async function holdTurn(turn: Turn, { agent, runtime, user, btwInbox, widgets, events }: Host, signal: AbortSignal,
  checkpoint?: () => Promise<unknown>): Promise<boolean> {
  const working = () => turn.launching || turn.workers.direct("main").some(worker => worker.status === "running");
  if (working() && checkpoint) await checkpoint();
  let clickAt: number | undefined;
  while (!signal.aborted) {
    if (!runtime.usable) { agent.abort(); return false; }
    const finished = turn.workers.direct("main").filter(worker => worker.unread);
    for (const worker of finished) {
      worker.markRead();
      runtime.processNotices.push(`${FINISHED}${worker.name} finished · read it with r = await task.collect(${JSON.stringify(worker.name)})]`);
    }
    if (turn.mailbox.recall("main") || finished.length || agent.hasQueuedMessages() || user?.hasUnread || btwInbox?.wakePending) return true;
    if (!working()) return false;
    // Seulement pendant l'attente des workers. Une réponse finie reste celle de la demande : l'événement ouvrira son propre tour.
    if (events?.deliverable()) return true;
    if (widgets?.wakePending) {
      clickAt ??= Date.now() + widgets.wakeDelay();
      if (Date.now() >= clickAt) { widgets.markWake(); return true; }
    } else clickAt = undefined;
    // Aucune suspension entre la lecture des sources et l'inscription de l'écouteur.
    await turn.events.wait(signal, clickAt === undefined ? undefined : clickAt - Date.now());
  }
  return false;
}
