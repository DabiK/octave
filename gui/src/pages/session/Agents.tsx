import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useNow, useStreamingText } from "../../hooks/index.ts";
import { ago, formatDuration, plural } from "../../lib/format.ts";
import { working } from "../../store/state.ts";
import type { AgentInfo, AppState } from "../../store/state.ts";
import type { Store } from "../../store/store.ts";
import { agentRows } from "../../store/sessions.ts";
import { ChevronRight } from "../../components/content/icons.tsx";
import { AgentMark, AgentStatus, answerPreview } from "../../components/thread/AgentResult.tsx";
import { Thread } from "./Thread.tsx";
import { Speck } from "../../particles/Particles.tsx";
import "./agents.css";

/** Seul le fond s’étire. Le texte garde sa taille et sa netteté pendant les changements de largeur. */
function CapsuleSurface() {
  const surface = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = surface.current!;
    let width = 0, height = 0;
    const observer = new ResizeObserver(() => {
      const nextWidth = node.offsetWidth, nextHeight = node.offsetHeight;
      if (width && height && nextWidth && nextHeight && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        node.getAnimations().forEach(animation => animation.cancel());
        node.animate([{ transform: `scale(${width / nextWidth}, ${height / nextHeight})` }, { transform: "scale(1)" }],
          { duration: 360, easing: "cubic-bezier(.2,.85,.25,1.08)" });
      }
      width = nextWidth;
      height = nextHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return <span ref={surface} class="agent-surface" aria-hidden="true" />;
}

export function AgentCapsule({ state, onOpen }: { state: AppState; onOpen(): void }) {
  const active = agentRows(state).filter(working);
  const latest = state.lastSettledAgent;
  const [dismissed, setDismissed] = useState<string>();
  useEffect(() => {
    if (!latest) { setDismissed(undefined); return; }
    const timer = window.setTimeout(() => setDismissed(latest), 2600);
    return () => clearTimeout(timer);
  }, [latest]);
  const last = latest && latest !== dismissed ? state.agents[latest] : undefined;
  const shown = active.length ? active : last ? [last] : [];
  if (!shown.length || state.replaying) return null;
  return (
    <div class={`agent-island${active.length ? "" : " settling"}`}>
      <button class="agent-capsule" onClick={onOpen} aria-label={`Show agents · ${shown.map(a => a.name).join(", ")} · ${active.length} running`}>
        <CapsuleSurface />
        {active.length > 0 && <Speck kind="logo" />}
        <span class="agent-names">{shown.map(agent => <span key={agent.id} class="agent-chip">
          <AgentMark agent={agent} /><span>{agent.name}</span>
        </span>)}</span>
        {active.length ? <span class="agent-count">{active.length} running</span> : <AgentStatus agent={last!} />}
        <ChevronRight />
      </button>
    </div>
  );
}

function preview(state: AppState, agent: AgentInfo): string {
  const items = state.conversations[agent.id] ?? [];
  if (working(agent)) {
    const latest = items.at(-1);
    return state.streaming[agent.id] || (latest?.kind === "cell" && state.cells[latest.cell]?.label) || agent.objective || agent.model;
  }
  const message = items.findLast(item => item.kind === "assistant");
  return agent.error || answerPreview(agent) || agent.remaining?.[0] || message?.text || agent.objective || agent.model;
}

const cleanPreview = (text: string) => text.replace(/^#+\s*|\*\*/g, "");

function StreamingPreview({ store, id }: { store: Store; id: string }) {
  return <>{cleanPreview(useStreamingText(store, id) ?? "")}</>;
}

interface Props {
  store?: Store;
  state: AppState;
  agentId?: string;
  live: boolean;
  onSelect(id?: string): void;
  onOpenCells?(id: string, key?: string): void;
}

export function Agents({ store, state, agentId, live, onSelect, onOpenCells }: Props) {
  const agent = agentId && Object.hasOwn(state.agents, agentId) ? state.agents[agentId] : undefined;
  const now = useNow(!agent && live, 30_000);
  const back = useRef<HTMLButtonElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (agentId) back.current?.focus({ preventScroll: true });
    else if (previous.current) {
      const rows = list.current?.querySelectorAll<HTMLButtonElement>("[data-worker]");
      Array.from(rows ?? []).find(row => row.dataset.worker === previous.current)?.focus();
    }
    previous.current = agentId;
  }, [agentId, agent?.id]);
  const rows = agentRows(state);
  const children = agent ? rows.filter(row => row.parentId === agent.id) : [];
  const parent = agent?.parentId && agent.parentId !== "main" ? state.agents[agent.parentId] : undefined;
  if (agent) return (
    <div class="view agent-detail">
      <nav class="agent-path" aria-label="Agent path">
        <button ref={back} onClick={() => onSelect()}>All agents</button>
        {parent && <><ChevronRight /><button title={parent.name} onClick={() => onSelect(parent.id)}>{parent.name}</button></>}
        <ChevronRight /><span aria-current="page" title={agent.name}>{agent.name}</span>
      </nav>
      <header class="agent-heading">
        <AgentMark agent={agent} />
        <div class="agent-identity">
          <h2>{agent.name}</h2>
          <div class="agent-meta"><AgentStatus agent={agent} />{agent.durationMs !== undefined && <span>{formatDuration(agent.durationMs)}</span>}
            <span>{agent.model}</span></div>
        </div>
        {onOpenCells && agent.cells > 0 && <button class="btn" onClick={() => onOpenCells(agent.id)}>{plural(agent.cells, "cell")}</button>}
      </header>
      {children.length > 0 && <nav class="agent-children" aria-label="Subagents">
        <div>Subagents · {children.length}</div>
        {children.map(child => (
          <button key={child.id} onClick={() => onSelect(child.id)}>
            <AgentMark agent={child} /><span class="agent-name">{child.name}</span>
            <AgentStatus agent={child} /><ChevronRight />
          </button>
        ))}
      </nav>}
      <Thread key={agent.id} store={store} state={state} agentId={agent.id} live={live} onOpenCells={onOpenCells} onOpenAgent={onSelect} />
      <div class="agent-foot">Read only · Instructions come from {parent?.name ?? "the main session"}</div>
    </div>
  );
  const counts = new Map<string, number>();
  for (const row of rows) if (row.parentId) counts.set(row.parentId, (counts.get(row.parentId) ?? 0) + 1);
  const active = rows.filter(working);
  const finished = rows.filter(a => !working(a)).reverse().sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
  const group = (label: string, agents: AgentInfo[]) => agents.length > 0 && (
    <section aria-label={label}>
      <h2>{label} · {agents.length}</h2>
      {agents.map(item => {
        const parent = item.parentId && item.parentId !== "main" ? state.agents[item.parentId] : undefined;
        return (
          <button key={item.id} data-worker={item.id} class="agent-row" onClick={() => onSelect(item.id)}>
            <AgentMark agent={item} />
            <span class="agent-identity">
              <span class="agent-name">{item.name}</span>
              <span class="agent-preview">{store && working(item) && state.streaming[item.id]
                ? <StreamingPreview store={store} id={item.id} /> : cleanPreview(preview(state, item))}</span>
              {parent && <span class="agent-parent">From {parent.name}</span>}
              {counts.has(item.id) && <span class="agent-parent">{plural(counts.get(item.id)!, "subagent")}</span>}
            </span>
            <span class="agent-timing"><AgentStatus agent={item} />
              {item.endedAt ? ago(item.endedAt, now) : item.cells ? plural(item.cells, "cell") : null}
            </span>
          </button>
        );
      })}
    </section>
  );
  return (
    <div class="scroll agent-list" ref={list}>
      {group("Running", active)}
      {group("Completed", finished)}
      {!rows.length && <div class="empty">No agents in this session yet.</div>}
    </div>
  );
}
