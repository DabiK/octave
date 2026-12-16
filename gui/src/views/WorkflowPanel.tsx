import { useState } from "preact/hooks";
import { formatDuration } from "../format.ts";
import { useNow } from "../hooks.ts";
import { labels } from "../protocol/workflows.ts";
import type { Step, Workflow, Workflows } from "../protocol/workflows.ts";
import { Check, ChevronDown, ChevronRight } from "./icons.tsx";
import "./workflows.css";

const headline = (run: Workflow) => run.origin === "factory" ? run.id : run.name;
const identity = (run: Workflow) => run.origin + "-" + run.id;
const count = (value: number) => value.toLocaleString("fr-FR");
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString("fr-FR",
  { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const current = (run: Workflow) => {
  if (run.status === "done") return;
  if (run.status === "running") return run.steps.filter(s => s.status === "running").at(-1);
  return run.steps.filter(s => s.status === run.status).at(-1) ?? run.steps.find(s => s.status === "pending");
};

function duration(step: Step, now: number) {
  if (!step.started || (!step.ended && step.status !== "running")) return "";
  const ms = Math.max(0, (step.ended ? step.ended * 1000 : now) - step.started * 1000);
  return ms < 1 ? "< 1 ms" : ms < 1000 ? Math.round(ms) + " ms" : formatDuration(ms);
}

function Meter({ run }: { run: Workflow }) {
  const done = run.steps.filter(s => s.status === "done").length;
  return <div class="wf-progress">
    <span class="wf-segments" aria-hidden="true">{run.steps.map(s => <i key={s.id} data-state={s.status} />)}</span>
    <span>{run.origin === "factory" ? `${done} / ${run.steps.length}` : `${run.steps.length} appel${run.steps.length > 1 ? "s" : ""}`}</span>
  </div>;
}

function Evidence({ step, now, initial }: { step: Step; now: number; initial: boolean }) {
  const [toggle, setToggle] = useState<boolean>();
  const available = !!(step.stats || step.detail || step.patch || step.started);
  const expanded = available && (toggle ?? initial);
  return <li class="wf-event" data-state={step.status} data-depth={Math.min(step.depth, 3)}>
    <button class="wf-line" disabled={!available} aria-expanded={expanded} onClick={() => setToggle(!expanded)}>
      <span class="wf-point" aria-hidden="true">{step.status === "done" ? <Check /> :
        step.status === "interrupted" || step.status === "failed" ? "!" : ""}</span>
      <span class="wf-step-name">{step.name}</span>
      <span class="wf-elapsed">{duration(step, now)}</span>
      <span class="wf-tag">{labels[step.status]}</span>
      {available ? (expanded ? <ChevronDown /> : <ChevronRight />) : <span />}
    </button>
    {expanded && <div class="wf-evidence">
      <div class="wf-meta">#{step.id} · {step.kind}{step.parent ? " · parent #" + step.parent : ""}
        {step.started && " · " + date(step.started)}</div>
      {step.detail && <div class="wf-detail">{step.detail}</div>}
      {step.patch && <pre class="wf-code">{step.patch.trimEnd().split("\n").map((line, i) =>
        <span key={i} class={line.startsWith("+") ? "wf-add" : line.startsWith("-") ? "wf-del" : ""}>{line}{"\n"}</span>)}</pre>}
      {step.stats && <div class="wf-meta">{step.stats.calls} appel{step.stats.calls > 1 ? "s" : ""} · {step.stats.cells} cellule{step.stats.cells > 1 ? "s" : ""} · {count(step.stats.tokens)} tokens</div>}
    </div>}
  </li>;
}

function Detail({ run }: { run: Workflow }) {
  const now = useNow(run.status === "running");
  const next = current(run);
  const previous = run.previous ?? [];
  const tokens = [...run.steps, ...previous].reduce((n, s) => n + (s.stats?.tokens ?? 0), 0);
  return <div class="wf-body">
    <div class="wf-row"><h3>{headline(run)}</h3><span data-state={run.status} class="wf-tag">{labels[run.status]}</span></div>
    <div class="wf-meta">{run.origin === "factory" ? run.name + " · " + (run.model ?? "Scénarisé") : "Python · " + run.id.slice(0, 8)}
      {tokens > 0 && " · " + count(tokens) + " tokens"}</div>
    <Meter run={run} />
    {next && <div class="wf-next">{run.status === "paused" ? "Prochaine étape" : run.status === "running" ? "En cours" : "Arrêt"} · <strong>{next.name}</strong>
      {run.pause && run.status === "running" && " · Pause demandée"}</div>}
    <ol class="wf-steps">{run.steps.map(s => <Evidence key={s.id} step={s} now={now}
      initial={s.status === "failed" || s.status === "interrupted" || s.kind === "implement" || s.kind === "validate" || s.kind === "review"} />)}</ol>
    {previous.length > 0 && <details class="wf-history">
      <summary>Anciennes tentatives · {previous.length}</summary>
      <ol class="wf-steps">{previous.map(s => <Evidence key={s.id} step={s} now={now} initial={false} />)}</ol>
    </details>}
    {run.truncated && <div class="wf-next">Historique partiel, limite d’affichage atteinte.</div>}
  </div>;
}

type Filter = "all" | "running" | "paused" | "issues" | "done";
export function WorkflowPanel({ data, error, onClose }: { data?: Workflows; error: boolean; onClose(): void }) {
  const [id, setId] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const all = data?.runs ?? [];
  const selected = all.find(run => identity(run) === id);
  const runs = all.filter(run => filter === "all" || run.status === filter ||
    (filter === "issues" && ["interrupted", "failed"].includes(run.status)));
  return <section class="peek-panel wf-panel" aria-label="Workflows du dossier">
    <header class="wf-header">
      {selected ? <button class="wf-back" onClick={() => setId("")}>← Tous les workflows</button> : <strong>Workflows du dossier</strong>}
      <span class="grow" />
      <span class="wf-meta wf-live" role="status">{error ? "Hors ligne" : data ? "Suivi actif" : "Lecture…"}</span>
      <button class="wf-close" aria-label="Fermer les workflows" onClick={onClose}>×</button>
    </header>
    {error && <div class="wf-next">Actualisation impossible. Les informations affichées peuvent être anciennes.</div>}
    {!!data?.ignored && <div class="wf-next">Exécutions indisponibles ou hors limite · {data.ignored}</div>}
    {selected ? <Detail key={identity(selected)} run={selected} /> : <>
      {all.length > 0 && <div class="wf-tools">
        <span>{all.length} exécution{all.length > 1 ? "s" : ""}</span>
        <select aria-label="Filtrer les workflows" value={filter} onChange={event => setFilter(event.currentTarget.value as Filter)}>
          <option value="all">Tous les états</option><option value="running">En cours</option>
          <option value="paused">En pause</option><option value="issues">En échec ou interrompus</option><option value="done">Terminés</option>
        </select>
      </div>}
      <div class="wf-body wf-index">
        {data && !runs.length && <p class="wf-meta">{all.length ? "Aucune exécution dans cet état." :
          "Aucun workflow dans ce dossier. Les appels Python annotés et les exercices Factory apparaîtront ici."}</p>}
        {runs.map(run => <button class="wf-entry" key={identity(run)} onClick={() => setId(identity(run))}>
          <div class="wf-row"><strong>{headline(run)}</strong><span class="wf-tag" data-state={run.status}>{labels[run.status]}</span><ChevronRight /></div>
          <div class="wf-meta">{run.origin === "python" ? "Python · " + run.id.slice(0, 8)
            : run.name + " · " + (run.model?.split("/").at(-1) ?? "Scénarisé")} · {date(run.started)}</div>
          <Meter run={run} />
          {current(run) && <div class="wf-caption">{run.status === "paused" ? "À suivre · " : ""}{current(run)?.name}</div>}
        </button>)}
      </div>
    </>}
  </section>;
}
