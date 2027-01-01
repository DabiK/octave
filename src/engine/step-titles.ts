import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { stepTitle } from "../step-title.ts";
import type { EngineMessage } from "./protocol.ts";

type StepTitle = Extract<EngineMessage, { type: "step_title" }>;

/**
 * Noms que les modèles donnent à leurs étapes, gardés en mémoire le temps du moteur : la réflexion n'entre pas au journal.
 * Seul le titre masqué reste, avec les numéros du journal au début et à la fin de son message, pour le rendre à sa place.
 */
export class StepTitles {
  private readonly log: { readonly lastSeq: number; mask(text: string): string };
  private readonly starts = new Map<string, number>();
  private readonly kept: { start: number; end: number; frame: StepTitle }[] = [];

  constructor(log: StepTitles["log"]) { this.log = log; }

  /** À appeler après le journal : la fin d'un message y est alors déjà inscrite. */
  readonly observe = (event: AgentEvent, agentId: string): void => {
    if ((event.type !== "message_start" && event.type !== "message_end") || event.message.role !== "assistant") return;
    const end = this.log.lastSeq;
    if (event.type === "message_start") { this.starts.set(agentId, end); return; }
    const start = this.starts.get(agentId) ?? end;
    this.starts.delete(agentId);
    const title = stepTitle(event.message.content.flatMap(block => block.type === "thinking" && !block.redacted ? [block.thinking] : []).join("\n\n"));
    if (title) this.kept.push({ start, end, frame: { type: "step_title", agentId, title: this.log.mask(title) } });
  };

  /**
   * Titres à rendre à un client qui a lu le journal jusqu'à `since`, par numéro après lequel les placer.
   * Un message fini après `since` n'a pas été vu en entier ; commencé avant, il reprend là où ce client s'est arrêté.
   */
  after(since: number): Map<number, StepTitle[]> {
    const places = new Map<number, StepTitle[]>();
    for (const { start, end, frame } of this.kept) {
      if (end <= since) continue;
      const place = Math.max(start, since), frames = places.get(place);
      if (frames) frames.push(frame);
      else places.set(place, [frame]);
    }
    return places;
  }
}
