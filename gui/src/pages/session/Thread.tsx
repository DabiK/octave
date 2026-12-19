import { useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { formatDuration, plural, retryNotice } from "../../lib/format.ts";
import { compactionNote } from "../../lib/context.ts";
import { useNow } from "../../hooks/index.ts";
import type { HistorySegment } from "../../store/lineage.ts";
import type { AgentInfo, AppState, Cell, QuestionItem, ThreadItem } from "../../store/state.ts";
import { CellCode, CellOutput, cellState, foldAttributes } from "../../components/thread/CellParts.tsx";
import { CopyButton } from "../../components/content/CopyButton.tsx";
import { Markdown } from "../../components/content/Markdown.tsx";
import { Branch, ChevronDown, ChevronRight, Warning } from "../../components/content/icons.tsx";
import { WidgetCard } from "../../components/thread/Widget.tsx";
import { wakeLine } from "../../store/widget-labels.ts";

interface Props {
  state: AppState;
  live: boolean;
  /** Phrase d'attente quand le fil est vide. */
  waiting?: string;
  onOpenCells(agentId: string, cell?: string): void;
  /** Agent dont on lit la conversation ; la session elle-même par défaut. */
  agentId?: string;
  /** Fils des sessions reprises, du plus ancien au plus récent, montrés au-dessus de celui de la session. */
  history?: HistorySegment[];
  /** Avis au-dessus de ces fils : lecture en cours, ou fil plus ancien indisponible. */
  historyNote?: string;
}

function CellStep({ cell, now, onOpen }: { cell: Cell; now: number; onOpen?: () => void }) {
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? cell.status === "running";
  const bad = cell.status === "error";
  const title = `Cellule ${cell.number}${bad ? " en erreur" : ""}${cell.label ? ` · ${cell.label}` : ""}`;
  const fold = foldAttributes(useId(), open);
  return (
    <div class={`step ${open ? "open" : ""} ${bad ? "bad" : ""}`}>
      <button class="step-head" {...fold.head} onClick={() => setChosen(!open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="ellipsis">{title}</span>
        <span class="step-meta">{cellState(cell, now)}</span>
      </button>
      {open && (
        <div class="step-body" {...fold.body}>
          <CellCode cell={cell} />
          <CellOutput cell={cell} />
          {onOpen && <button class="link" onClick={onOpen}>Ouvrir dans Cellules</button>}
        </div>
      )}
    </div>
  );
}

/** Réflexion lisible d'un message : repliée par défaut pour ne pas noyer le fil, dépliable à la demande. */
function ThinkingStep({ item }: { item: Extract<ThreadItem, { kind: "thinking" }> }) {
  const [open, setOpen] = useState(false);
  const fold = foldAttributes(useId(), open);
  const words = useMemo(() => item.text.split(/\s+/).filter(Boolean).length, [item.text]);
  return (
    <div class={`step thinking ${open ? "open" : ""}`}>
      <button class="step-head" {...fold.head} onClick={() => setOpen(!open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="ellipsis">Réflexion</span>
        <span class="step-meta">{item.live ? "en cours" : item.partial ? "incomplète" : plural(words, "mot")}</span>
      </button>
      {open && (
        <div class="step-body" {...fold.body}>
          <Markdown text={item.text} class="thinking-text" />
          <span class="muted small">Reçue en direct : le journal ne la garde pas, elle disparaît au rechargement de la page.</span>
        </div>
      )}
    </div>
  );
}

function Delegation({ agent }: { agent: AgentInfo }) {
  const [open, setOpen] = useState(false);
  const fold = foldAttributes(useId(), open);
  return (
    <div class={`step ${open ? "open" : ""}`}>
      <button class="step-head" {...fold.head} onClick={() => setOpen(!open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="ellipsis">{agent.kind === "fork" ? "A ouvert la branche" : "A délégué à"} {agent.name}</span>
        <span class="step-meta">{agent.model}</span>
      </button>
      {open && <div class="step-body" {...fold.body}><p class="pre-wrap small">{agent.objective || "Objectif non journalisé."}</p></div>}
    </div>
  );
}

const outcome = { done: "a terminé", error: "a échoué", cancelled: "a été annulé", running: "travaille" } as const;
const remise: Record<string, string> = { done: "remise complète", partial: "remise partielle", blocked: "remise bloquée" };

function Handoff({ agent, onOpenCells }: { agent: AgentInfo; onOpenCells?: () => void }) {
  const bad = agent.status === "error";
  const facts = [
    agent.resultStatus ? remise[agent.resultStatus] ?? agent.resultStatus : "sans remise structurée",
    agent.checks ? plural(agent.checks.length, "vérification déclarée", "vérifications déclarées") : undefined,
    agent.durationMs !== undefined ? formatDuration(agent.durationMs) : undefined,
  ].filter(Boolean).join(" · ");
  return (
    <article class={`card ${bad ? "bad" : ""}`} aria-label={`Remise de ${agent.name}`}>
      <span class={bad ? "bad-icon" : "muted"}>{bad ? <Warning /> : <Branch />}</span>
      <div class="card-text">
        <span>{agent.name} {outcome[agent.status]}</span>
        <span class="sub">{facts}</span>
        {bad && agent.error ? <span class="sub pre-wrap">{agent.error}</span> : null}
        {agent.remaining?.length ? <span class="sub">À suivre : {agent.remaining.join(" ; ")}</span> : null}
        {agent.kind === "fork" && <span class="sub">Diff et intégration : onglet Branches, pendant le tour.</span>}
      </div>
      {onOpenCells && <button class="btn" onClick={onOpenCells}>Voir ses cellules</button>}
    </article>
  );
}

function QuestionHistory({ item }: { item: QuestionItem }) {
  if (item.state === "open") return null;
  const label = item.state === "answered" ? "Réponse transmise" : item.state === "expired" ? "Question expirée sans réponse" : "Question close pendant la coupure";
  return <div class="aside"><span class="chevron"><ChevronRight /></span>{label} : « {item.text} »</div>;
}

function Remise({ item }: { item: Extract<ThreadItem, { kind: "assistant" }> }) {
  const task = item.task;
  if (!task) return null;
  return (
    <div class="aside column">
      <span>Remise · {remise[task.status] ?? task.status}</span>
      {task.checks.length > 0 && <span>Vérifications déclarées : {task.checks.join(" ; ")}</span>}
      {task.remaining.length > 0 && <span>À suivre : {task.remaining.join(" ; ")}</span>}
    </div>
  );
}

/**
 * Un élément du fil. `state` : la session à laquelle il appartient. `archived` : fil d'une session reprise depuis,
 * relu dans son journal ; ses cellules et ses remises ne s'ouvrent pas dans les vues de la session.
 */
function threadItem(item: ThreadItem, { state, main, agentId, now, onOpenCells, archived }: {
  state: AppState; main: boolean; agentId: string; now: number; onOpenCells?: (agentId: string, cell?: string) => void; archived: boolean;
}) {
  switch (item.kind) {
    case "user": return (
      <div key={item.key} class="turn user">
        <article class="bubble" aria-label={main ? "Ton message" : "Consigne"}>
          {item.steer && <div class="muted small">Réorientation pendant le tour</div>}
          <span class="pre-wrap">{item.text}</span>
          {item.truncated && <div class="muted small">Extrait du journal</div>}
        </article>
        <div class="msg-actions"><CopyButton text={item.text} label={item.truncated ? "Copier l’extrait" : "Copier le message"} /></div>
      </div>
    );
    case "assistant": return (
      <div key={item.key} class="column gap turn assistant">
        <Markdown text={item.text} label="Réponse" />
        {item.truncated && <div class="muted small">{main && !archived ? "Extrait du journal : la réponse complète arrive avec la fin du tour." : "Extrait du journal."}</div>}
        {item.text.trim() && <div class="msg-actions"><CopyButton text={item.text} label={item.truncated ? "Copier l’extrait" : "Copier la réponse"} /></div>}
        <Remise item={item} />
      </div>
    );
    case "cell": {
      const cell = state.cells[item.cell];
      return cell ? <CellStep key={item.key} cell={cell} now={now} onOpen={onOpenCells && (() => onOpenCells(main ? "" : agentId, cell.key))} /> : null;
    }
    case "delegation": {
      const agent = state.agents[item.agentId];
      return agent ? <Delegation key={item.key} agent={agent} /> : null;
    }
    case "handoff": {
      const agent = state.agents[item.agentId];
      return agent ? <Handoff key={item.key} agent={agent} onOpenCells={onOpenCells && (() => onOpenCells(agent.id))} /> : null;
    }
    case "question": return <QuestionHistory key={item.key} item={item} />;
    case "notification": return <div key={item.key} class="aside">{item.text}</div>;
    case "widget": return <WidgetCard key={item.key} state={state} id={item.id} />;
    case "wake": return (
      <div key={item.key} class="aside" role="note" aria-label="Tour lancé par un widget">
        {wakeLine(item.widgets.map(({ id, events }) => ({ title: state.widgets[id]?.title ?? id, events })))}
      </div>
    );
    case "failure": return (
      <div key={item.key} class="card bad" role={archived ? undefined : "alert"}>
        <span class="bad-icon"><Warning /></span>
        <div class="card-text">
          <span>Le tour s’est arrêté</span>
          <span class="sub pre-wrap">{item.reason}</span>
          {!archived && <span class="sub">L’historique et l’état Python sont conservés tant que la session reste ouverte.</span>}
        </div>
      </div>
    );
    case "interrupted": return <div key={item.key} class="aside">{item.lost || archived ? "Tour interrompu." : "Tour interrompu. L’historique et l’état Python sont conservés."}</div>;
    case "note": return <div key={item.key} class="aside">{item.text}</div>;
    case "thinking": return <ThinkingStep key={item.key} item={item} />;
    case "compaction": return <div key={item.key} class="aside">{compactionNote(item)}</div>;
  }
}

export function Thread({ state, live, waiting, onOpenCells, agentId = "main", history = [], historyNote }: Props) {
  const main = agentId === "main", who = state.agents[agentId];
  const items = main ? state.thread : state.conversations[agentId] ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const running = state.cellOrder.some(key => state.cells[key]?.status === "running");
  const now = useNow(running);
  const streaming = state.streaming[agentId];
  // Une réflexion en cours dit déjà que l'agent réfléchit.
  const thinking = items.some(item => item.kind === "thinking" && item.live);
  // Un autre agent ouvert repart du bas de son fil, quelle que soit la position lue dans le précédent.
  const shown = useRef(agentId);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (shown.current !== agentId) { shown.current = agentId; pinned.current = true; }
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  });
  const empty = items.length === 0 && !streaming && !(main && (history.some(segment => segment.state.thread.length > 0) || historyNote));
  // Fils des sessions reprises : les éléments sans widget restent mémorisés sur la lignée, et chaque widget suit l'état
  // vivant au rendu, sinon son repère mémorisé ; sans hôte de widgets (session passée), les leurs restent des repères ;
  // sans `onOpenCells`, leurs cellules ne s'ouvrent pas dans Cellules.
  const earlierNodes = useMemo(() => history.map(segment => ({
    segment,
    nodes: segment.state.thread.map(item => item.kind === "widget" ? null
      : threadItem(item, { state: segment.state, main: true, agentId: "main", now: 0, archived: true })),
    markers: new Map(segment.state.thread.flatMap(item => item.kind === "widget"
      ? [[item.key, threadItem(item, { state: segment.state, main: true, agentId: "main", now: 0, archived: true })] as const]
      : [])),
  })), [history]);
  const earlierWidgetIds = useMemo(
    () => new Set(history.flatMap(segment => segment.state.thread.flatMap(item => item.kind === "widget" ? [item.id] : []))),
    [history],
  );
  const shownInHistory = new Set([...earlierWidgetIds].filter(id => state.widgets[id] !== undefined));
  const earlier = earlierNodes.length === 0 ? null : (
    <>
      {earlierNodes.map(({ segment, nodes, markers }) => (
        <div key={segment.id} class="thread-earlier" role="group" aria-label="Avant la reprise">
          {segment.truncated && <div class="aside">Début de cette session non relu : son journal est trop long.</div>}
          {segment.state.thread.map((item, index) => {
            if (item.kind !== "widget") return nodes[index];
            const widget = state.widgets[item.id];
            return widget ? <WidgetCard key={item.key} state={state} id={item.id} /> : markers.get(item.key) ?? null;
          })}
        </div>
      ))}
    </>
  );
  // Un widget déjà rendu dans l'historique n'apparaît pas une seconde fois en fin de fil courant.
  const visibleItems = main ? items.filter(item => !(item.kind === "widget" && shownInHistory.has(item.id))) : items;
  return (
    <div class="scroll" ref={scroller} onScroll={event => {
      const element = event.currentTarget;
      pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    }}>
      <section class="thread" aria-label="Fil">
        {empty && (
          <div class="empty">
            <div>{waiting ?? (main ? "Aucun message pour l’instant" : "Aucun message de cet agent pour l’instant")}</div>
            {!waiting && main && <div class="sub">Écris ci-dessous pour lancer le premier tour.</div>}
          </div>
        )}
        {main && historyNote && <div class="aside" role="status">{historyNote}</div>}
        {main && earlier}
        {visibleItems.map(item => threadItem(item, { state, main, agentId, now, onOpenCells, archived: false }))}
        {main && state.pendingSteers.map(item => (
          <div key={item.key} class="bubble pending" role="status">
            <div class="muted small">Réorientation en attente · l’agent la lira à sa prochaine décision, après la cellule en cours</div>
            <span class="pre-wrap">{item.text}</span>
          </div>
        ))}
        {streaming && <div aria-live="off"><Markdown text={streaming} class="streaming" label="Réponse en cours" /></div>}
        {who?.retry && live ? <div class="aside" role="status">{retryNotice(who.retry)}</div> : <>
          {main && state.session?.activity === "turn" && !streaming && !running && !thinking && live && <div class="aside">Réflexion…</div>}
          {!main && who?.status === "running" && !streaming && live && <div class="aside">{who.name} travaille…</div>}
        </>}
      </section>
    </div>
  );
}
