// Store minimal : un état, un réducteur, des abonnés prévenus au plus une fois par image.
import type { ConnectionStatus } from "../protocol/client.ts";
import type { Frame } from "../protocol/frames.ts";
import { initialState, pinWidget, queueSteer, reduce, takeDrafts, takeReturnedSteers } from "./reducer.ts";
import type { AppState } from "./state.ts";

export interface Subscription {
  readonly version: number;
  subscribe(listener: () => void): () => void;
}

export interface Store extends Subscription {
  /** Toute la page, sauf le texte qui continue dans une réponse déjà affichée. */
  readonly page: Subscription;
  readonly state: AppState;
  readonly connection: ConnectionStatus;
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
}

/** `schedule` regroupe les notifications (une par image dans le navigateur, immédiate par défaut pour les tests). */
export function createStore(schedule: (flush: () => void) => void = flush => flush()): Store {
  let state = initialState(), connection: ConnectionStatus = { phase: "connecting", attempt: 0 };
  let version = 0, scheduled = false;
  const listeners = new Set<() => void>();
  let pageVersion = 0, pageChanged = false;
  const pageListeners = new Set<() => void>();
  const notify = (refreshPage = true) => {
    pageChanged ||= refreshPage;
    if (scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      version++;
      const pending = [...listeners];
      if (pageChanged) {
        pageChanged = false;
        pageVersion++;
        pending.push(...pageListeners);
      }
      for (const listener of pending) { try { listener(); } catch { /* Une vue en panne ne bloque pas les autres. */ } }
    });
  };
  return {
    get state() { return state; },
    get connection() { return connection; },
    get version() { return version; },
    page: {
      get version() { return pageVersion; },
      subscribe(listener) { pageListeners.add(listener); return () => { pageListeners.delete(listener); }; },
    },
    receive(frame) {
      // L'apparition et la disparition du texte modifient les indicateurs du fil.
      // Une section de réflexion peut aussi apparaître ou évoluer dans la même trame.
      const id = frame.type === "agent" && frame.event.type === "message_update" ? frame.agentId : undefined;
      const hadText = id !== undefined && !!state.streaming[id];
      const thinking = id !== undefined && !!state.thinking[id]?.item?.live, title = id !== undefined ? state.thinking[id]?.item?.title : undefined;
      reduce(state, frame);
      const item = id === undefined ? undefined : state.thinking[id]?.item;
      // Un titre range l'étape autrement dans le fil : son arrivée redessine la page.
      notify(id === undefined || hadText !== !!state.streaming[id] || thinking !== !!item?.live || title !== item?.title);
    },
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
