import { useLayoutEffect, useRef } from "preact/hooks";
import { particles } from "./particles.ts";
import type { Berth, Layer, Speck as Kind } from "./particles.ts";
import type { Role } from "./motion.ts";

/**
 * Emplacement du logo en particules : la feuille de style lui donne sa place et sa taille. `id` : ce que montre la vue.
 * `busy` : un tour court, le logo ralentit et pâlit. `plain` : une vue sobre, où le logo change de place en s'éteignant.
 * `layer` : ce que la vue dessine avec lui. `frame` : sélecteur de la zone qui défile autour de lui.
 */
export function LogoBerth({ role, id, busy = false, plain = false, layer, frame }: { role: Role; id: string; busy?: boolean; plain?: boolean; layer?: Layer; frame?: string }) {
  const element = useRef<HTMLSpanElement>(null);
  const berth = useRef<Berth | undefined>(undefined);
  useLayoutEffect(() => {
    berth.current = { element: element.current!, role, id, busy, plain, layer, frame: frame && element.current!.closest(frame) || undefined };
    return particles.moor(berth.current);
  }, [role]);
  useLayoutEffect(() => { particles.shift(berth.current!, { id, busy }); }, [id, busy]);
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
