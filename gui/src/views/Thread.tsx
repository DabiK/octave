import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Outcome } from "../protocol/client.ts";
import { formatDuration, plural, retryNotice } from "../format.ts";
import { useNow } from "../hooks.ts";
import type { AgentInfo, AppState, Cell, ThreadItem } from "../store/state.ts";
import { CellCode, CellOutput, cellState } from "./CellParts.tsx";
import { Markdown } from "./Markdown.tsx";
import { Branch, ChevronDown, ChevronRight, Warning } from "./icons.tsx";

interface Props {
  state: AppState;
  live: boolean;
  /** Phrase d'attente quand le fil est vide. */
  waiting?: string;
  onAnswer(question: string, text: string): Promise<Outcome>;
  onOpenCells(agentId: string, cell?: string): void;
  /** Agent dont on lit la conversation ; la session elle-même par défaut. */
  agentId?: string;
}

function CellStep({ cell, now, onOpen }: { cell: Cell; now: number; onOpen(): void }) {
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? cell.status === "running";
  const bad = cell.status === "error";
  const title = `Cellule ${cell.number}${bad ? " en erreur" : ""}${cell.label ? ` · ${cell.label}` : ""}`;
  return (
    <div class={`step ${open ? "open" : ""} ${bad ? "bad" : ""}`}>
      <button class="step-head" aria-expanded={open} onClick={() => setChosen(!open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="ellipsis">{title}</span>
        <span class="step-meta">{cellState(cell, now)}</span>
      </button>
      {open && (
        <div class="step-body">
          <CellCode cell={cell} />
          <CellOutput cell={cell} />
          <button class="link" onClick={onOpen}>Ouvrir dans Cellules</button>
        </div>
      )}
    </div>
  );
}

function Delegation({ agent }: { agent: AgentInfo }) {
  const [open, setOpen] = useState(false);
  return (
    <div class={`step ${open ? "open" : ""}`}>
      <button class="step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="chevron">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span class="ellipsis">{agent.kind === "fork" ? "A ouvert la branche" : "A délégué à"} {agent.name}</span>
        <span class="step-meta">{agent.model}</span>
      </button>
      {open && <div class="step-body"><p class="pre-wrap small">{agent.objective || "Objectif non journalisé."}</p></div>}
    </div>
  );
}

const outcome = { done: "a terminé", error: "a échoué", cancelled: "a été annulé", running: "travaille" } as const;
const remise: Record<string, string> = { done: "remise complète", partial: "remise partielle", blocked: "remise bloquée" };

function Handoff({ agent, onOpenCells }: { agent: AgentInfo; onOpenCells(): void }) {
  const bad = agent.status === "error";
  const facts = [
    agent.resultStatus ? remise[agent.resultStatus] ?? agent.resultStatus : "sans remise structurée",
    agent.checks ? plural(agent.checks.length, "vérification déclarée", "vérifications déclarées") : undefined,
    agent.durationMs !== undefined ? formatDuration(agent.durationMs) : undefined,
  ].filter(Boolean).join(" · ");
  return (
    <div class={`card ${bad ? "bad" : ""}`}>
      <span class={bad ? "bad-icon" : "muted"}>{bad ? <Warning /> : <Branch />}</span>
      <div class="card-text">
        <span>{agent.name} {outcome[agent.status]}</span>
        <span class="sub">{facts}</span>
        {bad && agent.error ? <span class="sub pre-wrap">{agent.error}</span> : null}
        {agent.remaining?.length ? <span class="sub">À suivre : {agent.remaining.join(" ; ")}</span> : null}
        {agent.kind === "fork" && <span class="sub">Diff et intégration : onglet Branches, pendant le tour.</span>}
      </div>
      <button class="btn" onClick={onOpenCells}>Voir ses cellules</button>
    </div>
  );
}

function Question({ item, live, onAnswer }: { item: Extract<ThreadItem, { kind: "question" }>; live: boolean; onAnswer: Props["onAnswer"] }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  if (item.state !== "open") {
    const label = item.state === "answered" ? "Réponse transmise" : item.state === "expired" ? "Question expirée sans réponse" : "Question close pendant la coupure";
    return <div class="aside"><span class="chevron"><ChevronRight /></span>{label} : « {item.text} »</div>;
  }
  const answer = (value: string) => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setRefusal("");
    void onAnswer(item.id, value.trim()).then(result => {
      setBusy(false);
      if (!result.ok) setRefusal(result.reason);
    });
  };
  return (
    <div class="question">
      <p class="message">{item.text}</p>
      {item.options.length > 0 && (
        <div class="options">
          {item.options.map((option, index) => (
            <button key={index} class="btn" disabled={!live || busy} onClick={() => answer(String(index + 1))}>{option}</button>
          ))}
        </div>
      )}
      <form class="answer" onSubmit={event => { event.preventDefault(); answer(text); }}>
        <label class="sr-only" for={`reponse-${item.id}`}>Réponse libre</label>
        <input id={`reponse-${item.id}`} class="field" value={text} placeholder={item.options.length ? "Ou réponds librement" : "Ta réponse"}
          disabled={!live || busy} onInput={event => setText(event.currentTarget.value)} />
        <button class="btn" type="submit" disabled={!live || busy || !text.trim()}>Répondre</button>
      </form>
      {!live && <div class="muted small">Hors ligne : tu pourras répondre une fois la connexion rétablie, si la question est encore ouverte.</div>}
      {refusal && <div class="bad-text small" role="alert">{refusal}</div>}
    </div>
  );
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

export function Thread({ state, live, waiting, onAnswer, onOpenCells, agentId = "main" }: Props) {
  const main = agentId === "main", who = state.agents[agentId];
  const items = main ? state.thread : state.conversations[agentId] ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const running = state.cellOrder.some(key => state.cells[key]?.status === "running");
  const now = useNow(running);
  const streaming = state.streaming[agentId];
  // Un autre agent ouvert repart du bas de son fil, quelle que soit la position lue dans le précédent.
  const shown = useRef(agentId);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (shown.current !== agentId) { shown.current = agentId; pinned.current = true; }
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  });
  const empty = items.length === 0 && !streaming;
  return (
    <div class="scroll" ref={scroller} onScroll={event => {
      const element = event.currentTarget;
      pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    }}>
      <div class="thread">
        {empty && (
          <div class="empty">
            <div>{waiting ?? (main ? "Aucun message pour l’instant" : "Aucun message de cet agent pour l’instant")}</div>
            {!waiting && main && <div class="sub">Écris ci-dessous pour lancer le premier tour.</div>}
          </div>
        )}
        {items.map(item => {
          switch (item.kind) {
            case "user": return (
              <div key={item.key} class="bubble">
                {item.steer && <div class="muted small">Réorientation pendant le tour</div>}
                <span class="pre-wrap">{item.text}</span>
                {item.truncated && <div class="muted small">Extrait du journal</div>}
              </div>
            );
            case "assistant": return (
              <div key={item.key} class="column gap">
                <Markdown text={item.text} />
                {item.truncated && <div class="muted small">{main ? "Extrait du journal : la réponse complète arrive avec la fin du tour." : "Extrait du journal."}</div>}
                <Remise item={item} />
              </div>
            );
            case "cell": {
              const cell = state.cells[item.cell];
              return cell ? <CellStep key={item.key} cell={cell} now={now} onOpen={() => onOpenCells(main ? "" : agentId, cell.key)} /> : null;
            }
            case "delegation": {
              const agent = state.agents[item.agentId];
              return agent ? <Delegation key={item.key} agent={agent} /> : null;
            }
            case "handoff": {
              const agent = state.agents[item.agentId];
              return agent ? <Handoff key={item.key} agent={agent} onOpenCells={() => onOpenCells(agent.id)} /> : null;
            }
            case "question": return <Question key={item.key} item={item} live={live} onAnswer={onAnswer} />;
            case "notification": return <div key={item.key} class="aside">{item.text}</div>;
            case "failure": return (
              <div key={item.key} class="card bad" role="alert">
                <span class="bad-icon"><Warning /></span>
                <div class="card-text">
                  <span>Le tour s’est arrêté</span>
                  <span class="sub pre-wrap">{item.reason}</span>
                  <span class="sub">L’historique et l’état Python sont conservés tant que la session reste ouverte.</span>
                </div>
              </div>
            );
            case "interrupted": return <div key={item.key} class="aside">{item.lost ? "Tour interrompu." : "Tour interrompu. L’historique et l’état Python sont conservés."}</div>;
            case "note": return <div key={item.key} class="aside">{item.text}</div>;
          }
        })}
        {main && state.pendingSteers.map(item => (
          <div key={item.key} class="bubble pending" role="status">
            <div class="muted small">Réorientation en attente · l’agent la lira à sa prochaine décision, après la cellule en cours</div>
            <span class="pre-wrap">{item.text}</span>
          </div>
        ))}
        {streaming && <div aria-live="off"><Markdown text={streaming} class="streaming" /></div>}
        {who?.retry && live ? <div class="aside" role="status">{retryNotice(who.retry)}</div> : <>
          {main && state.session?.activity === "turn" && !streaming && !running && live && <div class="aside">Réflexion…</div>}
          {!main && who?.status === "running" && !streaming && live && <div class="aside">{who.name} travaille…</div>}
        </>}
      </div>
    </div>
  );
}
