import { useLayoutEffect, useRef } from "preact/hooks";
import { particles } from "./particles.ts";
import type { Berth, Speck as Kind } from "./particles.ts";
import type { Role } from "./motion.ts";

/**
 * Emplacement du logo en particules : la feuille de style lui donne sa place et sa taille. `id` : ce que montre la vue.
 * `still` : un tour court, le logo s'immobilise et pâlit.
 */
export function LogoBerth({ role, id, still = false }: { role: Role; id: string; still?: boolean }) {
  const element = useRef<HTMLSpanElement>(null);
  const berth = useRef<Berth | undefined>(undefined);
  useLayoutEffect(() => {
    berth.current = { element: element.current!, role, id, still };
    return particles.moor(berth.current);
  }, [role]);
  useLayoutEffect(() => { particles.shift(berth.current!, { id, still }); }, [id, still]);
  return <span ref={element} class={`logo-berth ${role}`} aria-hidden="true" />;
}

/** Marque qu'une vue change : quand `id` change, un front de grains traverse l'élément qui contient ce repère. */
export function Passage({ id }: { id: string }) {
  const element = useRef<HTMLSpanElement>(null), before = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (before.current !== id && element.current?.parentElement) particles.sweep(element.current.parentElement);
    before.current = id;
  }, [id]);
  return <span ref={element} hidden />;
}

/** Petit dessin animé dans le texte : bille d'état (« orb »), filet d'une cellule en cours (« stream »), logo d'attente (« logo »). */
export function Speck({ kind }: { kind: Kind }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => particles.speck(canvas.current!, kind), [kind]);
  return <canvas ref={canvas} class={`speck ${kind}`} aria-hidden="true" />;
}
