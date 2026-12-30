import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { arrive, Confirm, Fields, Heading, Refusal, Say, Switch, useRegain } from "../../components/bots/parts.tsx";
import { CopyButton } from "../../components/content/CopyButton.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import { useKept } from "../../hooks/use-kept.ts";
import type { BotAct } from "../../hooks/use-bots.ts";
import { DAYS, nextRuns, readCron, sayCron, STEPS, writeCron } from "../../lib/cron.ts";
import type { Rhythm } from "../../lib/cron.ts";
import { plural } from "../../lib/format.ts";
import { daysAway, inline, instant, moment, time, wall } from "../../lib/when.ts";
import type { AutomationDraft, BotAutomation } from "../../protocol/bots.ts";
import type { Desk } from "./desk.ts";

/** Secret d'un hook qu'on vient de créer. Gardé en mémoire jusqu'à ce que la personne dise l'avoir copié : ni stocké, ni rendu une seconde fois par le service. */
type Fresh = { id: string; name: string; url: string; secret: string };
const HOUR = 3_600_000;

export function Automations({ desk }: { desk: Desk }) {
  const { bot, bots, panel, go, zone, now } = desk;
  const act = useBotAct(bots, `${bot.id}/automations`, panel.item);
  const [draft, setDraft] = useKept<Typed>(`${bot.id}/automation`);
  // Plusieurs hooks peuvent être créés avant d'avoir copié le premier secret.
  const [fresh, setFresh] = useKept<Fresh[]>(`${bot.id}/secret`, []);
  const show = (item: Fresh) => setFresh(now => [...now.filter(({ id }) => id !== item.id), item]), hide = (id: string) => setFresh(now => { const left = now.filter(item => item.id !== id); return left.length ? left : undefined; });
  const root = useRef<HTMLDivElement>(null), after = () => root.current?.querySelector<HTMLElement>(".hook-ready") ?? root.current?.querySelector<HTMLElement>(".auto [aria-expanded=true]") ?? root.current?.querySelector<HTMLElement>(".hero-actions .btn");
  useRegain(draft ? 1 : 0, after);
  useRegain(fresh.length, after);
  const list = bot.automations, on = list.filter(item => item.enabled);
  const next = on.flatMap(item => item.nextAt ? [item.nextAt] : []).sort()[0], hooks = on.filter(item => item.trigger.type === "hook").length;
  const save = async (draft: AutomationDraft) => {
    const reply = await act.run("save", { action: "automation", bot: bot.id, draft });
    if (!reply) return false;
    const { automation, secret } = reply;
    if (secret && automation.trigger.type === "hook") show({ id: automation.id, name: automation.name, url: automation.trigger.url, secret });
    if (act.here()) go({ view: "automations", item: automation.id }, true);
    return true;
  };
  const first = next ? `Next ${daysAway(next, now, zone) === 0 ? `at ${time(next, zone)}` : inline(moment(next, now, zone))}.` : hooks ? "Listening." : "Nothing planned.";
  const second = !list.length ? "It only wakes when you write." : `${plural(on.length, "automation")} on${list.length > on.length ? `, ${list.length - on.length} off` : ""}.`;
  return (
    <div ref={root} class="bot-page single">
      <Say first={first} second={second}>
        {!list.length && <p class="lead">Have {bot.name} wake on a schedule, once, or when another program calls.</p>}
        {on.some(item => item.nextAt) && <NextDay desk={desk} list={on} />}
        {!draft && <div class="hero-actions"><button type="button" class="btn primary" onClick={() => { act.clear(); setDraft(typedOf(undefined, zone)); }}>New automation</button></div>}
      </Say>
      {draft && <AutomationForm title="New automation" save="Create" typed={draft} onTyped={setDraft} name={bot.name} zone={zone} act={act} onCancel={() => setDraft(undefined)} onSave={async next => { if (await save(next)) setDraft(undefined); }} />}
      {fresh.map(item => <HookReady key={item.id} fresh={item} name={bot.name} onDone={() => hide(item.id)} />)}
      <div>{list.map(item => <Automation key={item.id} item={item} desk={desk} act={act} open={panel.item === item.id} onToggle={() => go({ view: "automations", ...(panel.item === item.id ? {} : { item: item.id }) }, true)}
            onSave={save} onSecret={secret => show({ id: item.id, name: item.name, url: item.trigger.type === "hook" ? item.trigger.url : "", secret })} />)}</div>
    </div>
  );
}

