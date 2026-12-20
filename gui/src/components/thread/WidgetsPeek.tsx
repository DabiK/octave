import { useEffect, useRef, useState } from "preact/hooks";
import type { AppState } from "../../store/state.ts";
import { PinnedWidgets, pinnedWidgets } from "./Widget.tsx";

/** Les widgets épinglés restent à portée du fil, indépendamment du panneau de session. */
export function WidgetsPeek({ state, visible }: { state: AppState; visible: boolean }) {
  const pinnedIds = pinnedWidgets(state).map(widget => widget.id);
  const pinned = pinnedIds.length;
  const [open, setOpen] = useState(false);
  const [widget, setWidget] = useState<string>();
  const previousPinned = useRef<string[]>([]);
  useEffect(() => {
    const added = pinnedIds.filter(id => !previousPinned.current.includes(id));
    if (added.length) { setOpen(true); setWidget(shown => shown && added.includes(shown) ? shown : added.at(-1)); }
    else if (!pinned) setOpen(false);
    previousPinned.current = pinnedIds;
  }, [pinnedIds.join(" ")]);
  useEffect(() => {
    if (!open || !visible) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open, visible]);
  if (!pinned) return null;
  return (
    <div class="peek">
      <button class={`btn peek-toggle ${open ? "on" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>Widgets · {pinned}</button>
      {open && <PinnedWidgets state={state} selected={widget} onSelect={setWidget} onClose={() => setOpen(false)} />}
    </div>
  );
}
