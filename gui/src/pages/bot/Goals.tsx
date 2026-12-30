import { useEffect, useRef, useState } from "preact/hooks";
import { arrive, Confirm, Fields, Heading, Refusal, Say, useRegain } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import { useKept } from "../../hooks/use-kept.ts";
import type { BotAct } from "../../hooks/use-bots.ts";
import { plural } from "../../lib/format.ts";
import { brief, deadline, inline, moment } from "../../lib/when.ts";
import type { BotGoal, GoalDefinition, GoalReview } from "../../protocol/bots.ts";
import { OUTSIDE, stuck } from "./Decisions.tsx";
import type { Desk } from "./desk.ts";

const REVIEWS: Record<GoalReview, { every: string; since: string }> = { daily: { every: "every day", since: "Turns today" }, weekly: { every: "every week", since: "Turns this week" }, monthly: { every: "every month", since: "Turns this month" } };
const LOG: Record<BotGoal["log"][number]["kind"], string> = { evidence: "Evidence", review: "Review", step: "Step", status: "Status" };
type Do = "accept" | "decline" | "pause" | "resume" | "drop";
const closed = (goal: BotGoal) => goal.status === "done" || goal.status === "dropped";

export function Goals({ desk }: { desk: Desk }) {
  const { bot, bots, panel, go } = desk;
  const act = useBotAct(bots, `${bot.id}/goals`, panel.item);
  const [draft, setDraft] = useKept<GoalDefinition>(`${bot.id}/goal`);
  const [past, setPast] = useState(false);
  const asks = (goal: BotGoal) => goal.status === "claimed" || goal.status === "proposed" || stuck(goal);
  const open = bot.goals.filter(goal => !closed(goal)), ended = bot.goals.filter(closed);
  const under = open.filter(goal => goal.status === "active" || goal.status === "waiting").length, waiting = open.filter(asks).length;
  const order = [...open].sort((a, b) => Number(asks(b)) - Number(asks(a)));
  const save = async (definition: GoalDefinition, id?: string) => {
    const reply = await act.run("save", { action: "goal", bot: bot.id, ...(id ? { id } : {}), definition });
    if (reply && act.here()) go({ view: "goals", item: reply.goal.id }, true);
    return !!reply;
  };
  const root = useRef<HTMLDivElement>(null);
  useRegain(draft ? 1 : 0, () => root.current?.querySelector<HTMLElement>(".goals [aria-expanded=true]") ?? root.current?.querySelector<HTMLElement>(".hero-actions .btn"));
  const form = draft && <GoalForm title="New goal" save="Create goal" draft={draft} onDraft={setDraft} act={act} onCancel={() => setDraft(undefined)} onSave={async definition => { if (await save(definition)) setDraft(undefined); }} />;
  const button = !draft && <button type="button" class="btn primary" onClick={() => { act.clear(); setDraft(written()); }}>New goal</button>;
  const card = (goal: BotGoal) => <Goal key={goal.id} goal={goal} desk={desk} act={act} open={goal.id === panel.item} onToggle={() => go({ view: "goals", ...(goal.id === panel.item ? {} : { item: goal.id }) }, true)} onSave={definition => save(definition, goal.id)} />;
  return (
    <div class="bot-page single" ref={root}>
      {open.length ? <Say first={`${plural(under, "goal")} under way.`} second={waiting ? `${waiting} for you to decide.` : "Nothing waits for you."}><div class="hero-actions">{button}</div></Say>
        : <Say first={ended.length ? "Nothing under way." : "No goal yet."} second="Give it something to move forward."><p class="lead">You say when it is done. {bot.name} works on it between your visits and shows its evidence.</p><div class="hero-actions">{button}</div></Say>}
      {form}
      <div class="goals">{order.map(card)}</div>
      {ended.length > 0 && <><Heading title="Closed"><button type="button" class="link" aria-expanded={past} onClick={() => setPast(!past)}>{past ? "Hide" : `Show ${ended.length}`}</button></Heading>{past && <div class="goals">{ended.map(card)}</div>}</>}
    </div>
  );
}

