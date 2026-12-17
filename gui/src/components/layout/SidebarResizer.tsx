import { useEffect, useState } from "preact/hooks";
import { SIDEBAR_WIDTH, sidebarKey } from "../../preferences/sidebar-width.ts";
import type { SidebarWidthControl } from "../../preferences/sidebar-width.ts";

/** Poignée sur le bord droit de la barre latérale : glisser, flèches du clavier, double-clic pour la largeur d'origine. */
export function SidebarResizer({ control }: { control: SidebarWidthControl }) {
  const [, redraw] = useState(0);
  const [dragging, setDragging] = useState(false);
  useEffect(() => control.subscribe(() => redraw(tick => tick + 1)), [control]);
  // La largeur affichée et sa borne suivent la fenêtre ; la préférence gardée ne change pas.
  useEffect(() => {
    const refit = () => control.refit();
    addEventListener("resize", refit);
    return () => removeEventListener("resize", refit);
  }, [control]);
  // Relâchement, annulation ou capture perdue : sans effet si aucun glissement n'est en cours.
  const end = () => {
    setDragging(false);
    control.end();
  };
  return (
    <div class={`sidebar-resizer ${dragging ? "dragging" : ""}`} role="separator" aria-orientation="vertical" aria-label="Largeur de la barre latérale"
      aria-valuemin={SIDEBAR_WIDTH.min} aria-valuemax={control.max()} aria-valuenow={control.get()} tabIndex={0}
      title="Glisser pour élargir ou resserrer · double-clic : largeur d’origine"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        control.begin(event.clientX);
        setDragging(true);
      }}
      onPointerMove={event => control.move(event.clientX)}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onDblClick={() => control.reset()}
      onKeyDown={event => {
        const next = sidebarKey(event.key, control.get());
        if (next === undefined) return;
        event.preventDefault();
        control.set(next);
      }} />
  );
}
