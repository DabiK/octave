import { working } from "../../store/state.ts";
import type { AgentInfo } from "../../store/state.ts";
import { agentStatusLabel } from "../../store/reducer.ts";
import { isFields } from "../../protocol/frames.ts";
import { Highlighted } from "../content/Code.tsx";
import { CopyButton } from "../content/CopyButton.tsx";
import { Markdown } from "../content/Markdown.tsx";
import { Check, Warning } from "../content/icons.tsx";
import { Speck } from "../../particles/Particles.tsx";

/** Une rosace stable par exécution, identique dans la capsule, la liste et le fil. */
export function AgentMark({ agent }: { agent: AgentInfo }) {
  let hash = 0;
  for (const char of agent.id) hash = (31 * hash + char.charCodeAt(0)) >>> 0;
  const petals = 4 + hash % 4;
  return (
    <svg class="agent-mark" viewBox="-12 -12 24 24" aria-hidden="true" style={{ color: `var(--petal-${hash % 6})` }}>
      {Array.from({ length: petals }, (_, i) => <ellipse key={i} rx="3.1" ry="6.1" cy="-5" fill="currentColor"
        opacity={0.58 + i / petals * 0.42} transform={`rotate(${i * 360 / petals + hash % 45})`} />)}
      <circle r="2.5" fill="var(--bg)" />
    </svg>
  );
}

export function answerPreview(agent: AgentInfo) {
  const value = agent.artifact;
  const answer = isFields(value) ? value.answer : value;
  return !working(agent) && agent.status !== "error" && agent.status !== "cancelled" && typeof answer === "string" ? answer.trim().split("\n", 1)[0]?.replace(/^#+\s*|\*\*/g, "") : undefined;
}

function agentOutcome(agent: AgentInfo) {
  if (working(agent) || agent.status === "error" || agent.status === "cancelled") return agentStatusLabel[agent.status];
  return agent.resultStatus === "partial" || agent.resultStatus === "blocked" ? agent.resultStatus : "finished";
}

export function AgentStatus({ agent }: { agent: AgentInfo }) {
  const status = agentOutcome(agent);
  return <span class={`agent-status ${status}`}>{working(agent) && <Speck kind="logo" />}{status[0]!.toUpperCase() + status.slice(1)}</span>;
}

function Artifact({ value }: { value: unknown }) {
  if (typeof value === "string") return <Markdown text={value} />;
  if (isFields(value) && Object.keys(value).length) {
    const { source, ...fields } = value;
    const answer = typeof fields.answer === "string" ? fields.answer : undefined;
    if (answer !== undefined) delete fields.answer;
    return <>
      {answer !== undefined && <Markdown text={answer} />}
      {source !== undefined && <pre class="md-code"><code>{typeof source === "string" ? source : JSON.stringify(source, null, 2)}</code></pre>}
      {Object.keys(fields).length > 0 && <dl class="agent-fields">{Object.entries(fields).map(([key, item]) => (
        <div key={key}><dt>{key}</dt><dd>{typeof item === "string" ? <Markdown text={item} /> : <code>{JSON.stringify(item, null, 2)}</code>}</dd></div>
      ))}</dl>}
    </>;
  }
  return <pre class="md-code"><code><Highlighted lang="json" text={JSON.stringify(value, null, 2)} /></code></pre>;
}

/** La remise complète le fil à la clôture. Une réponse libre y figure déjà comme message Markdown. */
export function AgentResult({ agent }: { agent: AgentInfo }) {
  if (working(agent)) return null;
  const success = agent.status !== "error" && agent.status !== "cancelled";
  if (success && agent.artifact === undefined && !agent.checks?.length && !agent.remaining?.length && !agent.resultUnavailable) return null;
  const copy = typeof agent.artifact === "string" ? agent.artifact : JSON.stringify(agent.artifact, null, 2);
  return (
    <article class="agent-result" aria-label="Agent result">
      <div class="agent-result-head"><strong>Result</strong><AgentStatus agent={agent} />
        {success && copy && <CopyButton text={copy} label="Copy result" />}
      </div>
      {!success ? <p class="muted">{agent.error || (agent.status === "cancelled" ? "The agent was interrupted." : "The agent failed.")}</p> : <>
        {agent.artifact !== undefined && <Artifact value={agent.artifact} />}
        {agent.resultUnavailable && <div class="sub">The log does not contain the full result.</div>}
        {agent.checks?.length ? <div class="agent-facts"><h4>Reported checks</h4>
          {agent.checks.map((text, i) => <div key={i}><Check size={15} /><Markdown text={text} /></div>)}</div> : null}
        {agent.remaining?.length ? <div class="agent-facts remaining"><h4>Remaining</h4>
          {agent.remaining.map((text, i) => <div key={i}><Warning size={15} /><Markdown text={text} /></div>)}</div> : null}
      </>}
    </article>
  );
}
