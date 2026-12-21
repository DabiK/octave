import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { parseSlash } from "../lib/commands.ts";
import { restoredDraft } from "../lib/format.ts";
import type { Launcher } from "../protocol/launcher.ts";
import { historySegments, lineageTitle, loadLineage } from "../store/lineage.ts";
import type { HistorySegment, Lineage } from "../store/lineage.ts";
import type { Store, Subscription } from "../store/store.ts";

/** Redessine le composant à chaque notification du store. Les vues lisent ensuite `store.state`. */
export function useStore(store: Subscription): number {
  const [, refresh] = useState(0);
  const rendered = store.version;
  useEffect(() => followStore(store, rendered, refresh), [store]);
  return store.version;
}

/**
 * Abonne une vue au store et rattrape ce qui a été publié entre son rendu et l'abonnement : le client démarre juste
 * après le premier rendu, et un passage en direct publié avant l'effet laisserait sinon la page « Hors ligne ».
 */
export function followStore(store: Subscription, rendered: number, refresh: (version: number) => void): () => void {
  const unsubscribe = store.subscribe(() => refresh(store.version));
  if (store.version !== rendered) refresh(store.version);
  return unsubscribe;
}

/** La réponse et son aperçu suivent le texte de leur seul agent entre deux rendus de la page. */
export function useStreamingText(store: Store, agentId: string, thought?: { text: string }) {
  const text = thought?.text ?? store.state.streaming[agentId];
  const [, refresh] = useState(text);
  useLayoutEffect(() => {
    const read = () => refresh(thought?.text ?? store.state.streaming[agentId]);
    const stop = store.subscribe(read);
    read();
    return stop;
  }, [store, agentId, thought]);
  return text;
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
  // Une question latérale reste en mémoire, y compris pendant la saisie ou un refus.
  if (parseSlash(value)?.name === "btw") value = "";
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* Stockage indisponible : le brouillon reste en mémoire. */ }
};

/** Brouillon gardé par session dans le navigateur : il survit à une coupure et à un rechargement. */
export function useDraft(sessionId: string | undefined): { value: string; set(value: string): void; forget(): void; show(value: string): void; restore(message: string): void } {
  const key = `octave:brouillon:${sessionId ?? ""}`;
  const [value, setValue] = useState(() => read(key));
  const typed = useRef(value);
  const deferred = useRef("");
  typed.current = value;
  // Un refus tardif du principal attend que la saisie de l'aparté soit libérée.
  useEffect(() => {
    if (!value && deferred.current) {
      const message = deferred.current;
      deferred.current = "";
      setValue(message);
      write(key, message);
    }
  }, [value, key]);
  // Un texte écrit avant de connaître la session (moteur injoignable au chargement) suit la session au lieu d'être effacé.
  useEffect(() => { if (typed.current) write(key, typed.current); else setValue(read(key)); }, [key]);
  return {
    value,
    set(next) { typed.current = next; setValue(next); write(key, next); },
    /** Vide la zone de saisie sans oublier le texte : il reste gardé tant que le moteur n'a pas accusé réception. */
    show(next) { typed.current = next; setValue(next); },
    /** Le message est arrivé : seul ce qui a été écrit depuis reste gardé. */
    forget() { write(key, typed.current); },
    /** Le message n'est pas parti : il revient devant ce qui a été écrit depuis. */
    restore(message) {
      if (parseSlash(typed.current)?.name === "btw") {
        deferred.current = restoredDraft(message, deferred.current);
        return;
      }
      const next = restoredDraft(message, typed.current);
      typed.current = next;
      setValue(next);
      write(key, next);
    },
  };
}

/**
 * Fil des sessions dont `self` continue la conversation : `from`, la session qu'elle a reprise, puis les précédentes,
 * relues dans leurs journaux par le lanceur. Sans lanceur ou sans reprise, rien. `note` : lecture en cours ou fil incomplet ;
 * `title` : le premier message de la conversation. Un fil incomplet est relu quand `retry` change (retour du direct).
 */
export function useLineage(launcher: Launcher | undefined, from: string | undefined, self?: string, retry?: unknown): { history: HistorySegment[]; note?: string; title?: string } {
  const [read, setRead] = useState<{ from: string; lineage: Lineage }>();
  const incomplete = read?.from === from && read?.lineage.missing !== undefined;
  // Une nouvelle lecture seulement quand `retry` change pendant que le fil est incomplet.
  const [attempt, setAttempt] = useState(0);
  const lastRetry = useRef(retry);
  useEffect(() => {
    if (lastRetry.current !== retry && incomplete) setAttempt(count => count + 1);
    lastRetry.current = retry;
  }, [retry]);
  useEffect(() => {
    if (!launcher || !from) return;
    let current = true;
    void loadLineage(id => launcher.journal(id), from, undefined, self).then(lineage => { if (current) setRead({ from, lineage }); });
    return () => { current = false; };
  }, [launcher, from, self, attempt]);
  const lineage = launcher && from && read?.from === from ? read.lineage : undefined;
  const history = useMemo(() => lineage ? historySegments(lineage) : [], [lineage]);
  if (!launcher || !from) return { history: [] };
  if (!lineage) return { history: [], note: "Loading thread before resuming…" };
  return { history, ...(lineage.missing ? { note: lineage.missing } : {}), ...(lineageTitle(lineage) ? { title: lineageTitle(lineage) } : {}) };
}
