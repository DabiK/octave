import { useEffect, useRef, useState } from "preact/hooks";
import { SIDEBAR_WIDTH, sidebarKey } from "../sidebar-width.ts";
import type { SidebarWidthControl } from "../sidebar-width.ts";

/** Poignée sur le bord droit de la barre latérale : glisser, flèches du clavier, double-clic pour la largeur d'origine. */
export function SidebarResizer({ control }: { control: SidebarWidthControl }) {
  const [width, setWidth] = useState(control.get());
  const drag = useRef<{ x: number; width: number } | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  useEffect(() => control.subscribe(setWidth), [control]);
  const end = () => {
    if (!drag.current) return;
    drag.current = undefined;
    setDragging(false);
    control.set(control.get());
  };
  return (
    <div class={`sidebar-resizer ${dragging ? "dragging" : ""}`} role="separator" aria-orientation="vertical" aria-label="Largeur de la barre latérale"
      aria-valuemin={SIDEBAR_WIDTH.min} aria-valuemax={SIDEBAR_WIDTH.max} aria-valuenow={width} tabIndex={0}
      title="Glisser pour élargir ou resserrer · double-clic : largeur d’origine"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: control.get() };
        setDragging(true);
      }}
      onPointerMove={event => { if (drag.current) control.preview(drag.current.width + event.clientX - drag.current.x); }}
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
