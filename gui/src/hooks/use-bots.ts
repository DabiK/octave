import { useEffect, useRef, useState } from "preact/hooks";
import type { BotAnswer, BotCall, BotFact, CallOf, MemoryView } from "../protocol/bots.ts";
import type { BotsStore } from "../store/bots.ts";

const reason = (cause: unknown) => cause instanceof Error && cause.message ? cause.message : "The bots service is unavailable.";

/**
 * Une lecture propre à une vue. Elle repart quand `key` change, et à chaque changement connu des bots ; la réponse d'avant reste
 * affichée en attendant la suivante. `stale` : cette réponse répond encore à la clé d'avant.
 */
export function useBotData<T>(bots: BotsStore, key: string, load: () => Promise<T>): { data?: T; error?: string; stale: boolean; again(): void } {
  const [held, setHeld] = useState<{ key: string; data?: T; error?: string }>();
  const [asked, setAsked] = useState(0);
  const request = useRef(0);
  const { change } = bots.state;
  useEffect(() => {
    const current = ++request.current;
    load().then(data => { if (request.current === current) setHeld({ key, data }); },
      cause => { if (request.current === current) setHeld(before => ({ key, error: reason(cause), ...(before?.key === key && before.data !== undefined ? { data: before.data } : {}) })); });
  }, [bots, key, change, asked]);
  useEffect(() => () => { request.current = -1; }, []);
  return { data: held?.data, error: held?.key === key ? held.error : undefined, stale: held?.key !== key, again: () => setAsked(count => count + 1) };
}

/** Une écriture à la fois par vue : son nom tant qu'elle dure, puis le refus du service. */
export function useBotAct(bots: BotsStore) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<{ name: string; text: string }>();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return {
    busy, error,
    clear: () => setError(undefined),
    /** Faux quand la personne a quitté la vue pendant l'appel : la réponse ne l'y ramène pas. */
    here: () => alive.current,
    async run<A extends BotCall["action"]>(name: string, request: CallOf<A>): Promise<BotAnswer<A> | undefined> {
      setBusy(name);
      setError(undefined);
      try { return await bots.call(request); }
      catch (cause) { if (alive.current) setError({ name, text: reason(cause) }); return undefined; }
      finally { if (alive.current) setBusy(undefined); }
    },
  };
}
export type BotAct = ReturnType<typeof useBotAct>;

/** Au-delà, la carte ne montrerait plus rien de lisible. */
const MAPPED = 500;
/** Les faits actifs, du plus récent au plus ancien, lus page par page. */
export async function allFacts(bots: BotsStore, bot: string): Promise<Omit<MemoryView, "facts"> & { facts: BotFact[] }> {
  let view = await bots.call({ action: "memory", bot });
  const facts = [...view.facts];
  while (facts.length < Math.min(view.total, MAPPED) && view.facts.length) {
    view = await bots.call({ action: "memory", bot, offset: facts.length });
    facts.push(...view.facts);
  }
  return { ...view, facts };
}
