import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Close, Expand, Restore } from "../content/icons.tsx";
import type { View } from "../../app/route.ts";

type PanelView = Exclude<View, "thread">;

export function SessionPanel({ view, cells, agents, agentsOnly, files, branches, workflows, btw, onEndBtw, onView, onClose, children }: {
  btw?: boolean; onEndBtw?(): void;
  view: PanelView; cells: number; agents: number; agentsOnly?: boolean; files?: boolean; branches?: number; workflows?: { count?: number; running?: boolean }; onView(view: PanelView): void; onClose(): void; children: ComponentChildren;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { active.current?.focus({ preventScroll: true }); }, []);
  const tab = (id: PanelView, label: string) => (
    <button ref={view === id ? active : undefined} class={`tab ${view === id ? "on" : ""}`}
      aria-current={view === id ? "page" : undefined} onClick={() => onView(id)}>
      {id === "workflows" && workflows?.running && <span class="workflow-dot" aria-hidden="true" />}{label}
    </button>
  );
  const end = view === "btw" && btw && onEndBtw;
  const resize = expanded ? "Restore panel" : "Expand panel";
  return (
    <aside class={`session-panel${expanded ? " expanded" : ""}`} aria-label="Session panel"
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}>
      <header class="panel-bar">
        <nav class="tabs" aria-label="Session views">
          {btw && tab("btw", "BTW")}
          {!agentsOnly && tab("cells", `Cells · ${cells}`)}
          {tab("agents", agents ? `Agents · ${agents}` : "Agents")}
          {!agentsOnly && <>
            {(files || view === "files") && tab("files", "Files")}
            {(workflows || view === "workflows") && tab("workflows", workflows?.count === undefined ? "Workflows" : `Workflows · ${workflows.count}`)}
            {tab("variables", "Variables")}
            {tab("lots", "Lots")}
            {tab("branches", branches ? `Branches · ${branches}` : "Branches")}
          </>}
        </nav>
        <button class="icon-btn panel-size" aria-label={resize} title={resize} onClick={() => setExpanded(!expanded)}>
          {expanded ? <Restore /> : <Expand />}
        </button>
        <button class="icon-btn" aria-label={end ? "End side chat" : "Close panel"} title={end ? "End side chat and erase messages (Esc to hide)" : "Close panel (Esc)"} onClick={end || onClose}><Close /></button>
      </header>
      {children}
    </aside>
  );
}