/** Les vingt-quatre prochaines heures : un point par quart d'heure, un trait à chaque réveil. */
function NextDay({ desk, list }: { desk: Desk; list: BotAutomation[] }) {
  const { bot, zone, now } = desk, quarter = Math.floor(now / 900_000);
  const wakes = useMemo(() => {
    const from = quarter * 900_000, found: { at: number; name: string }[] = [], add = (at: number, name: string) => { if (at >= from && at < from + 24 * HOUR) found.push({ at, name }); };
    const cron = (expression: string, timezone: string, name: string) => { const next = nextRuns(expression, timezone, 96, new Date(from)); if ("runs" in next) for (const run of next.runs) add(run.getTime(), name); };
    for (const { trigger, name } of list) if (trigger.type === "cron") cron(trigger.expression, trigger.timezone, name); else if (trigger.type === "once") add(Date.parse(trigger.at), name);
    const { nightly, time: at } = bot.settings.consolidation, [hour, minute] = at.split(":").map(Number);
    if (nightly) cron(`${minute} ${hour} * * *`, zone, "Consolidation");
    return found.sort((a, b) => a.at - b.at);
  }, [quarter, list, zone, bot.settings.consolidation]);
  const slots = Array.from({ length: 96 }, (_, i) => wakes.filter(wake => Math.floor(wake.at / 900_000) === quarter + i));
  // Une automatisation serrée ne nomme pas ses réveils : seuls les rares portent leur heure.
  const rare = wakes.filter(wake => wakes.filter(other => other.name === wake.name).length < 3), labels: typeof wakes = [];
  for (const wake of rare) if (labels.length < 3 && (wake.at - quarter * 900_000) / HOUR > 3 && (!labels.length || wake.at - labels.at(-1)!.at >= 4 * HOUR)) labels.push(wake);
  return (
    <figure class="day-line" role="img" aria-label={`Next 24 hours: ${wakes.length ? wakes.slice(0, 12).map(wake => `${time(new Date(wake.at).toISOString(), zone)} ${wake.name}`).join(", ") : "no wake planned"}`}>
      <div aria-hidden="true">{slots.map((here, i) => <i key={i} class={!here.length ? "" : here.some(wake => rare.includes(wake)) ? "big" : "run"} title={here.length ? here.map(wake => `${time(new Date(wake.at).toISOString(), zone)} ${wake.name}`).join("\n") : undefined} />)}</div>
      <figcaption aria-hidden="true"><span>Now</span>{labels.map(wake => { const left = (wake.at - quarter * 900_000) / (24 * HOUR) * 100; return <span key={wake.at} class={left > 72 ? "end" : ""} style={{ left: `${left}%` }}>{time(new Date(wake.at).toISOString(), zone)}</span>; })}</figcaption>
    </figure>
  );
}

const says = (item: BotAutomation, now: number, zone: string) => item.trigger.type === "cron" ? sayCron(item.trigger.expression) : item.trigger.type === "once" ? `Once, ${inline(moment(item.trigger.at, now, zone))}` : "When another program calls";

