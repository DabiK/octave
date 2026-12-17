import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { DETAIL_WIDTH, detailKey } from "../../preferences/detail-width.ts";
import type { DetailWidthControl } from "../../preferences/detail-width.ts";

/**
 * Poignée sur le bord gauche du détail de la vue Variables : glisser, flèches du clavier, double-clic pour la largeur d'origine.
 * Elle mesure la zone qui la contient (liste et détail) : la fenêtre et la barre latérale en changent la largeur.
 */
export function DetailResizer({ control }: { control: DetailWidthControl }) {
  const handle = useRef<HTMLDivElement>(null);
  const [container, setContainer] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [, redraw] = useState(0);
  useEffect(() => control.subscribe(() => redraw(tick => tick + 1)), [control]);
  // Mesurée avant le premier affichage, puis à chaque changement de taille.
  useLayoutEffect(() => {
    const zone = handle.current?.parentElement;
    if (!zone) return;
    setContainer(zone.clientWidth);
    const observer = new ResizeObserver(() => setContainer(zone.clientWidth));
    observer.observe(zone);
    return () => observer.disconnect();
  }, []);
  const zone = () => handle.current?.parentElement?.clientWidth ?? container;
  // Relâchement, annulation ou capture perdue : sans effet si aucun glissement n'est en cours.
  const end = () => {
    setDragging(false);
    control.end();
  };
  return (
    <div ref={handle} class={`detail-resizer ${dragging ? "dragging" : ""}`} role="separator" aria-orientation="vertical" aria-label="Largeur du détail de la variable"
      aria-valuemin={DETAIL_WIDTH.min} aria-valuemax={control.max(container)} aria-valuenow={control.get(container)} tabIndex={0}
      title="Glisser pour élargir ou resserrer le détail · double-clic : largeur d’origine"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        control.begin(event.clientX, zone());
        setDragging(true);
      }}
      onPointerMove={event => control.move(event.clientX)}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onDblClick={() => control.reset()}
      onKeyDown={event => {
        const width = zone();
        const next = detailKey(event.key, control.get(width));
        if (next === undefined) return;
        event.preventDefault();
        control.set(next, width);
      }} />
  );
}
