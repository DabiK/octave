import { useEffect, useState } from "preact/hooks";
import type { Store } from "./store/store.ts";

/** Redessine le composant à chaque notification du store. Les vues lisent ensuite `store.state`. */
export function useStore(store: Store): number {
  const [, refresh] = useState(0);
  useEffect(() => store.subscribe(() => refresh(store.version)), [store]);
  return store.version;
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
export function useDraft(sessionId: string | undefined): { value: string; set(value: string): void; forget(): void; show(value: string): void } {
  const key = `octave:brouillon:${sessionId ?? ""}`;
  const [value, setValue] = useState(() => read(key));
  useEffect(() => { setValue(read(key)); }, [key]);
  return {
    value,
    set(next) { setValue(next); write(key, next); },
    /** Vide la zone de saisie sans oublier le texte : il reste gardé tant que le moteur n'a pas accusé réception. */
    show: setValue,
    forget() { write(key, ""); },
  };
}