function Goal({ goal, desk, act, open, onToggle, onSave }: { goal: BotGoal; desk: Desk; act: BotAct; open: boolean; onToggle(): void; onSave(definition: GoalDefinition): Promise<boolean> }) {
  const { bot, zone, now } = desk;
  const [dropping, setDropping] = useState(false);
  const [draft, setDraft] = useKept<GoalDefinition>(`${bot.id}/goal/${goal.id}`);
  const set = (what: Do) => act.run(goal.id, { action: "goal-status", bot: bot.id, id: goal.id, do: what });
  const button = (label: string, what: Do, primary = false) => <button type="button" class={`btn ${primary ? "primary" : ""}`} disabled={act.busy !== undefined} onClick={() => void set(what)}>{label}</button>;
  const { status, nextStep: step } = goal, proof = goal.log.find(item => item.kind === "evidence"), blocked = stuck(goal);
  if (draft) return <GoalForm title="Edit this goal" save="Save" draft={draft} onDraft={setDraft} act={act} onCancel={() => setDraft(undefined)} onSave={async definition => { if (await onSave(definition)) setDraft(undefined); }} />;
  const main = status === "proposed" ? ["Why", goal.why || "It did not say."] : status === "claimed" ? ["Evidence", proof?.text ?? "No evidence recorded."] : closed(goal) ? ["Last word", goal.log[0]?.text ?? ""]
    : status === "waiting" && !blocked ? ["Waiting for", goal.waitingFor ?? "something outside"] : step ? ["Next step", step.text] : ["Next step", "It decides at the next review."];
  return (
    <article class={`goal ${closed(goal) ? "ended" : ""}`} aria-label={goal.title}>
      <div class="goal-top">
        <div><h3><button type="button" aria-expanded={open} onClick={onToggle}>{goal.title}</button></h3><p class="goal-when">Done when: {goal.doneWhen}</p></div>
        <div>
          {status === "proposed" && <>{button("Accept", "accept", true)}{button("Decline", "decline")}</>}
          {status === "claimed" && <>{button("Confirm it’s done", "accept", true)}{button("Not yet", "decline")}</>}
          {blocked && button("Keep going", "resume", true)}
          {(status === "active" || status === "waiting" && !blocked) && button("Pause", "pause")}
          {status === "paused" && button("Resume", "resume", true)}
          {closed(goal) && <span class="sub">{status === "done" ? "Done" : "Dropped"}</span>}
        </div>
      </div>
      {status === "proposed" && goal.fromOutside && <p class="goal-stall">{OUTSIDE}</p>}
      {goal.stepFromOutside && <p class="goal-stall">Planned after {bot.name} read an outside message. Check it, then edit the goal to make it yours.</p>}
      <dl class="goal-now">
        <div><dt>{main[0]}</dt><dd>{main[1]}{step?.at && status === "active" && <span class="sub"> {inline(moment(step.at, now, zone))}</span>}</dd></div>
        {!closed(goal) && status !== "proposed" && <div><dt>{REVIEWS[goal.review].since}</dt><dd>{goal.budget <= 12 && <span class="pips" aria-hidden="true">{Array.from({ length: goal.budget }, (_, i) => <i key={i} class={i < goal.used ? "" : "left"} />)}</span>}{goal.used} of {goal.budget}</dd></div>}
        <div><dt>{goal.deadline ? "Deadline" : status === "paused" ? "Review" : goal.nextReviewAt ? "Next review" : "Review"}</dt><dd>{goal.deadline ? deadline(goal.deadline) : status === "paused" ? "Paused" : goal.nextReviewAt ? inline(moment(goal.nextReviewAt, now, zone)) : REVIEWS[goal.review].every}</dd></div>
      </dl>
      {blocked ? <p class="goal-stall">{plural(goal.stalled, "review")} in a row without new evidence. It waits for you.</p>
        : goal.stalled > 0 && !closed(goal) && <p class="goal-stall">Nothing new in {plural(goal.stalled, "review")}. {goal.stalled >= 2 ? `One more and ${bot.name} asks you what to do.` : ""}</p>}
      {(!open || act.error?.name !== "save") && <Refusal act={act} name={goal.id} />}
      {open && <div class="goal-open">
        <dl class="fact-facts">
          {status !== "proposed" && goal.why && <><dt>Why</dt><dd>{goal.why}</dd></>}
          {goal.limits && <><dt>Limits</dt><dd>{goal.limits}</dd></>}
          <dt>Review</dt><dd>{REVIEWS[goal.review].every}, up to {plural(goal.budget, "turn")} in between</dd>
        </dl>
        {goal.log.length > 0 && <ol class="log" aria-label="History">{goal.log.map((item, i) => <li key={i} class={item.kind}><span title={moment(item.at, now, zone)}>{brief(item.at, now, zone)}</span><span>{LOG[item.kind]}</span><span>{item.text}{item.source && <span class="sub source">{item.source}</span>}{item.fromOutside && <span class="sub source">After an outside message</span>}</span></li>)}</ol>}
        {!closed(goal) && (dropping ? <Confirm text="Drop this goal? Its history stays, and the bot stops working on it." yes="Drop the goal" busy={act.busy !== undefined} onNo={() => setDropping(false)} onYes={async () => { if (await set("drop")) setDropping(false); }} />
          : <div class="fact-actions"><button type="button" class="btn" onClick={() => { act.clear(); setDraft(written(goal)); }}>Edit</button>{blocked && button("Pause", "pause")}<button type="button" class="link erase" onClick={() => setDropping(true)}>Drop this goal</button></div>)}
      </div>}
    </article>
  );
}

