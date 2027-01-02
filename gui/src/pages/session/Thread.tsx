import { AgentMark, AgentResult, answerPreview } from "../../components/thread/AgentResult.tsx";
import { createContext, Fragment } from "preact";
import type { ComponentChildren } from "preact";
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { formatDuration, plural, retryNotice, roughDuration } from "../../lib/format.ts";
import { compactionNote } from "../../lib/context.ts";
import { useStreamingText } from "../../hooks/index.ts";
import type { Store } from "../../store/store.ts";
import type { HistorySegment } from "../../store/lineage.ts";
import { working } from "../../store/state.ts";
import { hasProse, imagesOf, keysOf, threadPlan } from "../../store/steps.ts";
import type { Entry, Opened, Step } from "../../store/steps.ts";
import type { AgentInfo, AppState, Cell, CellImage, QuestionItem, ThreadItem, WakeEvent } from "../../store/state.ts";
import type { EngineClient } from "../../protocol/client.ts";
import { BackgroundButton, CellCode, CellOutput, CellDuration, foldAttributes } from "../../components/thread/CellParts.tsx";
import { CopyButton } from "../../components/content/CopyButton.tsx";
import { Markdown } from "../../components/content/Markdown.tsx";
import { ChevronDown, ChevronRight, Warning } from "../../components/content/icons.tsx";
import { Glide } from "../../components/thread/Glide.tsx";
import { WidgetCard } from "../../components/thread/Widget.tsx";
import { ImageDialog, Thumbnails, ViewImage } from "../../components/thread/Thumbnails.tsx";
import { Speck } from "../../particles/Particles.tsx";
import { particles } from "../../particles/particles.ts";
import { eventLine, wakeLine } from "../../store/widget-labels.ts";

interface Props {
  client?: EngineClient;
  store?: Store;
  state: AppState;
  live: boolean;
  updateTarget?: string;
  onUpdateShown?(): void;
  /** Phrase d'attente quand le fil est vide. */
  waiting?: string;
  onOpenCells?(agentId: string, cell?: string): void;
  onOpenAgent?(agentId: string): void;
  /** Agent dont on lit la conversation ; la session elle-même par défaut. */
  agentId?: string;
  /** Fils des sessions reprises, du plus ancien au plus récent, montrés au-dessus de celui de la session. */
  history?: HistorySegment[];
  /** Avis au-dessus de ces fils : lecture en cours, ou fil plus ancien indisponible. */
  historyNote?: string;
}

/** Miniatures d'une ligne : autant que le modèle reçoit d'images à la fois. */
const SHOWN_IMAGES = 4;

/** Ce que la personne a ouvert dans un fil. Gardé au niveau du fil : une ligne change de groupe sans perdre son état. */
interface Folds { opened: Opened; /** `inner` : lignes contenues, refermées avec leur groupe. */ set(key: string, open: boolean, inner?: string[]): void }

/** Une cellule ne s'ouvre et ne se ferme que sur un clic : des cellules courtes feraient sauter le fil à chaque étape. */
function CellStep({ cell, onOpen, client, folds }: { cell: Cell; client?: EngineClient; onOpen?: () => void; folds: Folds }) {
  const open = !!folds.opened[cell.key];
  // Une cellule d'arrière-plan peut joindre des images à chaque attente : au-delà de la ligne, elles vont dans son détail.
  const spread = open && (cell.images?.length ?? 0) > SHOWN_IMAGES;
  const bad = cell.status === "error";
  const title = `Cell ${cell.number}${bad ? " failed" : ""}${cell.label ? ` · ${cell.label}` : ""}`;
  const fold = foldAttributes(useId(), open);
  return (
    <div class={`step ${open ? "open" : ""} ${bad ? "bad" : ""}`}>
      <div class="cell-heading">
        <button class="step-head" {...fold.head} onClick={() => folds.set(cell.key, !open)}>
          <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
          <span class="ellipsis">{title}</span>
          <span class="step-meta"><CellDuration cell={cell} /></span>
        </button>
        <BackgroundButton cell={cell} client={client} />
        {!spread && <Thumbnails images={cell.images} limit={SHOWN_IMAGES} />}
      </div>
      {open && (
        <div class="step-body" {...fold.body}>
          {spread && <Thumbnails images={cell.images} />}
          {cell.status === "running" && <Speck kind="stream" />}
          <CellCode cell={cell} />
          <CellOutput cell={cell} />
          {onOpen && <button class="link" onClick={onOpen}>Open in Cells</button>}
        </div>
      )}
    </div>
  );
}

