import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Confirm, Heading, Pending, Refusal, Say } from "../../components/bots/parts.tsx";
import { allFacts, useBotAct, useBotData } from "../../hooks/use-bots.ts";
import { formatDuration, plural } from "../../lib/format.ts";
import { day, inline, time, wall } from "../../lib/when.ts";
import { nextRuns } from "../../lib/cron.ts";
import type { Bot, BotFact, BotPass, PassKind, PassOperation } from "../../protocol/bots.ts";
import { memoryMap } from "../../particles/memory.ts";
import type { Light } from "../../particles/memory.ts";
import { MemoryMap, topics, topOf, weight } from "./MemoryMap.tsx";
import type { Desk } from "./desk.ts";

const KINDS: Record<PassKind, { name: string; what: string; run: string }> = {
  night: { name: "Nightly pass", what: "day", run: "Reread the day" }, week: { name: "Weekly pass", what: "week", run: "Tidy the week" }, month: { name: "Monthly pass", what: "month", run: "Clear out the month" } };
const SIGNS: Record<PassOperation["op"], [sign: string, says: string]> = { add: ["+", "Learned"], merge: ["⊃", "Joined into one"], replace: ["~", "Replaced"], retire: ["−", "Retired"],
  promote: ["?", "Proposed to keep always in mind"], demote: ["·", "No longer always in mind"], page: ["¶", ""] };
/** Ce que le modèle n'a pas su lire, à part de ce que les vérifications ont refusé. */
const MISSED: Record<string, string> = { read: "Part of a conversation", review: "Part of its memory" };
const tone = (op: PassOperation) => op.op === "add" ? "" : op.op === "retire" ? "gone" : "changed";
/** Passages déjà rejoués dans cette fenêtre : le mouvement ne revient pas à chaque visite. */
const replayed = new Set<string>();

