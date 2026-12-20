import { useState } from "preact/hooks";
import type { AppState } from "../../store/state.ts";
import { groupStatus, issue, summarize, turnReport } from "../../store/workflow-summary.ts";
import type { Call, Stage } from "../../store/workflow-summary.ts";
import { Markdown } from "../content/Markdown.tsx";
import { formatDuration, plural } from "../../lib/format.ts";
import { labels } from "../../protocol/workflows.ts";
import type { Step, Workflow, Workflows } from "../../protocol/workflows.ts";
import { Check, ChevronDown, ChevronRight } from "../content/icons.tsx";
import "./workflows.css";

const headline = (run: Workflow) => run.origin === "factory" ? run.id : run.name;
const identity = (run: Workflow) => run.origin + "-" + run.id;
const count = (value: number) => value.toLocaleString("en-US");
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString("en-US",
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
  if (run.origin === "python") {
    const { stages, metrics, hasCounters } = summarize(run);
    const parts = metrics.map(m => count(m.count) + " " + m.label);
    if (stages.length && hasCounters) parts.unshift(plural(stages.length, "step"));
    return <div class="wf-brief">{parts.join(" · ") || plural(run.steps.length, "call")}
      {run.truncated && " · Partial"}</div>;
  }
  const done = run.steps.filter(s => s.status === "done").length;
  return <div class="wf-progress">
    <span class="wf-segments" aria-hidden="true">{run.steps.map(s => <i key={s.id} data-state={s.status} />)}</span>
    <span>{`${done} / ${run.steps.length}`}</span>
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
      {step.stats && <div class="wf-meta">{step.stats.calls} call{step.stats.calls !== 1 ? "s" : ""} · {step.stats.cells} cell{step.stats.cells !== 1 ? "s" : ""} · {count(step.stats.tokens)} tokens</div>}
    </div>}
  </li>;
}

function CallDetails({ call, now, rank }: { call: Call; now: number; rank: number }) {
  const { steps } = call;
  const state = groupStatus(steps);
  return <details class="wf-call" data-state={state}>
    <summary>
      <ChevronRight /><span>Run {rank}</span>
      <span class="wf-meta">{plural(steps.length - 1, "subcall")}</span>
      {state === "running" && steps.some(issue) && <span class="bad-text">Error</span>}
      <span class="grow" /><span class="wf-tag">{labels[state]}</span>
    </summary>
    <ol class="wf-steps">{steps.map(s =>
      <Evidence key={s.id} step={s} now={now} initial={issue(s)} />)}</ol>
  </details>;
}

function StageRow({ stage, now }: { stage: Stage; now: number }) {
  const [open, setOpen] = useState(false);
  const { calls, issues, status } = stage;
  const first = calls[0]!;
  const children = calls.flatMap(c => c.steps.slice(1));
  const names = new Map<string, number>();
  for (const child of children) names.set(child.name, (names.get(child.name) ?? 0) + 1);
  const caption = [...names].slice(0, 2).map(([name, n]) => n > 1 ? name + " × " + n : name);
  if (names.size > 2) caption.push("+" + (names.size - 2));
  const finished = calls.filter(c => c.entry.status === "done").length;
  return <li class="wf-event wf-stage" data-state={status}>
    <button class="wf-line" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span class="wf-point" aria-hidden="true">{status === "done" ? <Check /> : issues ? "!" : ""}</span>
      <span class="wf-stage-title">
        <strong>{stage.name}</strong>
        <span class="wf-meta">{caption.join(" · ") || (calls.length > 1 ? plural(calls.length, "run") : duration(first.entry, now))}</span>
        {issues > 0 && <span class="bad-text small">{plural(issues, "failed call", "failed calls")}</span>}
      </span>
      {calls.length > 1 && <span class="wf-times">{status === "running" ? finished + "/" + calls.length : "× " + calls.length}</span>}
      <span class="wf-tag">{labels[status]}</span>
      {open ? <ChevronDown /> : <ChevronRight />}
    </button>
    {open && <div class="wf-branch">
      {calls.length === 1 ? <ol class="wf-steps">{first.steps.map(s =>
        <Evidence key={s.id} step={s} now={now} initial={s === first.entry || issue(s)} />)}</ol>
        : calls.map((call, i) => <CallDetails key={call.entry.id} call={call} now={now} rank={i + 1} />)}
    </div>}
  </li>;
}

function PythonDetail({ run, now, state }: { run: Workflow; now: number; state: AppState }) {
  const { root, stages, metrics } = summarize(run);
  const report = turnReport(state, run.started);
  const check = report?.message.task?.checks[0];
  const last = run.steps.findLast(s => s.status === "running" && s !== root);
  const errors = run.steps.filter(issue);
  return <>
    <div class="wf-meta">Python · {date(run.started)} · {duration(root, now) || labels[root.status]}</div>
    {run.status === "running" && <div class="wf-next wf-follow" role="status">
      <span class="peek-dot" />{last ? "Running · " + last.name : "Main call in progress"}
    </div>}
    {errors.length > 0 && <div class="wf-next bad-text">{plural(errors.length, "failed call", "failed calls")} · {errors.at(-1)?.name}</div>}
    {metrics.length > 0 && <div class="wf-results" aria-label="Observed results">
      {metrics.map(m => <div key={m.label}><strong>{count(m.count)}</strong><span>{m.label}</span></div>)}
    </div>}
    {stages.length === 0 && <div class="wf-next">1 call · No substeps recorded</div>}
    {stages.length > 0 && <>
      <div class="wf-subtitle"><strong>{plural(stages.length, "step")}</strong><span>{plural(run.steps.length, "call")} in total</span></div>
      <ol class="wf-steps wf-stages">{stages.map(stage =>
        <StageRow key={stage.calls[0]!.entry.id} stage={stage} now={now} />)}</ol>
    </>}
    {report && <details class="wf-report">
      <summary>
        <span>
          <strong>Turn report</strong>
          <span class="wf-meta">Overlaps with cell {report.cell} · across all runs</span>
          {check && <span class="wf-preview">{check}</span>}
        </span>
        <ChevronRight />
      </summary>
      <Markdown text={report.message.text} />
      {report.message.task?.checks.map((text, i) => <p class="wf-check" key={i}>{text}</p>)}
      {report.message.truncated && <div class="wf-meta">Log excerpt</div>}
    </details>}
    {!report && run.status !== "running" && <p class="wf-meta wf-hint">The Python trace records actions and their status. Return values stay private.</p>}
    <details class="wf-history">
      <summary>Main call · {root.detail} · {run.id.slice(0, 8)}</summary>
      <ol class="wf-steps"><Evidence step={root} now={now} initial /></ol>
    </details>
  </>;
}

