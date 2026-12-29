import { useEffect, useMemo, useState } from "preact/hooks";

const kept = new Map<string, unknown>(), watchers = new Map<string, Set<() => void>>();

/**
 * Comme `useState`, mais la valeur survit au démontage de la vue : changer d'onglet, fermer le panneau ou relancer le bot n'efface pas ce que
 * la personne écrivait. En mémoire de la fenêtre seulement, jamais stockée. `undefined` l'oublie. La clé commence par l'identifiant du bot.
 */
export function useKept<T>(key: string): [T | undefined, (next: T | undefined | ((now: T) => T | undefined)) => void];
export function useKept<T>(key: string, initial: T): [T, (next: T | undefined | ((now: T) => T | undefined)) => void];
export function useKept<T>(key: string, initial?: T) {
  const [, redraw] = useState({});
  const read = () => (kept.has(key) ? kept.get(key) : initial) as T;
  // Une réponse arrivée après le démontage oublie la saisie quand même, et la vue rouverte entre-temps le voit.
  useEffect(() => {
    const tell = () => redraw({}), told = watchers.get(key) ?? new Set();
    watchers.set(key, told.add(tell));
    return () => { told.delete(tell); if (!told.size && watchers.get(key) === told) watchers.delete(key); };
  }, [key]);
  const write = useMemo(() => (next: T | undefined | ((now: T) => T | undefined)) => {
    const value = typeof next === "function" ? (next as (now: T) => T | undefined)(read()) : next;
    if (value === undefined) kept.delete(key); else kept.set(key, value);
    redraw({});
    for (const tell of watchers.get(key) ?? []) tell();
  }, [key]);
  return [read(), write];
}

/** Un bot supprimé n'a plus rien à garder, pas même un secret montré. */
export function forgetKept(bot: string): void {
  for (const key of [...kept.keys()]) if (key.startsWith(`${bot}/`)) kept.delete(key);
}
