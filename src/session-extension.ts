import type { InboxEvent } from "./event-inbox.ts";

/**
 * Ce qu'un hôte ajoute au principal d'une session enregistrée : des façades Python, une consigne et une note jointe à chaque demande.
 * La session ne sait rien de son contenu. Une panne de l'extension ne doit ni refuser un tour ni en perdre la réponse : elle les absorbe.
 */
export interface SessionExtension {
  /** Module Python et noms qu'il donne au principal. */
  readonly facades: { module: string; names: readonly string[] };
  start(session: { /** Dossier commun aux reprises, où se trouve la boîte d'événements. */ root: string; sessionId: string; resumed: boolean }): void;
  handles(type: string): boolean;
  /** Vrai si cet événement ne doit plus ouvrir de tour : il est alors abandonné. */
  withdrawn?(event: InboxEvent): boolean;
  /** Le tour de cet événement n'a pas pu s'ouvrir : il attend un autre essai. */
  deferred?(event: InboxEvent): void;
  /** Raison de refuser une question pendant ce tour : la personne lit ailleurs, et personne ne la verrait. */
  unasked?(): string | undefined;
  /** Début d'une cellule du principal, puis fin du tour Python avant les sauvegardes. Fin idempotente, également à l’interruption. */
  cell?(id: string): void;
  endCells?(): void;
  /** Une tâche garde sa cellule d'origine même après le tour ; null si elle est inconnue. */
  handle(data: Record<string, unknown>, events: readonly string[], cell: string | null): unknown;
  /** Placée à la fin de la consigne. Elle ne change qu'avec `refresh`, pour garder le cache du fournisseur. */
  instructions(): string;
  /** Vrai si le principal confie le travail long à d'autres sessions : sa consigne de rôle est alors celle d'un coordinateur. Fixé avec `instructions`. */
  readonly coordinates: boolean;
  /** Le contexte vient d'être résumé : la consigne peut changer sans coût de plus. */
  refresh(): void;
  /** Note de l'hôte pour cette demande, ou rien. Elle reste dans le transcript, avant le texte de la demande. */
  open(turn: { prompt: string; source?: "btw" | InboxEvent }): string | undefined;
  /** Après chaque outil du principal : les plugins ouverts, en une phrase, tant que la conversation dit autre chose. Donnée avec chaque appel suivant du modèle, elle n'est pas gardée. */
  plugins?(): string | undefined;
  /** Correction de la personne pendant le tour. */
  corrected(text: string): void;
  /** La personne a changé le modèle ou l'effort de cette session, entre deux tours. */
  configured(choice: { model?: string; effort?: string }): void;
  /** `withdrawn` : le modèle n'a rien répondu, la demande a quitté le transcript et reviendra. */
  settle(outcome: "done" | "failed" | "interrupted" | "withdrawn", answer: string | undefined, events: readonly string[]): void;
  close(): void;
}

export const EXTENSION_NOTICE_PREFIX = "[Host note for this turn:";