function FactoryDetail({ run, now }: { run: Workflow; now: number }) {
  const next = current(run);
  const previous = run.previous ?? [];
  const tokens = [...run.steps, ...previous].reduce((n, s) => n + (s.stats?.tokens ?? 0), 0);
  const output = run.steps.findLast(s => s.status === "done" && s.detail && s.kind !== "baseline");
  return <>
    <div class="wf-meta">{run.name} · {run.model ?? "Scripted"}
      {tokens > 0 && " · " + count(tokens) + " tokens"}</div>
    <Meter run={run} />
    {next && <div class="wf-next">{run.status === "paused" ? "Next step" : run.status === "running" ? "Running" : "Stopped"} · <strong>{next.name}</strong>
      {run.pause && run.status === "running" && " · Pause requested"}</div>}
    {output && <div class="wf-output"><strong>{output.kind === "deliver" ? "Patch delivered" : output.name}</strong>
      <div>{output.detail?.split(" · SHA-256 ")[0]}</div></div>}
    <ol class="wf-steps">{run.steps.map(s => <Evidence key={s.id} step={s} now={now} initial={issue(s)} />)}</ol>
    {previous.length > 0 && <details class="wf-history">
      <summary>Previous attempts · {previous.length}</summary>
      <ol class="wf-steps">{previous.map(s => <Evidence key={s.id} step={s} now={now} initial={false} />)}</ol>
    </details>}
  </>;
}

function Detail({ run, state }: { run: Workflow; state: AppState }) {
  // La lecture du panneau cadence déjà le rendu et peut précéder le prochain tick de l’horloge.
  const now = Date.now();
  return <div class="wf-body">
    <div class="wf-row"><h3>{headline(run)}</h3><span data-state={run.status} class="wf-tag">{labels[run.status]}</span></div>
    {run.truncated && <div class="wf-next">Partial history. Display limit reached.</div>}
    {run.origin === "python" ? <PythonDetail run={run} now={now} state={state} /> : <FactoryDetail run={run} now={now} />}
  </div>;
}

type Filter = "all" | "running" | "paused" | "issues" | "done";
export function WorkflowPanel({ data, error, onClose, state }: { state: AppState; data?: Workflows; error: boolean; onClose(): void }) {
  const [id, setId] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const all = data?.runs ?? [];
  const selected = all.find(run => identity(run) === id);
  const runs = all.filter(run => filter === "all" || run.status === filter ||
    (filter === "issues" && ["interrupted", "failed"].includes(run.status)));
  return <section class="peek-panel wf-panel" aria-label="Conversation workflows">
    <header class="wf-header">
      {selected ? <button class="wf-back" onClick={() => setId("")}>← All workflows</button> : <strong>Conversation workflows</strong>}
      <span class="grow" />
      <span class="wf-meta wf-live" role="status">{error ? "Offline" : data ? "Live tracking" : "Loading…"}</span>
      <button class="wf-close" aria-label="Close workflows" onClick={onClose}>×</button>
    </header>
    {error && <div class="wf-next">Could not refresh. The displayed information may be out of date.</div>}
    {!!data?.ignored && <div class="wf-next">Runs unavailable or over the limit · {data.ignored}</div>}
    {!!data?.archived && <div class="wf-meta wf-archived">{data.archived === 1 ? "1 archived run outside this session" : data.archived + " archived runs outside this session"}</div>}
    {selected ? <Detail key={identity(selected)} run={selected} state={state} /> : <>
      {all.length > 0 && <div class="wf-tools">
        <span>{all.length} run{all.length !== 1 ? "s" : ""}</span>
        <select aria-label="Filter workflows" value={filter} onChange={event => setFilter(event.currentTarget.value as Filter)}>
          <option value="all">All statuses</option><option value="running">Running</option>
          <option value="paused">Paused</option><option value="issues">Failed or interrupted</option><option value="done">Completed</option>
        </select>
      </div>}
      <div class="wf-body wf-index">
        {data && !runs.length && <p class="wf-meta">{all.length ? "No runs with this status." :
          "Workflows appear when they run. Code preparation remains visible in Cells."}</p>}
        {runs.map(run => <button class="wf-entry" key={identity(run)} onClick={() => setId(identity(run))}>
          <div class="wf-row"><strong>{headline(run)}</strong><span class="wf-tag" data-state={run.status}>{labels[run.status]}</span><ChevronRight /></div>
          <div class="wf-meta">{run.origin === "python" ? "Python · " + run.id.slice(0, 8)
            : run.name + " · " + (run.model?.split("/").at(-1) ?? "Scripted")} · {date(run.started)}</div>
          <Meter run={run} />
          {current(run) && <div class="wf-caption">{run.status === "paused" ? "Up next · " : ""}{current(run)?.name}</div>}
        </button>)}
      </div>
    </>}
  </section>;
}
