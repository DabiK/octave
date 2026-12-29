import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Braces, Branch, Chat, Close, Expand, Folder, Layers, PanelRight, People, Plus, Prompt, Restore, Workflow } from "../content/icons.tsx";
import { Passage } from "../../particles/Particles.tsx";
import type { PanelTab, PanelView } from "../../app/panel-tabs.ts";

const views = {
  cells: ["Cells", Prompt], agents: ["Agents", People], files: ["Files", Folder], workflows: ["Workflows", Workflow],
  variables: ["Variables", Braces], lots: ["Lots", Layers], branches: ["Branches", Branch], btw: ["BTW", Chat],
} as const;

export function SessionPanel({ view, hidden, tabs = ["agents"], returnTab, cells, agents, agentsRunning, agentsOnly, files, branches, workflows, btw, onView, onCloseTab, onClose, children }: {
  view: PanelView; hidden?: boolean; tabs?: PanelTab[]; returnTab?: PanelTab; cells: number; agents: number; agentsRunning?: boolean; agentsOnly?: boolean;
  files?: boolean; branches?: number; workflows?: { count?: number; running?: boolean }; btw?: boolean;
  onView(view: PanelView): void; onCloseTab?(tab: PanelTab): void; onClose(): void; children: ComponentChildren;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (hidden) { setExpanded(false); return; }
    active.current?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Une ouverture automatique ne doit pas interrompre la saisie dans le fil.
    if (document.activeElement === document.body) active.current?.focus({ preventScroll: true });
  }, [view, hidden, expanded, tabs.length]);
  const counts: Partial<Record<PanelTab, number | undefined>> = { cells, agents, workflows: workflows?.count, branches };
  const running = (id: PanelTab) => (id === "agents" && agentsRunning) || (id === "workflows" && workflows?.running);
  const available = (Object.keys(views) as PanelTab[]).filter(id =>
    id === "btw" ? btw : id === "files" || id === "workflows" ? files : true);
  const resize = expanded ? "Restore panel" : "Expand panel";
  const choosing = !hidden && view === "panel";
  const closePicker = () => returnTab ? onView(returnTab) : onClose();
  return (
    <aside hidden={hidden} class={`session-panel${expanded ? " expanded" : ""}`} aria-label="Session panel"
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}>
      <header class="panel-bar">
        <nav class="panel-tabs" aria-label="Session views"
          onWheel={event => {
            if (!event.deltaX && !event.ctrlKey) event.currentTarget.scrollLeft += event.deltaY;
          }}
          onKeyDown={event => {
            if (event.altKey || event.metaKey || event.ctrlKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".panel-select"));
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            if (index < 0) return;
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : index + (event.key === "ArrowRight" ? 1 : -1);
            const button = buttons[(next + buttons.length) % buttons.length]!;
            button.focus();
            button.click();
          }}>
          {tabs.map(id => {
            const [label] = views[id];
            return <div key={id} class={`panel-tab${view === id ? " selected" : ""}`}>
              <button ref={view === id ? active : undefined} class="panel-select" aria-label={label} aria-current={view === id ? "page" : "false"}
                onClick={() => onView(id)}>
                {running(id) && <span class="workflow-dot" aria-label="Running" role="img" />}
                {label}{!!counts[id] && <span class="panel-count">{counts[id]}</span>}
              </button>
              {!agentsOnly && <button class="icon-btn tab-close" aria-label={`Close ${label} tab`} title={`Close ${label} tab`}
                onClick={() => onCloseTab?.(id)}><Close /></button>}
            </div>;
          })}
          {choosing && <div class="panel-tab selected new-tab">
            <button ref={active} class="panel-select" onClick={event => event.currentTarget.closest("aside")?.querySelector<HTMLButtonElement>(".panel-card")?.focus()}><Plus />New tab</button>
            <button class="icon-btn tab-close" aria-label="Close new tab" title="Close new tab" onClick={closePicker}><Close /></button>
          </div>}
        </nav>
        {!agentsOnly && !choosing && <button class="icon-btn" aria-label="New tab" title="New tab" onClick={() => onView("panel")}><Plus /></button>}
        <div class="grow" />
        <button class="icon-btn panel-size" aria-label={resize} title={resize} onClick={() => setExpanded(!expanded)}>
          {expanded ? <Restore /> : <Expand />}
        </button>
        <button class="icon-btn" aria-label="Close panel" title="Close panel (Esc)" onClick={onClose}><PanelRight /></button>
      </header>
      {!hidden && <Passage id={view} />}
      {choosing && <div class="panel-start">
        <section aria-label="Open">
          <h2>Open</h2>
          <div class="panel-cards">
            {available.map(id => {
              const [label, Icon] = views[id];
              return <button key={id} class="panel-card" aria-label={label} onClick={() => onView(id)}>
                <span class="panel-card-top"><Icon />
                  {running(id) && <span class="workflow-dot" aria-label="Running" role="img" />}
                  {!!counts[id] && <span class="panel-count">{counts[id]}</span>}
                </span>
                {label}
              </button>;
            })}
          </div>
        </section>
      </div>}
      {children}
    </aside>
  );
}