function Automation({ item, desk, act, open, onToggle, onSave, onSecret }: { item: BotAutomation; desk: Desk; act: BotAct; open: boolean; onToggle(): void; onSave(draft: AutomationDraft): Promise<boolean>; onSecret(secret: string): void }) {
  const { bot, zone, now } = desk, { trigger } = item;
  const [mode, setMode] = useState<"remove" | "secret">();
  const [ran, setRan] = useState(false);
  const [draft, setDraft] = useKept<Typed>(`${bot.id}/automation/${item.id}`);
  const title = useRef<HTMLButtonElement>(null);
  useRegain(draft ? 1 : 0, () => title.current);
  const set = (what: "run" | "enable" | "disable" | "remove") => act.run(item.id, { action: "automation-do", bot: bot.id, id: item.id, do: what });
  const other = trigger.type === "cron" && trigger.timezone !== zone ? trigger.timezone.replaceAll("_", " ") : undefined;
  const facts = [item.enabled && item.nextAt && `Next ${inline(moment(item.nextAt, now, zone))}`, item.lastAt && `Last ${inline(moment(item.lastAt, now, zone))}${item.lastResult === "failed" ? ", not delivered" : ""}`, item.createdBy === "agent" && `Created by ${bot.name}${item.fromOutside ? " after an outside message" : ""}`].filter(Boolean);
  if (draft) return <AutomationForm title="Edit this automation" save="Save" initial={item} typed={draft} onTyped={setDraft} name={bot.name} zone={zone} act={act} onCancel={() => setDraft(undefined)} onSave={async next => { if (await onSave(next)) setDraft(undefined); }} />;
  return (
    <article class={`auto ${item.enabled ? "" : "off"}`} aria-label={item.name}>
      <Switch on={item.enabled} label={`${item.name} is on`} disabled={act.busy !== undefined} onChange={on => void set(on ? "enable" : "disable")} />
      <div><h3><button type="button" ref={title} aria-expanded={open} onClick={onToggle}>{item.name}</button></h3><div class="when">{says(item, now, zone)}{other && `, ${other} time`}</div>{facts.length > 0 && <div class={`sub ${item.lastResult === "failed" ? "bad-text" : ""}`}>{facts.join(". ")}</div>}</div>
      <div><button type="button" class="btn" disabled={act.busy !== undefined} aria-label={`Run ${item.name} now`} onClick={async () => { if (await set("run")) { setRan(true); setTimeout(() => setRan(false), 4000); } }}>{ran ? "Started" : "Run now"}</button></div>
      {act.error?.name === item.id && <div class="auto-open"><Refusal act={act} /></div>}
      {open && <div class="auto-open">
        <p class="auto-text">{item.instruction}</p>
        {trigger.type === "cron" && <p class="sub">Cron expression <code>{trigger.expression}</code></p>}
        {trigger.type === "hook" && <CopyLine label="Address" text={trigger.url} />}
        {mode === "remove" ? <Confirm text={trigger.type === "hook" ? "Delete this automation? Its address stops answering." : "Delete this automation?"} yes="Delete it" busy={act.busy !== undefined} onNo={() => setMode(undefined)} onYes={() => void set("remove")} />
          : mode === "secret" ? <Confirm text="Make a new secret? The old one stops working at once." yes="Make a new secret" busy={act.busy !== undefined} onNo={() => setMode(undefined)} onYes={async () => {
            const reply = await act.run(item.id, { action: "automation-secret", bot: bot.id, id: item.id });
            if (reply) { setMode(undefined); onSecret(reply.secret); }
          }} /> : <div class="fact-actions"><button type="button" class="btn" onClick={() => { act.clear(); setDraft(typedOf(item, zone)); }}>Edit</button>{trigger.type === "hook" && <button type="button" class="btn" onClick={() => setMode("secret")}>New secret</button>}<button type="button" class="link erase" onClick={() => setMode("remove")}>Delete</button></div>}
      </div>}
    </article>
  );
}

const CopyLine = ({ label, text, once, block }: { label: string; text: string; once?: boolean; block?: boolean }) => (
  <><div class="name">{label}</div><div class={`copybox ${once ? "once" : ""}`}>{block ? <pre>{text}</pre> : <span>{text}</span>}<CopyButton text={text} label={`Copy the ${label.toLowerCase()}`} /></div></>
);

function HookReady({ fresh, name, onDone }: { fresh: Fresh; name: string; onDone(): void }) {
  return (
    <section class="sheet hook-ready" aria-label="Hook secret" tabIndex={-1}>
      <h3>{fresh.name} is ready</h3>
      <CopyLine label="Address" text={fresh.url} />
      <CopyLine label="Secret" text={fresh.secret} once />
      <p class="upcoming">Copy the secret now. It is shown this once.</p>
      <CopyLine label="Command" block text={`curl ${fresh.url} \\\n  -H "Authorization: Bearer ${fresh.secret}" \\\n  -d "A test for ${name.replace(/["\\$`]/g, "")}"`} />
      <p class="upcoming">Only programs on this computer can reach it. Lost the secret? Make a new one: the old one stops working.</p>
      <div class="sheet-foot"><button type="button" class="btn primary" onClick={onDone}>I’ve saved the secret</button></div>
    </section>
  );
}