const BUDGETS = [3, 5, 10, 20, 50];
/** Ce que le formulaire montre à l'ouverture. */
const written = (goal?: BotGoal): GoalDefinition => ({ title: goal?.title ?? "", why: goal?.why ?? "", doneWhen: goal?.doneWhen ?? "", deadline: goal?.deadline, limits: goal?.limits, review: goal?.review ?? "weekly", budget: goal?.budget ?? 5 });
/** Tenu par la vue : la saisie existe tant que `draft` existe, même quand on regarde une autre vue. */
function GoalForm({ title, save, draft, act, onDraft, onSave, onCancel }: { title: string; save: string; draft: GoalDefinition; act: BotAct; onDraft(change: (now: GoalDefinition) => GoalDefinition): void; onSave(definition: GoalDefinition): Promise<void>; onCancel(): void }) {
  const set = (change: Partial<GoalDefinition>) => onDraft(now => ({ ...now, ...change }));
  const [more] = useState(!!(draft.deadline || draft.limits));
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => arrive(first.current), []);
  const ready = !!draft.title.trim() && !!draft.doneWhen.trim() && act.busy === undefined;
  return (
    <form class="sheet" aria-label={title} onSubmit={event => {
      event.preventDefault();
      if (!ready) return;
      const { deadline: until, limits, ...rest } = draft;
      void onSave({ ...rest, title: rest.title.trim(), why: rest.why.trim(), doneWhen: rest.doneWhen.trim(), ...(until ? { deadline: until } : {}), ...(limits?.trim() ? { limits: limits.trim() } : {}) });
    }}>
      <Fields busy={act.busy === "save"}>
      <h3>{title}</h3>
      <label class="name">Goal<input class="field" ref={first} value={draft.title} placeholder="One sentence" onInput={event => set({ title: event.currentTarget.value })} /></label>
      <label class="name">Why it matters<input class="field" value={draft.why} placeholder="Optional. What it changes for you" onInput={event => set({ why: event.currentTarget.value })} /></label>
      <label class="name">It is done when<textarea value={draft.doneWhen} placeholder="Something you can check" onInput={event => set({ doneWhen: event.currentTarget.value })} /></label>
      <div class="sentence">Review it <select class="pick" aria-label="Review" value={draft.review} onChange={event => set({ review: event.currentTarget.value as GoalReview })}>{(Object.keys(REVIEWS) as GoalReview[]).map(name => <option key={name} value={name}>{REVIEWS[name].every}</option>)}</select>
        with up to <select class="pick" aria-label="Turns between reviews" value={draft.budget} onChange={event => set({ budget: Number(event.currentTarget.value) })}>{[...new Set([...BUDGETS, draft.budget])].sort((a, b) => a - b).map(count => <option key={count} value={count}>{plural(count, "turn")}</option>)}</select></div>
      <details class="more" open={more}><summary>Deadline and limits</summary>
        <label class="name">Deadline<input class="field short" type="date" value={draft.deadline?.slice(0, 10) ?? ""} onInput={event => set({ deadline: event.currentTarget.value || undefined })} /></label>
        <label class="name">What it must not do<textarea value={draft.limits ?? ""} placeholder="For example: never write to a client" onInput={event => set({ limits: event.currentTarget.value })} /></label>
      </details>
      <Refusal act={act} name="save" />
      <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{act.busy === "save" ? "Saving…" : save}</button><button type="button" class="btn" onClick={() => { act.clear(); onCancel(); }}>Cancel</button></div>
      </Fields>
    </form>
  );
}
