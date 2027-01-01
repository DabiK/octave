import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { stepTitle } from "../step-title.ts";
import type { EngineMessage } from "./protocol.ts";

type StepTitle = Extract<EngineMessage, { type: "step_title" }>;
type Content = Extract<AgentMessage, { role: "assistant" }>["content"];

/** Réflexion lisible d'un message, bloc par bloc, comme le direct la relaie. */
const readable = (content: Content): string[] =>
  content.flatMap(block => block.type === "thinking" && !block.redacted && block.thinking.trim() ? [block.thinking] : []);

/**
 * Noms que les modèles donnent à leurs étapes, gardés en mémoire le temps du moteur : la réflexion n'entre pas au journal.
 * D'un message fini, seul reste son titre masqué, avec les numéros du journal à son début et à sa fin, pour le rendre à sa place.
 */
export class StepTitles {
  private readonly log: { readonly lastSeq: number; mask(text: string): string };
  /** Messages en cours, tels que Pi les tient. `seen` : dernier contenu qui portait une réflexion lisible ; un arrêt ou un nouvel essai peut finir sans elle. */
  private readonly open = new Map<string, { start: number; seen?: Content }>();
  private readonly kept: { start: number; seq: number; agentId: string; title: string | null }[] = [];

  constructor(log: StepTitles["log"]) { this.log = log; }

  /** À appeler après le journal : la fin d'un message y est alors déjà inscrite. */
  readonly observe = (event: AgentEvent, agentId: string): void => {
    if ((event.type !== "message_start" && event.type !== "message_update" && event.type !== "message_end") || event.message.role !== "assistant") return;
    const seq = this.log.lastSeq, { content } = event.message;
    const message = event.type === "message_start" ? { start: seq } : this.open.get(agentId) ?? { start: seq };
    const seen = readable(content).length ? content : message.seen;
    if (event.type !== "message_end") { this.open.set(agentId, { ...message, seen }); return; }
    this.open.delete(agentId);
    if (seen) this.kept.push({ start: message.start, seq, agentId, title: this.titleOf(seen) });
  };

  /** Masque chaque bloc entier avant d'y lire le titre, comme le direct : un secret peut se reconnaître à la ligne qui le précède. */
  private titleOf(content: Content): string | null {
    return stepTitle(readable(content).map(text => this.log.mask(text)).join("\n\n")) ?? null;
  }

  /**
   * Étapes à rendre à un client qui a lu le journal jusqu'à `since`, par numéro après lequel les placer.
   * Un message fini avant `since` a été vu en entier ; commencé avant, il reprend là où ce client s'est arrêté.
   * Fini à `since`, sa dernière trame a pu se perdre : il est rendu, et `seq` permet au client de l'ignorer.
   */
  after(since: number): Map<number, StepTitle[]> {
    const places = new Map<number, StepTitle[]>();
    const add = (start: number, frame: StepTitle) => {
      const place = Math.max(start, since);
      places.set(place, [...places.get(place) ?? [], frame]);
    };
    for (const { start, seq, agentId, title } of this.kept) if (seq >= since) add(start, { type: "step_title", agentId, seq, title });
    // Un message en cours prend déjà sa place : sa réflexion peut n'arriver qu'après d'autres événements, ou ne plus revenir.
    for (const [agentId, { start, seen }] of this.open) add(start, { type: "step_title", agentId, seq: start, open: true, ...(seen ? { title: this.titleOf(seen) } : {}) });
    return places;
  }
}
