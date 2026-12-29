import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AppState } from "../../store/state.ts";
import { PinnedWidgets, pinnedWidgets } from "./Widget.tsx";

/** Les widgets épinglés restent à portée du fil, indépendamment du panneau de session. */
export function WidgetsPeek({ state, visible }: { state: AppState; visible: boolean }) {
  const pinned = pinnedWidgets(state).length;
  // Une coupure ne désépingle rien : les widgets perdus comptent encore, et leur retour, un par un, n'en fait pas de nouveaux.
  const pinnedIds = () => Object.values(state.widgets).filter(widget => widget.pinned).map(widget => widget.id);
  const ids = pinnedIds();
  const [open, setOpen] = useState(false);
  const [widget, setWidget] = useState<string>();
  const known = useRef<string[]>([]);
  // Dans le même passage que l'apparition de l'onglet : un choix fait dès qu'il se voit n'est pas remplacé après coup.
  useLayoutEffect(() => {
    const added = ids.filter(id => !known.current.includes(id));
    if (added.length) { setOpen(true); setWidget(added.at(-1)); }
    else if (!ids.length) setOpen(false);
    known.current = ids;
  }, [ids.join(" ")]);
  // Le panneau peut se redessiner seul et montrer un onglet avant ce composant : choisir vaut pour tous les widgets déjà épinglés.
  const choose = (id: string) => { known.current = pinnedIds(); setWidget(id); };
  useEffect(() => {
    if (!open || !visible) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.fullscreenElement) setOpen(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open, visible]);
  if (!pinned) return null;
  return (
    <div class="peek">
      <button class={`btn peek-toggle ${open ? "on" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>Widgets · {pinned}</button>
      {open && <PinnedWidgets state={state} selected={widget} onSelect={choose} onClose={() => setOpen(false)} />}
    </div>
  );
}