const TYPES = { cron: "Repeats", once: "Once", hook: "When called" } as const;
type Type = keyof typeof TYPES;
const EVERY: { value: string; label: string }[] = [{ value: "day", label: "day" }, { value: "weekdays", label: "weekday" }, { value: "week", label: "week, on" }, { value: "month", label: "month, on day" },
  ...STEPS.map(step => ({ value: `hours/${step}`, label: step === 1 ? "hour" : `${step} hours` }))];

/** Ce que la personne a choisi et tapé. La saisie existe tant que la vue la garde, même quand on en regarde une autre. */
interface Typed { type: Type; expression: string; advanced: boolean; once: { date: string; time: string }; name: string; instruction: string }
function typedOf(item: BotAutomation | undefined, home: string): Typed {
  const trigger = item?.trigger, expression = trigger?.type === "cron" ? trigger.expression : "0 9 * * 1";
  return { type: trigger?.type ?? "cron", expression, advanced: !readCron(expression), once: wall(trigger?.type === "once" ? trigger.at : Date.now() + 24 * HOUR, home), name: item?.name ?? "", instruction: item?.instruction ?? "" };
}

function AutomationForm({ title, save, initial, typed, onTyped, name: bot, zone: home, act, onSave, onCancel }: { title: string; save: string; initial?: BotAutomation; typed: Typed; onTyped(change: (now: Typed) => Typed): void; name: string; zone: string; act: BotAct; onSave(draft: AutomationDraft): Promise<void>; onCancel(): void }) {
  const trigger = initial?.trigger, { type, expression, advanced, once, name, instruction } = typed;
  const put = (change: Partial<Typed>) => onTyped(now => ({ ...now, ...change })), setExpression = (next: string) => put({ expression: next }), setOnce = (next: Typed["once"]) => put({ once: next });
  // Une expression garde son fuseau : la modifier ne la déplace pas.
  const zone = trigger?.type === "cron" ? trigger.timezone : home;
  const rhythm = readCron(expression), next = type === "cron" ? nextRuns(expression, zone, 3) : undefined;
  const at = instant(once.date, once.time, home), late = type === "once" && (!at || Date.parse(at) <= Date.now());
  const ready = !!name.trim() && !!instruction.trim() && act.busy === undefined && !(next && "error" in next) && !late;
  const set = (change: Rhythm) => setExpression(writeCron(change)), form = useRef<HTMLFormElement>(null);
  useEffect(() => arrive(form.current?.querySelector<HTMLButtonElement | HTMLInputElement>(".seg [aria-pressed=true], label .field")), []);
  return (
    <form class="sheet" ref={form} aria-label={title} onSubmit={event => {
      event.preventDefault();
      if (!ready) return;
      void onSave({ ...(initial ? { id: initial.id } : {}), name: name.trim(), instruction: instruction.trim(), enabled: initial?.enabled ?? true,
        trigger: type === "cron" ? { type, expression: expression.trim(), timezone: zone } : type === "once" ? { type, at: at! } : { type } });
    }}>
      <Fields busy={act.busy === "save"}>
      <h3>{title}</h3>
      {/* Un hook garde son adresse et son secret : il ne devient pas un cron. */}
      {trigger?.type !== "hook" && <div class="nav-collections seg" role="group" aria-label="What starts it">{(Object.keys(TYPES) as Type[]).filter(key => !initial || key !== "hook").map(key => <button type="button" key={key} class="nav-control" aria-pressed={type === key} onClick={() => put({ type: key })}>{TYPES[key]}</button>)}</div>}
      {type === "cron" && <>
        {!advanced && rhythm ? <Simple rhythm={rhythm} onChange={set} />
          : <div class="sentence"><input class="field code" aria-label="Cron expression" value={expression} spellcheck={false} autocomplete="off" onInput={event => setExpression(event.currentTarget.value)} /></div>}
        <p class={`upcoming ${next && "error" in next ? "bad-text" : ""}`} role="status">{next && ("runs" in next ? `Next: ${next.runs.map(run => inline(moment(run.toISOString(), Date.now(), zone))).join(" · ")}. ${zone.replaceAll("_", " ")} time.` : next.error)}</p>
        <button type="button" class="link" onClick={() => { put({ advanced: !advanced, ...(advanced && !rhythm ? { expression: "0 9 * * 1" } : {}) }); }}>{advanced ? "Use simple choices" : "Write a cron expression"}</button>
      </>}
      {type === "once" && <><div class="sentence">On <input class="pick" type="date" aria-label="Date" value={once.date} onInput={event => setOnce({ ...once, date: event.currentTarget.value })} /> at <input class="pick" type="time" aria-label="Time" value={once.time} onInput={event => setOnce({ ...once, time: event.currentTarget.value })} /></div>
        <p class={`upcoming ${late ? "bad-text" : ""}`} role="status">{late ? "Choose a date in the future." : `${home.replaceAll("_", " ")} time.`}</p></>}
      {type === "hook" && !initial && <p class="upcoming">Another program on this computer calls an address, and {bot} wakes up. You get the address and its secret next.</p>}
      <label class="name">Name<input class="field" value={name} placeholder="Monday report" onInput={event => put({ name: event.currentTarget.value })} /></label>
      <label class="name">What should {bot} do?<textarea value={instruction} placeholder={type === "hook" ? "Sort the request and prepare an answer." : "Sum up the week in five lines."} onInput={event => put({ instruction: event.currentTarget.value })} /></label>
      <Refusal act={act} name="save" />
      <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{act.busy === "save" ? "Saving…" : save}</button><button type="button" class="btn" onClick={() => { act.clear(); onCancel(); }}>Cancel</button></div>
      </Fields>
    </form>
  );
}

