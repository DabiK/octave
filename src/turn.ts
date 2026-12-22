import { AgentRunError } from "./agent-run.ts";
import type { Receipt } from "./execution-store.ts";
import type { Reminders } from "./reminders.ts";
import { TurnEvents } from "./turn-events.ts";
import { WorkerRegistry } from "./worker-registry.ts";
import { TaskCompletion } from "./task-result.ts";
import type { TeamMailbox } from "./team-mailbox.ts";

/** Un tour par demande. Avant le premier message, le REPL embarqué peut déjà déléguer. */
export class Turn {
  readonly completion = new TaskCompletion();
  readonly budget = { used: 0 };
  readonly workers = new WorkerRegistry();
  readonly events = new TurnEvents();
  readonly mailbox: TeamMailbox;
  readonly reminders?: Reminders;
  private readonly controller = new AbortController();
  private phase: "ready" | "running" | "settling" | "closed" = "ready";
  private batches = 0;
  private pending = 0;
  interrupted = false;
  request?: string;
  receipt?: Receipt;

  constructor(mailbox: TeamMailbox, reminders?: Reminders) {
    this.mailbox = mailbox;
    this.reminders = reminders;
  }

  get active() { return this.phase === "running" || this.phase === "settling"; }
  get closed() { return this.phase === "closed"; }
  get accepting() { return !this.controller.signal.aborted; }
  get launching() { return this.pending > 0; }

  begin(prompt: string, receipt?: Receipt) {
    if (this.phase !== "ready") throw new AgentRunError("Turn already started.");
    this.phase = "running";
    this.request = prompt;
    this.receipt = receipt;
    this.workers.resetAdmissions();
  }

  checkpointDue(interval: number) { return ++this.batches % interval === 0; }

  correct(text: string) {
    if (this.request === undefined) throw new AgentRunError("No active turn to steer.");
    this.request += "\n\nUser correction: " + text;
    this.workers.resetAdmissions();
    this.events.wake();
  }

  async launch<T>(signal: AbortSignal, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // Une admission du REPL embarqué antérieure au premier message ne retient pas sa réponse.
    const counted = this.phase === "running";
    if (counted) this.pending++;
    try { return await start(AbortSignal.any([signal, this.controller.signal])); }
    finally { if (counted) this.pending--; this.events.wake(); }
  }

  stop() { this.controller.abort(); }

  /** La remise et le reçu restent disponibles pendant le nettoyage et la sauvegarde. */
  settle() {
    this.phase = "settling";
    this.request = undefined;
    this.stop();
  }

  releaseTeam() {
    this.mailbox.clear();
    this.reminders?.clear();
    this.workers.clear();
  }

  close() {
    if (this.phase !== "settling") this.releaseTeam();
    this.stop();
    this.phase = "closed";
    this.receipt = undefined;
    this.request = undefined;
  }
}
