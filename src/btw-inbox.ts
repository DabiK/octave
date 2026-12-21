import { randomUUID } from "node:crypto";
import { AgentRunError } from "./agent-run.ts";
import { MAX_CELL_CHARS } from "./python-runtime.ts";

export type BtwStatus = "queued" | "delivered" | "overflow";
export interface BtwNote { chat: string; noteId: string; text: string }

/** Un seul appel normal du principal à la fois. Un réessai garde la même tranche,
 * une compaction ne la consomme jamais. La fermeture de l'aparté ne la retire pas. */
export class BtwInbox {
  private queue: BtwNote[] = [];
  private inFlight = 0;
  private emit?: (note: BtwNote, status: BtwStatus) => void;

  connect(emit?: (note: BtwNote, status: BtwStatus) => void) { this.emit = emit; }
  get pending(): readonly BtwNote[] { return this.queue; }

  send(chat: string, text: string, noteId: string = randomUUID()): string {
    if (!text.trim() || text.length > MAX_CELL_CHARS) throw new AgentRunError("Message is empty or too long.");
    const note = { chat, noteId, text: text.trim() };
    // Les notes sont ajoutées après compaction. Borner aussi le tableau JSON, échappements compris.
    if (JSON.stringify([...this.queue.map(row => row.text), note.text]).length > MAX_CELL_CHARS)
      throw new AgentRunError("BTW queue full. Shorten the message or wait for the main agent to read pending messages.");
    this.queue.push(note);
    this.emit?.(note, "queued");
    return noteId;
  }

  notice(): string | undefined {
    this.inFlight = this.queue.length;
    if (this.inFlight) return "Messages from the BTW side chat (agent messages): " + JSON.stringify(this.queue.map(note => note.text));
  }

  /** Une réponse valide confirme que le modèle a reçu le contexte, sans présumer de ses décisions. */
  settle(status: Exclude<BtwStatus, "queued">): void {
    const batch = this.queue.splice(0, this.inFlight);
    this.inFlight = 0;
    for (const note of batch) this.emit?.(note, status);
  }
}
