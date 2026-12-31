import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { parseSlash } from "../lib/commands.ts";
import { restoredDraft } from "../lib/format.ts";
import type { Launcher } from "../protocol/launcher.ts";
import { historySegments, lineageTitle, loadLineage } from "../store/lineage.ts";
import type { HistorySegment } from "../store/lineage.ts";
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

/** Ce qui est écrit avant de connaître la session reste dans l'onglet : une autre conversation ne doit pas en hériter. */
const EARLY = "octave:brouillon:", drawer = (key: string) => key === EARLY || key.endsWith("/early") ? sessionStorage : localStorage;
const memory = new Map<string, string>();
const deferred = new Map<string, string>();
const read = (key: string): string => {
  if (memory.has(key)) return memory.get(key)!;
  try { return drawer(key).getItem(key) ?? ""; } catch { return ""; }
};
const write = (key: string, value: string): void => {
  // Une question latérale reste en mémoire, y compris pendant la saisie ou un refus.
  const privateDraft = parseSlash(value)?.name === "btw";
  try {
    if (value && !privateDraft) drawer(key).setItem(key, value); else drawer(key).removeItem(key);
    if (!privateDraft) { memory.delete(key); return; }
  } catch { /* Stockage indisponible : le brouillon reste dans cet onglet. */ }
  memory.set(key, value);
};

const draftPrefix = (host?: string) => host ? `${EARLY}remote:${host}/` : EARLY;

/** Le texte tapé après l'envoi depuis l'accueil n'est jamais un premier message en attente. */
export function keepDraft(sessionId: string, text: string, host?: string): void {
  if (text) write(`${draftPrefix(host)}${sessionId}`, text);
}

// Comme la saisie de l'accueil, celle du journal attend dans l'onglet : deux fenêtres peuvent
// préparer deux textes différents. Le marqueur de reprise ne contient que l'identifiant.
const journalDraft = (id: string) => `${EARLY}${id}/early`;
const RESUMING = "octave:journal-draft";
export function resumingDraft(): string | undefined {
  try { return sessionStorage.getItem(RESUMING) ?? undefined; } catch { return; }
}
export function markDraft(from: string): void {
  try { sessionStorage.setItem(RESUMING, from); } catch { /* Le brouillon reste sur le journal. */ }
}

/** Ne pas effacer la saisie d'une autre fenêtre pendant une reprise. */
export function finishDraft(from: string, draft: string, to?: string): void {
  try { if (resumingDraft() === from) sessionStorage.removeItem(RESUMING); } catch { /* Stockage refusé. */ }
  const prefix = draftPrefix();
  if (to && draft) {
    const existing = read(prefix + to);
    keepDraft(to, holds(existing, draft) ? existing : restoredDraft(draft, existing));
  }
  if (read(journalDraft(from)) === draft) write(journalDraft(from), "");
  if (from !== to && read(prefix + from) === draft) write(prefix + from, "");
}

/** Une panne peut laisser deux versions d'un brouillon, dont l'une contient l'autre : elle ne se répète pas. */
const holds = (all: string, part: string) => !part || `\n${all}\n`.includes(`\n${part}\n`);

/**
 * Brouillon gardé par session dans le navigateur : il survit à une coupure et à un rechargement. Celui de la conversation d'un bot est gardé
 * par bot : chaque relance de son moteur ouvre une nouvelle session.
 */
export function useDraft(sessionId: string | undefined, bot?: string, host?: string, options?: { from?: string; journal?: boolean }): { value: string; set(value: string): void; forget(): void; show(value: string): void; restore(message: string): void } {
  const prefix = draftPrefix(host);
  const early = host ? `${prefix}early` : EARLY;
  const own = sessionId ? `${prefix}${sessionId}` : early, from = options?.from, journal = options?.journal && sessionId;
  const key = journal ? journalDraft(journal) : bot ? `${prefix}bot:${bot}` : own;
  const [value, setValue] = useState(() => read(key) || (journal ? read(own) : ""));
  const typed = useRef(value);
  typed.current = value;
  // Un refus tardif du principal attend que la saisie de l'aparté soit libérée.
  useEffect(() => {
    const message = deferred.get(key);
    if (!value && message) {
      deferred.delete(key);
      setValue(message);
      write(key, message);
    }
  }, [value, key]);
  // Un texte écrit avant de connaître la session (moteur injoignable au chargement) suit la session au lieu d'être effacé.
  useEffect(() => {
    if (journal) return;
    if (from && sessionId && !host && !bot && resumingDraft() === from)
      finishDraft(from, read(journalDraft(from)) || read(prefix + from), sessionId);
    // La page apprend parfois après coup la session, ou que c'est celle d'un bot : ce qui vient d'être écrit suit, et quitte son ancienne place.
    const texts = [read(key), ...[...new Set([own, early])].filter(from => from !== key).map(from => { const text = read(from); if (text) write(from, ""); return text; })];
    const join = (all: string, text: string) => holds(all, text) ? all : holds(text, all) ? text : restoredDraft(all, text);
    // Un aparté en cours de saisie ne se mélange pas : le brouillon l'attend.
    if (parseSlash(typed.current)?.name === "btw") {
      const waiting = texts.filter(text => text !== typed.current).reduce(join, deferred.get(key) ?? "");
      if (waiting) deferred.set(key, waiting);
      return;
    }
    const next = join(texts.reduce(join), typed.current);
    typed.current = next;
    setValue(next);
    write(key, next);
  }, [key, from]);
  const draft = {
    value,
    set(next: string) {
      if (journal && typed.current && read(own) === typed.current) write(own, "");
      typed.current = next; setValue(next); write(key, next);
    },
    /** Vide la zone de saisie sans oublier le texte : il reste gardé tant que le moteur n'a pas accusé réception. */
    show(next: string) { typed.current = next; setValue(next); },
    /** Le message est arrivé : seul ce qui a été écrit depuis reste gardé. */
    forget() { write(key, typed.current); },
    /** Le message n'est pas parti : il revient devant ce qui a été écrit depuis. */
    restore(message: string) {
      if (parseSlash(typed.current)?.name === "btw") {
        deferred.set(key, restoredDraft(message, deferred.get(key) ?? ""));
        return;
      }
      const next = restoredDraft(message, typed.current);
      typed.current = next;
      setValue(next);
      write(key, next);
    },
  };
  return draft;
}

/**
 * Fil des sessions dont `self` continue la conversation : `from`, la session qu'elle a reprise, puis les précédentes,
 * relues dans leurs journaux par le lanceur. Sans lanceur ou sans reprise, rien. `note` : lecture en cours ou fil incomplet ;
 * `title` : le premier message de la conversation. Un fil incomplet est relu quand `retry` change (retour du direct).
 */
export function useLineage(launcher: Launcher | undefined, from: string | undefined, self?: string, retry?: unknown): { history: HistorySegment[]; note?: string; title?: string } {
  const [read, setRead] = useState<{ from: string; history: HistorySegment[]; note?: string; title?: string }>();
  const incomplete = read?.from === from && read?.note !== undefined;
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
    // Seuls les fils relus restent en mémoire : les journaux bruts (jusqu'à 8 Mio par session) ne servent plus.
    void loadLineage(id => launcher.journal(id), from, undefined, self).then(lineage => {
      if (current) setRead({ from, history: historySegments(lineage), note: lineage.missing, title: lineageTitle(lineage) });
    });
    return () => { current = false; };
  }, [launcher, from, self, attempt]);
  if (!launcher || !from) return { history: [] };
  return read?.from === from ? read : { history: [], note: "Loading thread before resuming…" };
}
