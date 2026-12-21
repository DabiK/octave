import { randomUUID } from "node:crypto";
import { AgentRunError } from "./agent-run.ts";
import { MAX_CELL_CHARS } from "./python-runtime.ts";

export type BtwStatus = "queued" | "delivered" | "overflow";
export interface BtwNote { chat: string; noteId: string; text: string; reply: boolean }

function messages(notes: BtwNote[]): string {
  return JSON.stringify(notes.map(({ text, reply }) => reply ? { replyRequested: text } : text));
}

/** Les messages restent hors du transcript. Un appel d'outil confirme la remise,
 * mais l'appel suivant a toujours besoin du contexte jusqu'à la fin du tour. */
export class BtwInbox {
  private queue: BtwNote[] = [];
  private delivered: BtwNote[] = [];
  private inFlight = 0;
  private wake = false;
  private emit?: (note: BtwNote, status: BtwStatus) => void;
  private readonly onRequest?: () => void;
  /** `onRequest` : une demande attend une réponse du principal, qui peut être en train d'attendre ses workers. */
  constructor(onRequest?: () => void) { this.onRequest = onRequest; }

  connect(emit?: (note: BtwNote, status: BtwStatus) => void) { this.emit = emit; }
  get pending(): readonly BtwNote[] { return this.queue; }
  /** Une demande attend une réponse et aucun appel du modèle ne l'a encore reçue. */
  get wakePending(): boolean { return this.wake; }

  send(chat: string, text: string, options: { noteId?: string; reply?: boolean } = {}): string {
    if (!text.trim() || text.length > MAX_CELL_CHARS) throw new AgentRunError("Message is empty or too long.");
    const note = { chat, noteId: options.noteId ?? randomUUID(), text: text.trim(), reply: options.reply === true };
    // Les notes sont ajoutées après compaction. Borner aussi les rappels du tour, échappements compris.
    if (messages([...this.delivered, ...this.queue, note]).length > MAX_CELL_CHARS)
      throw new AgentRunError("BTW queue full. Shorten the message or wait for the main agent to finish its turn.");
    this.queue.push(note);
    if (note.reply) this.wake = true;
    this.emit?.(note, "queued");
    if (note.reply) this.onRequest?.();
    return note.noteId;
  }

  /** Un seul réveil pour une rafale. Un échec ne doit pas relancer automatiquement le même appel. */
  takeWake(): boolean {
    const wake = this.wake;
    this.wake = false;
    return wake;
  }

  notice(): string | undefined {
    this.wake = false;
    this.inFlight = this.queue.length;
    if (!this.inFlight && !this.delivered.length) return;
    const lines = ["Messages forwarded by the BTW side agent for this turn."];
    if (this.delivered.some(note => note.reply) || this.queue.some(note => note.reply))
      lines.push("The user asked for a reply in the main chat to each replyRequested message. Answer unanswered requests directly, preserving any requested wording. Do not repeat a reply already given.");
    if (this.delivered.length) lines.push("Already received this turn (same messages, do not repeat actions): " + messages(this.delivered));
    if (this.inFlight) lines.push("New messages: " + messages(this.queue));
    return lines.join("\n");
  }

  settle(status: Exclude<BtwStatus, "queued">): void {
    const batch = this.queue.splice(0, this.inFlight);
    this.inFlight = 0;
    if (status === "delivered") this.delivered.push(...batch);
    for (const note of batch) this.emit?.(note, status);
  }

  endTurn(): void {
    this.inFlight = 0;
    this.delivered = [];
  }
}
