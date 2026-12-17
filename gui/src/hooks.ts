import { useEffect, useRef, useState } from "preact/hooks";
import { restoredDraft } from "./format.ts";
import type { Store } from "./store/store.ts";

/** Redessine le composant à chaque notification du store. Les vues lisent ensuite `store.state`. */
export function useStore(store: Store): number {
  const [, refresh] = useState(0);
  const rendered = store.version;
  useEffect(() => followStore(store, rendered, refresh), [store]);
  return store.version;
}

/**
 * Abonne une vue au store et rattrape ce qui a été publié entre son rendu et l'abonnement : le client démarre juste
 * après le premier rendu, et un passage en direct publié avant l'effet laisserait sinon la page « Hors ligne ».
 */
export function followStore(store: Store, rendered: number, refresh: (version: number) => void): () => void {
  const unsubscribe = store.subscribe(() => refresh(store.version));
  if (store.version !== rendered) refresh(store.version);
  return unsubscribe;
}

/** Horloge qui avance tant que `active` est vrai, pour les comptes à rebours et les durées en cours. */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

const read = (key: string): string => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const write = (key: string, value: string): void => {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* Stockage indisponible : le brouillon reste en mémoire. */ }
};

/** Brouillon gardé par session dans le navigateur : il survit à une coupure et à un rechargement. */
export function useDraft(sessionId: string | undefined): { value: string; set(value: string): void; forget(): void; show(value: string): void; restore(message: string): void } {
  const key = `octave:brouillon:${sessionId ?? ""}`;
  const [value, setValue] = useState(() => read(key));
  const typed = useRef(value);
  typed.current = value;
  // Un texte écrit avant de connaître la session (moteur injoignable au chargement) suit la session au lieu d'être effacé.
  useEffect(() => { if (typed.current) write(key, typed.current); else setValue(read(key)); }, [key]);
  return {
    value,
    set(next) { setValue(next); write(key, next); },
    /** Vide la zone de saisie sans oublier le texte : il reste gardé tant que le moteur n'a pas accusé réception. */
    show: setValue,
    /** Le message est arrivé : seul ce qui a été écrit depuis reste gardé. */
    forget() { write(key, typed.current); },
    /** Le message n'est pas parti : il revient devant ce qui a été écrit depuis. */
    restore(message) { const next = restoredDraft(message, typed.current); setValue(next); write(key, next); },
  };
}
