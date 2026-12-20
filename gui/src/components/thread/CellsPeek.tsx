import { useEffect, useId, useRef, useState } from "preact/hooks";
import { WorkflowPanel } from "./WorkflowPanel.tsx";
import { useWorkflows } from "../../store/workflows.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import { plural } from "../../lib/format.ts";
import { useNow } from "../../hooks/index.ts";
import { peekCells } from "../../store/state.ts";
import type { AppState } from "../../store/state.ts";
import { CellCode, CellOutput, cellState, foldAttributes } from "./CellParts.tsx";
import { ChevronDown, ChevronRight } from "../content/icons.tsx";
import { PinnedWidgets, pinnedWidgets } from "./Widget.tsx";

/** Accès rapide aux cellules de l'agent affiché, flottant en haut à droite du fil. Chaque cellule se déplie sur place. */
export function CellsPeek({ state, agentId, onOpenCells, launcher, visible }: { launcher?: Launcher; visible: boolean; state: AppState; agentId: string; onOpenCells(agentId: string, cell?: string): void }) {
  const [panel, setPanel] = useState<"cells" | "workflows" | "widgets">();
  // Un widget nouvellement épinglé (par l'agent ou dans le fil) ouvre son panneau et s'y affiche. Après une reconnexion,
  // le moteur renvoie les widgets ouverts : celui qu'on regardait, s'il en est, reste affiché.
  const pinnedIds = pinnedWidgets(state).map(widget => widget.id);
  const pinned = pinnedIds.length;
  const [widget, setWidget] = useState<string>();
  const previousPinned = useRef<string[]>([]);
  useEffect(() => {
    const added = pinnedIds.filter(id => !previousPinned.current.includes(id));
    if (added.length) { setPanel("widgets"); setWidget(shown => shown && added.includes(shown) ? shown : added.at(-1)); }
    else if (!pinned && panel === "widgets") setPanel(undefined);
    previousPinned.current = pinnedIds;
  }, [pinnedIds.join(" ")]);
  const shown = panel === "cells";
  const tracking = panel === "workflows";
  const workflows = useWorkflows(visible ? launcher : undefined, tracking, state.session?.activity === "turn");
  const count = workflows.data?.runs.length;
  const active = workflows.data?.runs.filter(run => run.status === "running").length ?? 0;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const ids = useId();
  const cells = peekCells(state, agentId);
  const running = cells.some(cell => cell.status === "running");
  const now = useNow(shown && running);
  useEffect(() => {
    if (!panel || !visible) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setPanel(undefined); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [panel, visible]);
  const inspect = (agent: string, key?: string) => {
    setPanel(undefined);
    onOpenCells(agent, key);
  };
  const errors = cells.filter(cell => cell.status === "error").length;
  const all = (value: boolean) => setOpen(Object.fromEntries(cells.map(cell => [cell.key, value])));
  return (
    <div class="peek">
      <div class="peek-actions">
      {pinned > 0 && <button class={`btn peek-toggle ${panel === "widgets" ? "on" : ""}`} aria-expanded={panel === "widgets"}
        onClick={() => setPanel(panel === "widgets" ? undefined : "widgets")}>Widgets · {pinned}</button>}
      {launcher && <button class={`btn peek-toggle ${tracking ? "on" : ""}`} aria-expanded={tracking}
        onClick={() => setPanel(tracking ? undefined : "workflows")}>
        {active > 0 && <span class="peek-dot" aria-hidden="true" />}Workflows{count !== undefined ? " · " + count : ""}
      </button>}
      <button class={`btn peek-toggle ${shown ? "on" : ""}`} aria-expanded={shown} onClick={() => setPanel(shown ? undefined : "cells")}>
        {running && <span class="peek-dot" aria-hidden="true" />}Cells · {cells.length}{errors ? ` · ${plural(errors, "error")}` : ""}
      </button>
      </div>
      {panel === "widgets" && <PinnedWidgets state={state} selected={widget} onSelect={setWidget} onClose={() => setPanel(undefined)} />}
      {tracking && <WorkflowPanel state={state} {...workflows} onClose={() => setPanel(undefined)} />}
      {shown && (
        <section class="peek-panel" aria-label="Agent cells">
          <div class="peek-bar">
            <button class="link" onClick={() => all(true)}>Expand all</button>
            <button class="link" onClick={() => all(false)}>Collapse all</button>
            <span class="grow" />
            <button class="link" onClick={() => inspect(agentId === "main" ? "" : agentId)}>Cells view</button>
          </div>
          <div class="peek-list">
            {cells.length === 0 && <p class="muted small">No cells yet.</p>}
            {cells.map(cell => {
              const unfolded = open[cell.key] ?? false;
              const bad = cell.status === "error";
              const fold = foldAttributes(`${ids}-${cell.key}`, unfolded);
              return (
                <div key={cell.key} class={`step ${unfolded ? "open" : ""} ${bad ? "bad" : ""}`}>
                  <button class="step-head" {...fold.head} onClick={() => setOpen({ ...open, [cell.key]: !unfolded })}>
                    <span class="chevron">{unfolded ? <ChevronDown /> : <ChevronRight />}</span>
                    <span class="ellipsis">Cell {cell.number}{bad ? " failed" : ""}{cell.label ? ` · ${cell.label}` : ""}</span>
                    <span class="step-meta">{cellState(cell, now)}</span>
                  </button>
                  {unfolded && (
                    <div class="step-body" {...fold.body}>
                      <CellCode cell={cell} />
                      <CellOutput cell={cell} />
                      <button class="link" onClick={() => inspect(cell.agentId, cell.key)}>Open in Cells</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
