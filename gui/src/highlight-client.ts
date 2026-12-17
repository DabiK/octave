// Coloration hors du fil principal : un Web Worker colore les blocs un par un. Un bloc qui dépasse son budget (grammaire
// lente sur un texte piégé) reste en texte brut et le worker est remplacé : la page ne gèle jamais. Les résultats sont
// gardés, pour qu'un nouveau rendu du même bloc ne redemande rien. Sans worker possible, le code reste brut.
import type { Token } from "./highlight.ts";

/** Temps accordé à un bloc. Du code réel de 30 000 caractères se colore en moins de 10 ms. */
export const BUDGET_MS = 1500;
/** Blocs dont le résultat reste en mémoire. */
const CACHE_SIZE = 200;

export interface HighlightRequest { id: number; lang: string; text: string }
export interface HighlightReply { id: number; tokens: Token[] | null }

/** Ce que le client attend d'un worker ; un faux en tient lieu dans les tests. */
export interface HighlightWorker {
  onmessage: ((event: { data: HighlightReply }) => void) | null;
  onerror?: ((event: unknown) => void) | null;
  postMessage(request: HighlightRequest): void;
  terminate(): void;
}

/** Jetons d'un bloc, ou `null` quand il reste brut. */
export type Highlight = Token[] | null;

export interface Highlighter {
  /** Résultat déjà connu pour ce bloc, sans attendre ; `undefined` s'il reste à demander. */
  cached(lang: string, text: string): Highlight | undefined;
  /** Demande la coloration d'un bloc ; renvoie de quoi retirer la demande si le bloc change entre-temps. */
  request(lang: string, text: string, done: (tokens: Highlight) => void): () => void;
}

interface Job { key: string; lang: string; text: string; listeners: Set<(tokens: Highlight) => void> }

const keyOf = (lang: string, text: string) => `${lang}\u0000${text}`;

export function createHighlighter(spawn: () => HighlightWorker | undefined, budget = BUDGET_MS): Highlighter {
  const cache = new Map<string, Highlight>();
  const queue: Job[] = [];
  let current: { job: Job; id: number; timer: ReturnType<typeof setTimeout> } | undefined;
  let worker: HighlightWorker | undefined;
  let unavailable = false;
  let ids = 0;

  const remember = (key: string, tokens: Highlight) => {
    cache.delete(key);
    cache.set(key, tokens);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  };
  const replaceWorker = () => {
    try { worker?.terminate(); } catch { /* Déjà arrêté. */ }
    worker = undefined;
  };
  const finish = (tokens: Highlight) => {
    if (!current) return;
    const { job, timer } = current;
    clearTimeout(timer);
    current = undefined;
    // Une version d'un bloc en cours que plus personne n'attend ne prend pas la place des blocs affichés.
    if (job.listeners.size) remember(job.key, tokens);
    for (const listener of job.listeners) listener(tokens);
    pump();
  };
  const ensureWorker = (): HighlightWorker | undefined => {
    if (worker || unavailable) return worker;
    try { worker = spawn(); } catch { worker = undefined; }
    if (!worker) { unavailable = true; return undefined; }
    const own = worker;
    own.onmessage = ({ data }) => { if (worker === own && current && data.id === current.id) finish(data.tokens); };
    own.onerror = () => { if (worker === own) { replaceWorker(); finish(null); } };
    return own;
  };
  function pump(): void {
    if (current) return;
    const job = queue.shift();
    if (!job) return;
    const target = ensureWorker();
    if (!target) {
      for (const pending of [job, ...queue.splice(0)]) for (const listener of pending.listeners) listener(null);
      return;
    }
    const id = ++ids;
    // Au-delà du budget, le worker est sans doute pris dans une grammaire lente : on l'arrête, le bloc reste brut.
    current = { job, id, timer: setTimeout(() => { replaceWorker(); finish(null); }, budget) };
    target.postMessage({ id, lang: job.lang, text: job.text });
  }

  return {
    cached: (lang, text) => {
      const key = keyOf(lang, text);
      if (!cache.has(key)) return undefined;
      // Un bloc relu par un rendu redevient le plus récent : les blocs affichés restent en mémoire.
      const tokens = cache.get(key)!;
      remember(key, tokens);
      return tokens;
    },
    request(lang, text, done) {
      const key = keyOf(lang, text);
      if (cache.has(key)) { done(cache.get(key)!); return () => {}; }
      let job = current?.job.key === key ? current.job : queue.find(pending => pending.key === key);
      if (!job) { job = { key, lang, text, listeners: new Set() }; queue.push(job); }
      job.listeners.add(done);
      const owned = job;
      pump();
      return () => {
        owned.listeners.delete(done);
        // Une demande pas encore envoyée et que plus personne n'attend sort de la file.
        const index = queue.indexOf(owned);
        if (index >= 0 && owned.listeners.size === 0) queue.splice(index, 1);
      };
    },
  };
}

/** Coloration de la page, par le worker servi avec elle. */
export const highlighter = createHighlighter(() =>
  typeof Worker === "undefined" ? undefined
    : new Worker(new URL("./highlight-worker.ts", import.meta.url), { type: "module" }) as unknown as HighlightWorker);
