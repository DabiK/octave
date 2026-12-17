// Store minimal : un état, un réducteur, des abonnés prévenus au plus une fois par image.
import type { ConnectionStatus } from "../protocol/client.ts";
import type { Frame } from "../protocol/frames.ts";
import { initialState, pinWidget, queueSteer, reduce, takeDrafts, takeReturnedSteers } from "./reducer.ts";
import type { AppState } from "./state.ts";

export interface Store {
  readonly state: AppState;
  readonly connection: ConnectionStatus;
  /** Change à chaque notification : sert de clé de rafraîchissement aux vues. */
  readonly version: number;
  receive(frame: Frame): void;
  setConnection(status: ConnectionStatus): void;
  /** Réorientation acceptée par le moteur : affichée en attente dans le fil. */
  steered(text: string): void;
  /** Réorientations qu'un tour a fini sans lire, rendues une seule fois. */
  takeReturnedSteers(): string[];
  /** POC des widgets : épinglage choisi dans la page. */
  pinWidget(id: string, pinned: boolean): void;
  /** Texte proposé par un widget pour la zone de saisie. */
  proposeDraft(text: string): void;
  takeDrafts(): string[];
  reset(): void;
  subscribe(listener: () => void): () => void;
}

/** `schedule` regroupe les notifications (une par image dans le navigateur, immédiate par défaut pour les tests). */
export function createStore(schedule: (flush: () => void) => void = flush => flush()): Store {
  let state = initialState(), connection: ConnectionStatus = { phase: "connecting", attempt: 0 };
  let version = 0, scheduled = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    if (scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      version++;
      for (const listener of [...listeners]) { try { listener(); } catch { /* Une vue en panne ne bloque pas les autres. */ } }
    });
  };
  return {
    get state() { return state; },
    get connection() { return connection; },
    get version() { return version; },
    receive(frame) { reduce(state, frame); notify(); },
    setConnection(status) { connection = status; notify(); },
    steered(text) { queueSteer(state, text); notify(); },
    takeReturnedSteers() { return takeReturnedSteers(state); },
    pinWidget(id, pinned) { pinWidget(state, id, pinned); notify(); },
    proposeDraft(text) { state.drafts.push(text); notify(); },
    takeDrafts() { return takeDrafts(state); },
    reset() { state = initialState(); notify(); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