/** Une phrase à trous pour les rythmes courants. */
function Simple({ rhythm, onChange }: { rhythm: Rhythm; onChange(rhythm: Rhythm): void }) {
  const at = "time" in rhythm ? rhythm.time : "09:00", value = rhythm.every === "hours" ? `hours/${rhythm.step}` : rhythm.every;
  const change = (next: string) => {
    const step = /^hours\/(\d+)$/.exec(next)?.[1];
    onChange(step ? { every: "hours", step: Number(step), minute: rhythm.every === "hours" ? rhythm.minute : 0 } : next === "week" ? { every: "week", days: [1], time: at } : next === "month" ? { every: "month", day: 1, time: at } : { every: next as "day" | "weekdays", time: at });
  };
  return (
    <div class="sentence">Every
      <select class="pick" aria-label="Rhythm" value={value} onChange={event => change(event.currentTarget.value)}>{EVERY.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
      {rhythm.every === "week" && <span class="days" role="group" aria-label="Days">{[1, 2, 3, 4, 5, 6, 0].map(day => {
        const on = rhythm.days.includes(day);
        // Sans aucun jour, l'expression n'existe pas : le dernier reste choisi.
        return <button type="button" key={day} aria-pressed={on} aria-label={DAYS[day]} title={DAYS[day]} onClick={() => { const days = on ? rhythm.days.filter(item => item !== day) : [...rhythm.days, day].sort(); if (days.length) onChange({ ...rhythm, days }); }}>{DAYS[day]![0]}</button>;
      })}</span>}
      {rhythm.every === "month" && <select class="pick" aria-label="Day of the month" value={rhythm.day} onChange={event => onChange({ ...rhythm, day: Number(event.currentTarget.value) })}>{Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>}
      {rhythm.every === "hours" ? <>at minute <select class="pick" aria-label="Minute" value={rhythm.minute} onChange={event => onChange({ ...rhythm, minute: Number(event.currentTarget.value) })}>{[...new Set([0, 5, 10, 15, 20, 30, 45, rhythm.minute])].sort((a, b) => a - b).map(minute => <option key={minute} value={minute}>{minute}</option>)}</select></>
        : <>at <input class="pick" type="time" aria-label="Time" value={rhythm.time} onInput={event => { if (event.currentTarget.value) onChange({ ...rhythm, time: event.currentTarget.value }); }} /></>}
    </div>
  );
}