/** Réflexion lisible d'un message : repliée par défaut pour ne pas noyer le fil, dépliable à la demande. */
function ThinkingStep({ item, store, agentId, onGrow, folds }: {
  item: Extract<ThreadItem, { kind: "thinking" }>; store?: Store; agentId: string; onGrow?: () => void; folds: Folds;
}) {
  const open = !!folds.opened[item.key];
  const fold = foldAttributes(useId(), open);
  const words = useMemo(() => item.live ? 0 : item.text.split(/\s+/).filter(Boolean).length, [item.live, item.text]);
  return (
    <div class={`step thinking ${open ? "open" : ""}`}>
      <button class="step-head" {...fold.head} onClick={() => folds.set(item.key, !open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="ellipsis">Thinking</span>
        <span class="step-meta">{item.live ? "running" : item.partial ? "incomplete" : plural(words, "word")}</span>
      </button>
      {open && (
        <div class="step-body" {...fold.body}>
          {item.live && store && onGrow
            ? <StreamingResponse store={store} agentId={agentId} thought={item} onGrow={onGrow} />
            : <Markdown text={item.text} class="thinking-text" />}
          <span class="muted small">Received live. The log does not store it, so it disappears when you reload the page.</span>
        </div>
      )}
    </div>
  );
}

/** Ligne qui replie d'autres lignes du fil : une étape nommée et ses cellules, ou tout un groupe d'étapes. Sans `onToggle`, elle n'a rien à déplier. */
function Group({ open, onToggle, head, action, children }: { open: boolean; onToggle?: () => void; head: ComponentChildren; action?: ComponentChildren; children?: ComponentChildren }) {
  const fold = foldAttributes(useId(), open);
  return (
    <div class="step group">
      <div class="cell-heading">
        {onToggle ? <button class="step-head" {...fold.head} onClick={onToggle}>
          <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
          {head}
        </button> : <div class="step-head plain"><span class="chevron" />{head}</div>}
        {action}
      </div>
      {open && <div class="group-body" {...fold.body}>{children}</div>}
    </div>
  );
}

/** Étape nommée par le modèle. Repliée, sa ligne montre aussi sa cellule en cours, sinon la première. */
function NamedStep({ step, options }: { step: Step; options: ItemOptions }) {
  const { folds } = options, { cells, title } = step;
  const entry: Entry = { kind: "step", key: step.key, step };
  const current = cells.find(cell => cell.status === "running" && !cell.background);
  const live = !!current || step.thoughts.some(thought => thought.live);
  const thoughts = step.thoughts.filter(hasProse);
  const empty = !cells.length && !thoughts.length;
  const open = !empty && !!folds.opened[step.key];
  const behind = cells.filter(cell => cell.status === "running" && cell.background).length;
  const shown = current ?? cells[0], failed = cells.filter(cell => cell.status === "error").length;
  const toggle = () => {
    folds.set(step.key, !open, keysOf(entry));
    // Sa seule cellule s'ouvre du même clic.
    if (!open && cells.length === 1) folds.set(cells[0]!.key, true);
  };
  return (
    <Group open={open} onToggle={empty ? undefined : toggle} action={!open && <>
      {current && <BackgroundButton cell={current} client={options.client} />}
      <Thumbnails images={imagesOf(entry)} limit={SHOWN_IMAGES} />
    </>} head={<>
      <span class={`step-title ${live ? "glint" : ""}`}>{title}</span>
      {!open && shown && <span class="ellipsis step-hint">Cell {shown.number}{shown.label && ` · ${shown.label}`}</span>}
      {!open && shown && <span class={`step-meta ${failed ? "bad-text" : ""}`}>{current || cells.length === 1 ? <CellDuration cell={shown} />
        : [plural(cells.length, "cell"), behind ? `${behind} running` : "", failed ? `${failed} failed` : ""].filter(Boolean).join(" · ")}</span>}
    </>}>
      {thoughts.map(item => <ThinkingStep key={item.key} item={item} store={options.store} agentId={options.agentId} onGrow={options.onGrow} folds={folds} />)}
      {cells.map(cell => <CellStep key={cell.key} {...cellProps(cell, options)} />)}
    </Group>
  );
}

/** Groupe d'étapes : « Worked for 5 min · 25 cells » une fois fini, « 12 earlier cells · 2 min » pendant le travail. */
function WorkGroup({ entry, options }: { entry: Extract<Entry, { kind: "fold" }>; options: ItemOptions }) {
  const { folds } = options, { cells, agents, failed, running, ms } = entry.facts;
  const open = !!folds.opened[entry.key];
  const time = ms === undefined ? "" : roughDuration(ms), steps = entry.entries.length;
  const [label, ...facts] = entry.label === "earlier"
    ? [cells ? plural(cells, "earlier cell") : plural(steps, "earlier step"), time]
    : [time ? `Worked for ${time}` : "Worked", cells ? plural(cells, "cell") : ""];
  return (
    <Group open={open} onToggle={() => folds.set(entry.key, !open, keysOf(entry))} action={!open && <Thumbnails images={imagesOf(entry)} limit={SHOWN_IMAGES} />} head={<>
      <span class="ellipsis">{label}</span>
      <span class="step-facts ellipsis">{[...facts, agents ? plural(agents, "agent") : "", running ? `${running} running` : ""].filter(Boolean).join(" · ")}</span>
      {failed > 0 && <span class="step-facts bad-text">{failed} failed</span>}
    </>}>
      {entry.entries.map(inner => threadEntry(inner, options))}
    </Group>
  );
}

function Delegation({ agent, line, folds, onOpenAgent }: { agent: AgentInfo; line: string; folds: Folds; onOpenAgent?: (id: string) => void }) {
  const open = !!folds.opened[line];
  const fold = foldAttributes(useId(), open);
  return (
    <div class={`step ${open ? "open" : ""}`}>
      <button class="step-head" {...fold.head} onClick={() => folds.set(line, !open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="delegation-name">{agent.kind === "fork" ? "Opened branch" : "Delegated to"} {agent.name}</span>
        <span class="step-meta">{agent.model}</span>
      </button>
      {open && <div class="step-body" {...fold.body}>
        <p class="pre-wrap small">{agent.objective || "Objective not logged."}</p>
        {onOpenAgent && <button class="btn" onClick={() => onOpenAgent(agent.id)}>Open chat</button>}
      </div>}
    </div>
  );
}

const outcome = { done: "finished", error: "failed", cancelled: "was cancelled", running: "is working" } as const;
const remise: Record<string, string> = { done: "complete handoff", partial: "partial handoff", blocked: "blocked handoff" };

function Handoff({ agent, onOpenAgent }: { agent: AgentInfo; onOpenAgent?: (id: string) => void }) {
  const bad = agent.status === "error";
  const preview = answerPreview(agent);
  const facts = [
    agent.resultStatus ? remise[agent.resultStatus] ?? agent.resultStatus : "no structured handoff",
    agent.checks ? plural(agent.checks.length, "reported check", "reported checks") : undefined,
    agent.durationMs !== undefined ? formatDuration(agent.durationMs) : undefined,
  ].filter(Boolean).join(" · ");
  return (
    <article class="agent-handoff" aria-label={`Handoff from ${agent.name}`}>
      <AgentMark agent={agent} />
      <div class="card-text">
        <span><strong>{agent.name}</strong> <span class={bad ? "bad-text" : "muted"}>{outcome[agent.status]}</span>
          <span class="sub"> · {facts}</span>
        </span>
        {preview && <span class="agent-preview">{preview}</span>}
        {bad && agent.error ? <span class="sub pre-wrap">{agent.error}</span> : null}
        {agent.remaining?.length ? <span class="sub warn-text">Up next: {agent.remaining.join("; ")}</span> : null}
        {agent.kind === "fork" && <span class="sub">Diff and merge are available in Branches during this turn.</span>}
      </div>
      {onOpenAgent && <button class="link" onClick={() => onOpenAgent(agent.id)}>Open chat <ChevronRight /></button>}
    </article>
  );
}

function QuestionHistory({ item }: { item: QuestionItem }) {
  if (item.state === "open") return null;
  const label = item.state === "answered" ? "Answer sent" : item.state === "expired" ? "Question expired without an answer" : "Question closed while offline";
  return <div class="aside"><span class="chevron"><ChevronRight /></span>{label}: “{item.plugin ? item.text.split("\n")[0] : item.text}”</div>;
}

function Remise({ item }: { item: Extract<ThreadItem, { kind: "assistant" }> }) {
  const task = item.task;
  if (!task) return null;
  return (
    <div class="aside column">
      <span>Handoff · {remise[task.status] ?? task.status}</span>
      {task.checks.length > 0 && <span>Reported checks: {task.checks.join("; ")}</span>}
      {task.remaining.length > 0 && <span>Up next: {task.remaining.join("; ")}</span>}
    </div>
  );
}

// Le réducteur peut compléter un extrait et sa remise en place, sans changer la référence du message.
/** Dans la conversation d'un bot : le nom de l'automatisation ou de l'objectif d'où vient cet événement. */
export const WakeNames = createContext<(event: string) => string | undefined>(() => undefined);
function EventWake({ events }: { events: WakeEvent[] }) {
  return <div class="aside" role="note" aria-label="Turn started by an event">{eventLine(events, useContext(WakeNames))}</div>;
}

function MessageTurn({ item, main }: {
  item: Extract<ThreadItem, { kind: "user" | "assistant" }>; main: boolean;
}) {
  return useMemo(() => item.kind === "user" ? (
      <div class="turn user">
        <article class="bubble" aria-label={main ? "Your message" : "Instruction"}>
          {item.steer && <div class="muted small">Steering message during the turn</div>}
          <span class="pre-wrap">{item.text}</span>
          {item.truncated && <div class="muted small">Log excerpt</div>}
        </article>
        <div class="msg-actions"><CopyButton text={item.text} label={item.truncated ? "Copy excerpt" : "Copy message"} /></div>
      </div>
    ) : (
      <div class="column gap turn assistant">
        <Markdown text={item.text} label="Response" />
        {item.truncated && <div class="muted small">Log excerpt.</div>}
        {item.text.trim() && <div class="msg-actions"><CopyButton text={item.text} label={item.truncated ? "Copy excerpt" : "Copy response"} /></div>}
        <Remise item={item} />
      </div>
    ), [item, main, item.text, item.truncated, item.kind === "user" ? item.steer : item.task]);
}

interface ItemOptions {
  state: AppState; client?: EngineClient; main: boolean; agentId: string; store?: Store; onGrow?: () => void; folds: Folds;
  onOpenCells?: (agentId: string, cell?: string) => void; onOpenAgent?: Props["onOpenAgent"]; archived: boolean;
}

const cellProps = (cell: Cell, { client, folds, onOpenCells, main, agentId }: ItemOptions) =>
  ({ cell, client, folds, onOpen: onOpenCells && (() => onOpenCells(main ? "" : agentId, cell.key)) });

/** Une ligne du plan d'un fil : élément, étape ou groupe. */
function threadEntry(entry: Entry, options: ItemOptions): ComponentChildren {
  if (entry.kind === "item") return threadItem(entry.item, options);
  if (entry.kind === "fold") return <WorkGroup key={entry.key} entry={entry} options={options} />;
  const { step } = entry;
  if (step.title) return <NamedStep key={entry.key} step={step} options={options} />;
  // Un titre peut encore arriver et nommer l'étape : celle dont la réflexion est lue doit alors rester ouverte.
  const folds: Folds = { ...options.folds, set: (key, open, inner) => { options.folds.set(key, open, inner); options.folds.set(step.key, open); } };
  // Avec sa clé, une ligne garde son élément, donc le focus et l'onglet de sortie choisi, quand les étapes voisines changent.
  return <Fragment key={entry.key}>
    {/* Relue après coup, une réflexion n'a plus de texte : elle sépare seulement son étape de la précédente. */}
    {step.thoughts.filter(item => item.text || item.live).map(item => <ThinkingStep key={item.key} item={item} store={options.store} agentId={options.agentId} onGrow={options.onGrow} folds={folds} />)}
    {step.cells.map(cell => <CellStep key={cell.key} {...cellProps(cell, options)} />)}
  </Fragment>;
}

/**
 * Un élément du fil. `state` : la session à laquelle il appartient. `archived` : fil d'une session reprise depuis,
 * relu dans son journal ; ses cellules et ses remises ne s'ouvrent pas dans les vues de la session.
 */
function threadItem(item: ThreadItem, { state, main, onOpenAgent, archived, folds }: ItemOptions) {
  switch (item.kind) {
    case "user":
    case "assistant": return <MessageTurn key={item.key} item={item} main={main} />;
    // Le plan du fil les range en étapes.
    case "cell": case "thinking": return null;
    case "delegation": {
      const agent = state.agents[item.agentId];
      return agent ? <Delegation key={item.key} line={item.key} agent={agent} folds={folds} onOpenAgent={onOpenAgent} /> : null;
    }
    case "agent-result": return <AgentResult key={item.key} agent={item.agent} />;
    case "handoff": {
      const agent = state.agents[item.agentId];
      return agent ? <Handoff key={item.key} agent={agent} onOpenAgent={onOpenAgent} /> : null;
    }
    case "question": return <QuestionHistory key={item.key} item={item} />;
    case "notification": return (
      <article key={item.key} class="thread-update" aria-label="Octave update" tabIndex={-1} data-update={archived ? undefined : item.key}>
        <span class="update-mark" aria-hidden="true" />
        <span class="pre-wrap">{item.text}</span>
      </article>
    );
    case "widget": return <WidgetCard key={item.key} state={state} id={item.id} />;
    case "wake": return item.events ? <EventWake key={item.key} events={item.events} /> : item.origin === "btw" ? <div key={item.key} class="aside" role="note">Reply requested via BTW</div> : (
      <div key={item.key} class="aside" role="note" aria-label="Turn started by a widget">
        {wakeLine(item.widgets.map(({ id, events }) => ({ title: state.widgets[id]?.title ?? id, events })))}
      </div>
    );
    case "failure": return (
      <div key={item.key} class="card bad" role={archived ? undefined : "alert"}>
        <span class="bad-icon"><Warning /></span>
        <div class="card-text">
          <span>The turn stopped</span>
          <span class="sub pre-wrap">{item.reason}</span>
          {!archived && <span class="sub">History and Python state are preserved while the session stays open.</span>}
        </div>
      </div>
    );
    case "interrupted": return <div key={item.key} class="aside">{item.lost || archived ? "Turn interrupted." : "Turn interrupted. History and Python state are preserved."}</div>;
    case "btw": return (
      <article key={item.key} class={item.status === "queued" ? "bubble pending" : "bubble"} aria-label="Message from BTW">
        <div class="muted small" role="status">BTW · {item.status === "overflow" ? "Not delivered · Context full. Resend a shorter message." : item.status === "delivered" ? "Delivered" : "Queued"}</div>
        <span class="pre-wrap">{item.text}</span>
      </article>
    );
    case "note": return <div key={item.key} class="aside">{item.text}</div>;
    case "compaction": return <div key={item.key} class="aside">{compactionNote(item)}</div>;
  }
}

/** Ce que fait le principal pendant son tour : il réfléchit, ou il a répondu et attend ces workers. */
function activity(awaited: string[]): string {
  if (!awaited.length) return "Thinking…";
  const who = awaited.length > 3 ? `${awaited.length} agents` : new Intl.ListFormat("en").format(awaited);
  return `${who} ${awaited.length > 1 ? "are" : "is"} working…`;
}

const Working = ({ text }: { text: string }) => <div class="aside working"><Speck kind="logo" /><span class="glint">{text}</span></div>;

function atEnd(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 80;
}

/** Seul le texte en train de s'allonger suit les mises à jour intermédiaires de cet agent. */
function StreamingResponse({ store, agentId, onGrow, thought }: {
  store: Store; agentId: string; onGrow(): void; thought?: { text: string };
}) {
  const text = useStreamingText(store, agentId, thought);
  // Le fil assure déjà le défilement au montage et au changement d'agent.
  const previous = useRef(text);
  useLayoutEffect(() => {
    if (previous.current !== text) onGrow();
    previous.current = text;
  }, [text]);
  if (thought) return <Markdown text={thought.text} class="thinking-text" />;
  return text ? <div aria-live="off"><Markdown text={text} class="streaming" label="Responding" /></div> : null;
}

export function Thread({ client, store, state, live, waiting, updateTarget, onUpdateShown, onOpenCells, onOpenAgent, agentId = "main", history = [], historyNote }: Props) {
  const main = agentId === "main", who = state.agents[agentId];
  const items = main ? state.thread : state.conversations[agentId] ?? [];
  // Par session : celles reprises ont leurs propres clés.
  const [opened, setOpened] = useState<Record<string, Opened>>({});
  const foldsOf = (session: string): Folds => ({
    opened: opened[session] ?? {},
    set: (key, open, inner = []) => setOpened(all => ({ ...all, [session]: { ...all[session], ...(open ? {} : Object.fromEntries(inner.map(line => [line, undefined]))), [key]: open || undefined } })),
  });
  const [viewed, setViewed] = useState<CellImage>();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const running = state.cellOrder.some(key => state.cells[key]?.agentId === "main" && state.cells[key].status === "running");
  const awaited = state.replied ? Object.values(state.agents).filter(agent => agent.parentId === "main" && working(agent)).map(agent => agent.name) : [];
  const streaming = state.streaming[agentId];
  // Une réflexion en cours dit déjà que l'agent réfléchit.
  const thinking = items.some(item => item.kind === "thinking" && item.live);
  // Un autre agent ouvert repart du bas de son fil, quelle que soit la position lue dans le précédent.
  const shown = useRef(agentId);
  const followEnd = () => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  };
  useLayoutEffect(() => {
    const element = scroller.current;
    if (shown.current !== agentId) { shown.current = agentId; pinned.current = true; }
    if (element && main && updateTarget) {
      const update = element.querySelector<HTMLElement>(`[data-update="${updateTarget}"]`);
      if (update) {
        update.focus({ preventScroll: true });
        update.scrollIntoView({ block: "center" });
        pinned.current = atEnd(element);
      }
      onUpdateShown?.();
    } else followEnd();
  });
  // Un message arrive dans le fil : s'il est parti d'ici, des points quittent le bouton d'envoi et dessinent sa bulle.
  const sent = main && live ? state.lastUserMessageSeq : undefined;
  useLayoutEffect(() => {
    const bubble = [...scroller.current?.querySelectorAll(".thread-items > .turn.user > .bubble") ?? []].at(-1);
    if (sent !== undefined && bubble) particles.deliver(bubble);
  }, [sent]);
  // Une coupure ne termine pas le tour : elle ne replie rien. Une session passée, sans store, n'a plus de tour.
  const busy = !!store && (main ? state.session?.activity === "turn" : !!who && working(who));
  const waits = live && !streaming && (main ? busy && !running && !thinking : busy);
  const folds = foldsOf(state.session?.id ?? "");
  const empty = items.length === 0 && !streaming && !(main && (history.some(segment => segment.state.thread.length > 0) || historyNote));
  // Fils des sessions reprises : les éléments sans widget restent mémorisés sur la lignée, et chaque widget suit l'état
  // vivant au rendu, sinon son repère mémorisé ; sans hôte de widgets (session passée), les leurs restent des repères ;
  // sans `onOpenCells`, leurs cellules ne s'ouvrent pas dans Cellules.
  const earlierNodes = useMemo(() => history.map(segment => {
    const folds = foldsOf(segment.id), plan = threadPlan(segment.state.thread, segment.state.cells, { opened: folds.opened });
    const options = { state: segment.state, main: true, agentId: "main", archived: true, folds };
    // Un widget ne se replie jamais : il est toujours une ligne du plan.
    return { segment, rows: plan.map(entry => ({ widget: entry.kind === "item" && entry.item.kind === "widget" ? entry.item : undefined, node: threadEntry(entry, options) })) };
  }), [history, opened]);
  const earlierWidgetIds = useMemo(
    () => new Set(history.flatMap(segment => segment.state.thread.flatMap(item => item.kind === "widget" ? [item.id] : []))),
    [history],
  );
  const shownInHistory = new Set([...earlierWidgetIds].filter(id => state.widgets[id] !== undefined));
  const earlier = earlierNodes.length === 0 ? null : (
    <>
      {earlierNodes.map(({ segment, rows }) => (
        <div key={segment.id} class="thread-earlier" role="group" aria-label="Before resuming">
          {segment.truncated && <div class="aside">The start of this session was skipped because the log is too long.</div>}
          {rows.map(({ widget, node }) => widget && state.widgets[widget.id] ? <WidgetCard key={widget.key} state={state} id={widget.id} /> : node)}
        </div>
      ))}
    </>
  );
  // Un widget déjà rendu dans l'historique n'apparaît pas une seconde fois en fin de fil courant.
  const visibleItems = main && shownInHistory.size ? items.filter(item => !(item.kind === "widget" && shownInHistory.has(item.id))) : items;
  return (
    <ViewImage.Provider value={setViewed}><div class="scroll" ref={scroller} onScroll={event => {
      pinned.current = atEnd(event.currentTarget);
    }}>
      <section class="thread" aria-label={main ? "Thread" : "Agent thread"}>
        {empty && (main || !who || working(who)) && (
          <div class="empty">
            <div>{waiting ?? (main ? "No messages yet" : "No messages from this agent yet")}</div>
            {!waiting && main && <div class="sub">Write below to start the first turn.</div>}
          </div>
        )}
        {main && historyNote && <div class="aside" role="status">{historyNote}</div>}
        {main && earlier}
        {/* Pendant une réponse, le navigateur peut réutiliser la mise en page du bloc précédent. */}
        <Glide key={agentId} class="thread-items" moving={() => pinned.current && !state.replaying} settle={followEnd}>
          {threadPlan(visibleItems, state.cells, { live: busy, waiting: main, opened: folds.opened })
            .map(entry => threadEntry(entry, { state, main, agentId, client: live ? client : undefined, store, onGrow: followEnd, onOpenCells, onOpenAgent, archived: false, folds }))}
        </Glide>
        {!main && who && <AgentResult agent={who} />}
        {main && state.pendingSteers.map(item => (
          <div key={item.key} class="bubble pending" role="status">
            <div class="muted small">Steering message pending · the agent will read it at its next decision, after the current cell</div>
            <span class="pre-wrap">{item.text}</span>
          </div>
        ))}
        {/* Dans un fragment, comme la ligne d'attente : retiré seul, ce bloc partirait avant que Glide ait relevé la place des lignes. */}
        <>{streaming && store && <StreamingResponse key={agentId} store={store} agentId={agentId} onGrow={followEnd} />}</>
        {who?.retry && live ? <div class="aside" role="status">{retryNotice(who.retry)}</div> : <>
          {waits && <Working text={main ? activity(awaited) : `${who?.name} is working…`} />}
        </>}
      </section>
      {viewed && <ImageDialog image={viewed} onClose={() => setViewed(undefined)} />}
    </div></ViewImage.Provider>
  );
}