/** Les prochains passages réglés, du plus proche au plus lointain. */
function upcoming(bot: Bot, now: number, zone: string): string {
  const { time: at, nightly, weekly, monthly } = bot.settings.consolidation, [hour, minute] = at.split(":").map(Number);
  const plans: [boolean, string, string][] = [[nightly, "* * *", "the day"], [weekly, "* * 1", "the week"], [monthly, "1 * *", "the month"]];
  const next = plans.flatMap(([on, days, what]) => {
    const found = on ? nextRuns(`${minute} ${hour} ${days}`, zone, 1, new Date(now)) : undefined;
    return found && "runs" in found ? [{ at: found.runs[0]!.toISOString(), what }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at));
  return next.length ? `Next: ${next.map(({ at, what }, i) => `${what} ${inline(day(at, now, zone))}${i ? "" : ` at ${time(at, zone)}`}`).join(", ")}.` : "Automatic passes are off. Turn them on in Settings.";
}

export function Passes({ desk }: { desk: Desk }) {
  const { bots, bot, panel, go, zone, now } = desk;
  const all = useBotData(bots, bot.id, () => allFacts(bots, bot.id));
  const act = useBotAct(bots, `${bot.id}/passes`, panel.item);
  const [undoing, setUndoing] = useState(false);
  const [current, setCurrent] = useState<number>();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const list = bot.passes, pass = list.find(item => item.id === panel.item) ?? list[0];
  const running = list.find(item => item.status === "running");
  const known = all.data?.facts, groups = useMemo(() => topics(bot.id, known ?? []), [bot.id, known]);
  const arms = useMemo(() => new Map(groups.map(topic => [topic.name, topic.arm])), [groups]);

  // Le sujet d'un fait remplacé ou réuni n'est pas dans le passage : il est celui du fait qui l'a suivi.
  const lights = useMemo((): Light[] => {
    if (!known) return [];
    const back = pass?.status === "undone", mine = new Set(pass?.operations.flatMap(op => op.op === "page" ? [] : [op.fact]) ?? []);
    const own = [...known].reverse().flatMap((fact: BotFact) => {
      const arm = arms.get(topOf(fact.subject));
      return arm === undefined ? [] : [{ id: fact.id, arm, weight: mine.has(fact.id) ? 0.95 : weight(fact) * 0.7, dim: mine.size > 0 && !mine.has(fact.id) && !back, asks: fact.essential === "proposed" }];
    });
    const seen = new Set(own.map(light => light.id)), armOf = new Map(own.map(light => [light.id, light.arm]));
    const past = (pass?.operations ?? []).flatMap(op => op.op === "merge" ? op.from.map(({ id }) => [id, armOf.get(op.fact)] as const)
      : op.op === "replace" ? [[`${op.fact}:before`, armOf.get(op.fact)] as const] : op.op === "retire" ? [[op.fact, groups[0]?.arm] as const] : []);
    return [...own, ...past.flatMap(([id, arm]) => arm === undefined || seen.has(id) ? [] : [{ id, arm, weight: 0.8, off: true }])];
  }, [known, pass, arms, groups]);

  const halt = () => { timers.current.forEach(clearTimeout); timers.current = []; setCurrent(undefined); };
  useEffect(() => halt, [pass?.id, pass?.status]);
  /** Rejoue le passage sur la carte : ce qui arrive, se rejoint, se remplace et s'éteint. */
  const replay = (source: BotPass) => {
    halt();
    const later = (ms: number, run: () => void) => { timers.current.push(setTimeout(run, ms)); };
    for (const op of source.operations) {
      if (op.op === "add" || op.op === "merge" || op.op === "replace") memoryMap.light(op.fact, false);
      if (op.op === "merge") for (const { id } of op.from) memoryMap.light(id, true);
      if (op.op === "replace") memoryMap.light(`${op.fact}:before`, true);
      if (op.op === "retire") memoryMap.light(op.fact, true);
    }
    const step = source.operations.length > 7 ? 620 : 1050;
    source.operations.forEach((op, i) => later(700 + i * step, () => {
      setCurrent(i);
      if (op.op === "add") memoryMap.fly(op.fact);
      if (op.op === "merge") { for (const { id } of op.from) memoryMap.join(id, op.fact); later(850, () => { memoryMap.light(op.fact, true); memoryMap.ring(op.fact); }); }
      if (op.op === "replace") { memoryMap.light(`${op.fact}:before`, false); memoryMap.light(op.fact, true); memoryMap.ring(op.fact); }
      if (op.op === "retire") memoryMap.fall(op.fact);
      if (op.op === "promote") memoryMap.ring(op.fact);
      if (op.op === "page") { memoryMap.focus(arms.get(topOf(op.subject))); later(900, () => memoryMap.focus()); }
    }));
    later(1100 + source.operations.length * step, () => { setCurrent(undefined); memoryMap.show(lights); });
  };
  useEffect(() => {
    if (!known || pass?.status !== "done" || !pass.operations.length || replayed.has(pass.id)) return;
    replayed.add(pass.id);
    const timer = setTimeout(() => replay(pass), 600);
    return () => clearTimeout(timer);
  }, [known !== undefined, pass?.id, pass?.status]);
  // Pendant un passage, la lumière va d'un sujet à l'autre : le bot relit.
  useEffect(() => {
    if (!running || !groups.length) return;
    let turn = 0;
    const timer = setInterval(() => memoryMap.focus(groups[turn++ % groups.length]!.arm), 900);
    return () => { clearInterval(timer); memoryMap.focus(); };
  }, [running?.id, groups]);

  if (!all.data) return <Pending error={all.error} onRetry={all.again} />;
  const words = (id: string) => { const fact = known!.find(value => value.id === id); return fact && { text: fact.text, sub: fact.subject }; };
  const map = <MemoryMap bot={bot.id} lights={lights} topics={groups} says={words} onOpen={id => go({ view: "memory", item: id })} />;
  const start = async (kind: PassKind) => {
    const reply = await act.run("run", { action: "consolidate", bot: bot.id, kind });
    if (reply && act.here()) go({ view: "passes", item: reply.pass.id }, true);
  };
  const launch = <RunPass busy={act.busy !== undefined || !!running} onRun={kind => void start(kind)} />;
  const next = <p class="sub">{upcoming(bot, now, zone)}</p>;
  if (!pass) return (
    <div class="bot-page"><div class="bot-hero">{map}<Say first="No pass yet." second="Sleep comes after a day.">
      <p class="lead">Each night {bot.name} rereads the day, keeps what matters and lets go of the rest.</p>
      <div class="hero-actions">{launch}</div><Refusal act={act} />{next}
    </Say></div></div>
  );

  const { operations: ops, rejected, status } = pass, kind = KINDS[pass.kind], took = pass.finishedAt ? Date.parse(pass.finishedAt) - Date.parse(pass.startedAt) : undefined;
  const missed = rejected.filter(item => Object.hasOwn(MISSED, item.op)), refused = rejected.filter(item => !Object.hasOwn(MISSED, item.op));
  const aside = [refused.length && `${refused.length} set aside.`, missed.length && `${plural(missed.length, "part")} left out.`].filter(Boolean).join(" ");
  const when = day(pass.startedAt, now, zone), on = when === "Today" ? "today." : when === "Yesterday" ? "yesterday." : `on ${when}.`;
  const [first, second] = status === "running" ? ["Rereading…", `It tidies the ${kind.what}.`] : status === "failed" ? ["No changes.", "This pass failed."] : status === "undone" ? ["Undone.", "Its memory is as it was before."]
    : !ops.length ? aside ? ["Nothing changed.", aside] : ["A quiet pass.", "Nothing to change."] : [`${plural(ops.length, "change")} ${on}`, aside || "Nothing set aside."];
  return (
    <div class="bot-page">
      <div class="bot-hero">{map}<Say first={first} second={second}>
        <p class="lead" role={status === "running" ? "status" : undefined}>{status === "undone" ? "The next pass starts from there." : (ops.length ? pass.summary : pass.summary.replace(/^Nothing to change\.\s*/, "")) || (status === "running" ? "You can keep working. The result appears here." : "")}</p>
        {status !== "running" && <p class="sub">{kind.name}, {inline(when)} at {time(pass.startedAt, zone)}{took !== undefined ? `. It took ${formatDuration(took)}` : ""}{pass.cost ? ` and $${pass.cost < 0.01 ? "0.01 at most" : pass.cost.toFixed(2)}` : ""}.</p>}
        <div class="hero-actions">
          {status === "done" && ops.length > 0 && <button type="button" class="btn primary" onClick={event => { event.currentTarget.closest(".bot-body")?.scrollTo({ top: 0, behavior: "smooth" }); replay(pass); }}>Replay it</button>}
          {launch}
        </div>
        <Refusal act={act} name="run" />{next}
      </Say></div>
      <div class="nights" role="group" aria-label="Passes, oldest first" ref={element => { if (element && !element.dataset.placed) { element.dataset.placed = "true"; element.scrollLeft = element.scrollWidth; } }}>
        {[...list].reverse().map(item => {
          const date = wall(item.startedAt, zone).date;
          return <button type="button" key={item.id} class={`night ${item.status} ${item.kind} ${item.id === pass.id ? "on" : ""}`} aria-pressed={item.id === pass.id} onClick={() => { setUndoing(false); go({ view: "passes", item: item.id }, true); }}
            aria-label={`${KINDS[item.kind].name}, ${day(item.startedAt, now, zone)}, ${item.status === "done" ? plural(item.operations.length, "change") : item.status === "nothing" ? "nothing to change" : item.status}`}>
            <b>{Number(date.slice(8))}</b>{item.operations.length ? item.operations.slice(0, 11).map((op, i) => <i key={i} class={tone(op)} />) : <i />}
          </button>;
        })}
      </div>
      <div class="nights-key" aria-hidden="true"><span><i />Learned</span><span><i class="changed" />Changed</span><span><i class="gone" />Retired</span></div>
      {(ops.length > 0 || rejected.length > 0) && <section class="pass" aria-label="What changed">
        {(ops.length > 0 || pass.undoable) && <Heading title="What changed">{pass.undoable && !undoing && <button type="button" class="link" onClick={() => { act.clear(); setUndoing(true); }}>Undo this pass</button>}</Heading>}
        {undoing && pass.undoable && <Confirm text={`Put its memory back as it was before this pass? ${ops.length === 1 ? "The change is reverted." : `The ${ops.length} changes are reverted together.`}`} yes="Undo the pass" busy={act.busy !== undefined}
          onNo={() => setUndoing(false)} onYes={async () => { halt(); if (await act.run("undo", { action: "undo", bot: bot.id, pass: pass.id })) setUndoing(false); }} />}
        <Refusal act={act} name="undo" />
        <ul class="ops-list">{ops.map((op, i) => <Operation key={i} op={op} now={current === i} undone={status === "undone"} exists={op.op !== "page" && known!.some(fact => fact.id === op.fact)}
          onOpen={() => op.op === "page" ? go({ view: "memory", subject: op.subject }) : go({ view: "memory", item: op.fact })} />)}</ul>
        {missed.length > 0 && <><Heading title="Left out of this pass" /><ul class="aside-list">{missed.map((item, i) => <li key={i}>{item.reason}<span class="sub">{MISSED[item.op]}</span></li>)}</ul></>}
        {refused.length > 0 && <><Heading title="Set aside by the checks" /><ul class="aside-list">{refused.map((item, i) => <li key={i}>{item.reason}<span class="sub">{SIGNS[item.op as PassOperation["op"]]?.[1] || "Rewrote a page"}, refused</span></li>)}</ul></>}
      </section>}
    </div>
  );
}

function Operation({ op, now, undone, exists, onOpen }: { op: PassOperation; now: boolean; undone: boolean; exists: boolean; onOpen(): void }) {
  const [sign, says] = SIGNS[op.op], point = op.op === "page" ? undefined : op.fact;
  return (
    <li class={`op ${op.op} ${now ? "now" : ""} ${undone ? "undone" : ""}`} onPointerEnter={() => memoryMap.hover(point)} onPointerLeave={() => memoryMap.hover()}>
      <span aria-hidden="true">{sign}</span>
      <div>
        {op.op === "merge" && op.from.map(({ id, text }) => <span class="joined" key={id}>{text}</span>)}
        {op.op === "replace" && <span class="was">{op.before}</span>}
        {op.op === "page" ? `Rewrote the page on ${op.subject}` : op.op === "retire" ? <span class="was">{op.text}</span> : op.text}
        <span class="sub">{says}{op.op === "retire" ? `. ${op.reason}` : ""}{(op.op === "page" || exists) && !undone && <>{says && ". "}<button type="button" class="link" onClick={onOpen}>{op.op === "page" ? "Read it" : "Open"}</button></>}</span>
      </div>
    </li>
  );
}

function RunPass({ busy, onRun }: { busy: boolean; onRun(kind: PassKind): void }) {
  const [kind, setKind] = useState<PassKind>("night");
  return <span class="run-pass" role="group" aria-label="Run a pass">
    <button type="button" class="btn" disabled={busy} onClick={() => onRun(kind)}>{busy ? "A pass is running…" : "Run a pass now"}</button>
    <select class="pick" aria-label="Which pass" value={kind} disabled={busy} onChange={event => setKind(event.currentTarget.value as PassKind)}>
      {(Object.keys(KINDS) as PassKind[]).map(name => <option key={name} value={name}>{KINDS[name].run}</option>)}
    </select>
  </span>;
}
