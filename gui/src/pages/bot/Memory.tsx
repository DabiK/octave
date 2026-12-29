import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { arrive, Confirm, Fields, Heading, Pending, Refusal, Say } from "../../components/bots/parts.tsx";
import { Markdown } from "../../components/content/Markdown.tsx";
import { Back, Search } from "../../components/content/icons.tsx";
import { allFacts, useBotAct, useBotData } from "../../hooks/use-bots.ts";
import { useKept } from "../../hooks/use-kept.ts";
import { plural } from "../../lib/format.ts";
import { daysAway, inline, moment, day } from "../../lib/when.ts";
import type { BotFact, FactKind, FactStatus, FactTrace, Trust } from "../../protocol/bots.ts";
import { memoryMap } from "../../particles/memory.ts";
import { decisionsOf, Decisions } from "./Decisions.tsx";
import { MemoryMap, topics, topOf, weight } from "./MemoryMap.tsx";
import type { Desk } from "./desk.ts";

export const KINDS: Record<FactKind, string> = { preference: "Preference", decision: "Decision", fact: "Fact", lesson: "Lesson", person: "Person" };
const STATUSES: Record<FactStatus, string> = { active: "Current", superseded: "Replaced", archived: "Retired", forgotten: "Forgotten" };
const trustOf = (trust: Trust, bot: string) => trust === "owner" ? "From you" : trust === "agent" ? `Noted by ${bot}` : "From outside";
const memories = (count: number) => plural(count, "memory", "memories");
const PAGE = 100, FIRST = 8;
/** Souvenir en cours d'écriture : il attend la personne, même quand elle regarde une autre vue. */
interface Typed { text: string; subject: string; kind: FactKind }

export function Memory({ desk }: { desk: Desk }) {
  const { bots, bot, panel, go, zone, now } = desk;
  const { subject, item } = panel;
  const all = useBotData(bots, bot.id, () => allFacts(bots, bot.id));
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [kind, setKind] = useState<FactKind | "">("");
  const [status, setStatus] = useState<FactStatus>("active");
  const [essential, setEssential] = useState(false);
  // Une recherche commencée pendant l'appel compte comme être parti ailleurs.
  const act = useBotAct(bots, `${bot.id}/memory`, JSON.stringify([subject, item, query, kind, status, essential]));
  const [pages, setPages] = useState(1);
  const [whole, setWhole] = useState(false);
  /** Pages lues au-delà de ce que montre la carte. */
  const [beyond, setBeyond] = useState(0);
  const [adding, setAdding] = useKept<Typed>(`${bot.id}/memory`);
  const bare = useRef(false), sought = useRef<string | undefined>(undefined);
  const [forgotten, setForgotten] = useState<BotFact>();
  const [added, setAdded] = useState<{ id: string; from: DOMRect }>();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const timer = setTimeout(() => { setAsked(query.trim()); setPages(1); }, 180); return () => clearTimeout(timer); }, [query]);
  const clear = () => { setQuery(""); setAsked(""); setKind(""); setStatus("active"); setEssential(false); setPages(1); };

  const narrowed = !!(asked || kind || essential || status !== "active"), filtered = narrowed || !!subject;
  const found = useBotData(bots, JSON.stringify([bot.id, filtered, asked, kind, status, essential, subject, pages]), async () => {
    if (!filtered) return undefined;
    const facts: BotFact[] = [];
    let total = 0;
    for (let page = 0; page < pages; page++) {
      const view = await bots.call({ action: "memory", bot: bot.id, status, offset: page * PAGE, ...(asked ? { query: asked } : {}), ...(kind ? { kind } : {}), ...(subject ? { subject } : {}), ...(essential ? { essential: true } : {}) });
      facts.push(...view.facts);
      total = view.total;
      if (facts.length >= total) break;
    }
    return { facts, total };
  });
  const trace = useBotData<FactTrace | undefined>(bots, `${bot.id}/${item ?? ""}`, async () => item ? await bots.call({ action: "trace", bot: bot.id, id: item }) : undefined);
  const rest = useBotData(bots, `${bot.id}/${beyond}/${all.data?.facts.length ?? 0}`, async () => {
    const facts: BotFact[] = [], from = all.data?.facts.length ?? 0;
    for (let page = 0; page < beyond; page++) facts.push(...(await bots.call({ action: "memory", bot: bot.id, offset: from + page * PAGE })).facts);
    return facts;
  });
  const page = useBotData(bots, `${bot.id}/${subject ?? ""}`, async () => subject ? await bots.call({ action: "page", bot: bot.id, subject }) : undefined);

  const known = all.data?.facts, groups = useMemo(() => topics(bot.id, known ?? []), [bot.id, known]);
  const hits = narrowed && !found.stale ? found.data?.facts : undefined;
  const lights = useMemo(() => {
    const arms = new Map(groups.map(topic => [topic.name, topic.arm])), past = status !== "active", shining = hits && new Set(hits.map(fact => fact.id));
    // Les souvenirs passés s'allument à la place des présents : leur sujet peut n'avoir plus de bras.
    return (past ? hits ?? [] : [...known ?? []].reverse()).flatMap(fact => {
      const arm = arms.get(topOf(fact.subject));
      return arm === undefined ? [] : [{ id: fact.id, arm, weight: fact.essential === "proposed" ? 1 : weight(fact), asks: fact.essential === "proposed", dim: !past && !!shining && !shining.has(fact.id) }];
    });
  }, [groups, known, hits, status]);
  // Le souvenir ajouté rejoint son bras depuis le bouton qui l'a enregistré.
  useEffect(() => { if (added && lights.some(light => light.id === added.id)) { memoryMap.fly(added.id, added.from); setAdded(undefined); } }, [added, lights]);

  const open = (id: string | undefined) => go({ view: "memory", ...(id ? { item: id } : {}), ...(subject ? { subject } : {}) }, true);
  const reveal = (id: string) => open(id === item ? undefined : id);
  // Ouvrir un souvenir l'amène sous les yeux, d'où qu'on vienne : la carte, un passage, une notification ou son adresse.
  useEffect(() => {
    if (!item) { sought.current = undefined; return; }
    const row = sought.current === item ? undefined : list.current?.querySelector(`[data-fact="${CSS.escape(item)}"] .fact-facts, [data-fact="${CSS.escape(item)}"] form`)?.closest("[data-fact]");
    if (row) { sought.current = item; row.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
  });
  const words = (id: string) => { const fact = [...known ?? [], ...hits ?? []].find(value => value.id === id); return fact && { text: fact.text, sub: `${fact.subject} · ${trustOf(fact.trust, bot.name)}` }; };
  const forget = async (fact: BotFact) => {
    memoryMap.fall(fact.id);
    if (await act.run("forget", { action: "fact", bot: bot.id, id: fact.id, do: "forget" })) { setForgotten(fact); if (act.here()) open(undefined); }
    else memoryMap.light(fact.id, true);
  };

  if (!all.data) return <Pending error={all.error} onRetry={all.again} />;
  const count = all.data.total, waiting = decisionsOf(bot).length, { tokens, limit } = all.data.essential;
  const map = <MemoryMap bot={bot.id} lights={lights} topics={groups} subject={subject && topOf(subject)} says={words}
    onSubject={name => go({ view: "memory", ...(name ? { subject: name } : {}) })} onOpen={reveal} />;
  const add = () => { act.clear(); setAdding(now => now ?? { text: "", subject: subject ?? "", kind: "fact" }); };
  const form = adding && <FactForm title={`What should ${bot.name} remember?`} subjects={all.data.subjects.map(row => row.subject)} typed={adding} onTyped={setAdding} save="Remember it" act={act}
    onCancel={() => setAdding(undefined)} onSave={async (fact, button) => {
      const from = button.getBoundingClientRect(), saved = await act.run("save", { action: "remember", bot: bot.id, ...fact });
      if (!saved) return;
      setAdding(undefined);
      if (!act.here()) return;
      setAdded({ id: saved.fact.id, from });
      open(saved.fact.id);
    }} />;

  // Le bot peut noter son premier fait pendant que la personne écrit le sien : la page attend la fin de sa phrase pour changer.
  bare.current = status === "active" && !item && (!count || bare.current && !!adding);
  if (bare.current) return (
    <div class="bot-page">
      <div class="bot-hero">{map}<Say first={count ? `${memories(count)}.` : "Nothing remembered yet."} second="It starts with a conversation.">
        <Decisions desk={desk} />
        <p class="lead">Talk to it, or tell it one thing it should always know. Each memory lights a point here.</p>
        <div class="hero-actions"><button type="button" class="btn primary" onClick={desk.talk}>Talk to it</button><button type="button" class="btn" onClick={add}>Add a memory</button>
          <button type="button" class="link" onClick={() => setStatus("forgotten")}>See forgotten memories</button></div>
      </Say></div>
      {form}
    </div>
  );

  const shown = filtered ? found.data?.facts : known!, rowOf = (fact: BotFact) => (
    <FactRow key={fact.id} fact={fact} desk={desk} open={fact.id === item} trace={!trace.stale && fact.id === item ? trace.data : undefined} act={act}
      subjects={all.data!.subjects.map(row => row.subject)} onToggle={() => open(fact.id === item ? undefined : fact.id)} onOpen={reveal} onForget={() => void forget(fact)} />
  );
  const read = new Set(known!.map(fact => fact.id)), loaded = [...known!, ...(whole ? rest.data ?? [] : []).filter(fact => !read.has(fact.id))];
  // Les premiers de chaque groupe, et toujours celui qui est ouvert : ce que le bot apprend entre-temps ne le retire pas de sous les yeux.
  const few = (facts: BotFact[]) => whole ? facts : facts.filter((fact, i) => i < FIRST || fact.id === item);
  const recent = few(loaded.filter(fact => daysAway(fact.createdAt, now, zone) >= -1)), before = few(loaded.filter(fact => daysAway(fact.createdAt, now, zone) < -1));
  const drawn = filtered ? shown : [...recent, ...before], lost = item && !trace.stale && drawn && !drawn.some(fact => fact.id === item);
  const deeper = subject ? all.data.subjects.filter(row => row.subject.startsWith(`${subject}/`)) : [];
  return (
    <div class="bot-page">
      <div class="bot-hero">
        {map}
        {subject ? <div>
          <button type="button" class="crumb" onClick={() => go({ view: "memory" })}><Back />All memories</button>
          <Say first={subject[0]!.toUpperCase() + subject.slice(1)} second={found.data && !found.stale ? memories(found.data.total) : "Reading…"}>
            {page.data && !page.stale && !page.error && page.data.body && <div class="page-text"><Markdown text={page.data.body} />
              <p class="sub">Written by {bot.name} from these memories, {inline(day(page.data.generatedAt, now, zone))}.</p></div>}
            {deeper.length > 0 && <div class="chips" role="group" aria-label={`Inside ${subject}`}>{deeper.map(row =>
              <button type="button" class="chip" key={row.subject} onClick={() => go({ view: "memory", subject: row.subject })}>{row.subject.slice(subject.length + 1)} {row.facts}</button>)}</div>}
          </Say>
        </div> : <Say first={`${memories(count)}.`} second={waiting ? `${plural(waiting, "decision")} for you.` : "Nothing waits for you."}><Decisions desk={desk} /></Say>}
      </div>
      <div class="bot-cols">
        <div>
          <div class="find-row">
            <label class="find"><Search /><input type="search" placeholder="Search its memory" aria-label="Search its memory" value={query} autocomplete="off" spellcheck={false}
              onInput={event => setQuery(event.currentTarget.value)}
              onKeyDown={event => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); } }} /></label>
            <button type="button" class="btn primary" onClick={add}>Add a memory</button>
            <select class="pick" aria-label="Subject" value={subject ?? ""} onChange={event => go({ view: "memory", ...(event.currentTarget.value ? { subject: event.currentTarget.value } : {}) })}>
              <option value="">Every subject</option>
              {[...new Set([...all.data.subjects.flatMap(row => [topOf(row.subject), row.subject]), ...(subject ? [subject] : [])])].map(name => <option key={name} value={name}>{name}</option>)}
            </select>
            <select class="pick" aria-label="Kind" value={kind} onChange={event => { setKind(event.currentTarget.value as FactKind | ""); setPages(1); }}>
              <option value="">Every kind</option>{Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <select class="pick" aria-label="State" value={status} onChange={event => { setStatus(event.currentTarget.value as FactStatus); setPages(1); }}>
              {Object.entries(STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {form}
          <div ref={list} class="facts" aria-busy={filtered && found.stale}>
            {!item && <Refusal act={act} name="forget" />}
            {forgotten && <p class="settled flat" role="status">Forgotten. “{forgotten.text}” no longer comes to mind. <button type="button" class="link" onClick={async () => {
              if (await act.run("restore", { action: "fact", bot: bot.id, id: forgotten.id, do: "restore" })) { memoryMap.ring(forgotten.id); setForgotten(undefined); }
            }}>Undo</button><Refusal act={act} name="restore" /></p>}
            {lost && (trace.data ? <><Heading title="Opened" /><ul class="facts-list">{rowOf(trace.data.fact)}</ul></>
              : trace.error && <p class="settled flat" role="status">This memory no longer exists. <button type="button" class="link" onClick={() => open(undefined)}>Close</button></p>)}
            {!shown ? <Pending error={found.error} onRetry={found.again} />
              : filtered && !shown.length ? <div class="bot-blank"><h3>Nothing matches.</h3><p>{asked ? `No memory mentions “${asked}”.` : "No memory of this kind."}</p><button type="button" class="btn" onClick={() => { clear(); if (subject) go({ view: "memory" }, true); }}>Clear the search</button></div>
              : filtered ? <>
                <Heading title={essential && !asked && !kind ? "Always in mind" : memories(found.data!.total)}>{narrowed && <button type="button" class="link" onClick={clear}>Clear</button>}</Heading>
                <ul class="facts-list" aria-label="Memories">{shown.map(rowOf)}</ul>
                {shown.length < found.data!.total && <button type="button" class="btn bot-more" onClick={() => setPages(pages + 1)}>Show more</button>}
              </> : <>
                {recent.length > 0 && <><Heading title="Learned since yesterday" /><ul class="facts-list" aria-label="Learned since yesterday">{recent.map(rowOf)}</ul></>}
                {before.length > 0 && <><Heading title={recent.length ? "Before that" : "Memories"} /><ul class="facts-list" aria-label="Memories">{before.map(rowOf)}</ul></>}
                {!whole ? count > recent.length + before.length && <button type="button" class="btn bot-more" onClick={() => setWhole(true)}>Show all {count}</button>
                  : count > loaded.length && <button type="button" class="btn bot-more" disabled={rest.stale} onClick={() => setBeyond(beyond + 1)}>Show more</button>}
                {whole && rest.error && <p class="bot-refusal bad-text" role="alert">{rest.error}</p>}
              </>}
          </div>
        </div>
        <section class="mind" aria-label="Always in mind">
          <h3>Always in mind</h3>
          <p class="sub">Loaded before every answer. Room for {Math.max(0, limit - tokens).toLocaleString("en-US")} more tokens of {limit.toLocaleString("en-US")}.</p>
          <div class="gauge" style={{ "--full": `${Math.min(100, tokens / limit * 100).toFixed(1)}%` }} role="img" aria-label={`${tokens.toLocaleString("en-US")} of ${limit.toLocaleString("en-US")} tokens used`} />
          <button type="button" class="link" aria-pressed={essential} onClick={() => { setEssential(!essential); setPages(1); }}>{essential ? "Show every memory" : "Show only these"}</button>
        </section>
      </div>
    </div>
  );
}

function FactRow({ fact, desk, open, trace, act, subjects, onToggle, onOpen, onForget }: {
  fact: BotFact; desk: Desk; open: boolean; trace?: FactTrace; act: ReturnType<typeof useBotAct>; subjects: string[]; onToggle(): void; onOpen(id: string): void; onForget(): void;
}) {
  const { bot, now, zone } = desk;
  return (
    <li class={`fact ${fact.status === "active" ? "" : "gone"}`} data-fact={fact.id} onPointerEnter={() => memoryMap.hover(fact.id)} onPointerLeave={() => memoryMap.hover()}>
      <button type="button" class="fact-line" aria-expanded={open} onClick={onToggle}>
        <span class="fact-text">{fact.text}</span>
        <span class="fact-meta">
          <span><i class={`trust ${fact.trust}`} />{trustOf(fact.trust, bot.name)}</span><span>{KINDS[fact.kind]}</span><span>{fact.subject}</span>
          {fact.essential === "yes" && <span>Always in mind</span>}<span>{fact.status === "active" ? day(fact.createdAt, now, zone) : `${STATUSES[fact.status]}${fact.validTo ? ` ${inline(day(fact.validTo, now, zone))}` : ""}`}</span>
        </span>
      </button>
      {open && <FactDetail fact={fact} desk={desk} trace={trace} act={act} subjects={subjects} onOpen={onOpen} onForget={onForget} />}
    </li>
  );
}

function FactDetail({ fact, desk, trace, act, subjects, onOpen, onForget }: {
  fact: BotFact; desk: Desk; trace?: FactTrace; act: ReturnType<typeof useBotAct>; subjects: string[]; onOpen(id: string): void; onForget(): void;
}) {
  const { bot, now, zone, go, panel } = desk;
  const [erasing, setErasing] = useState(false);
  const [typed, setTyped] = useKept<Typed>(`${bot.id}/memory/${fact.id}`);
  const change = (name: string, what: "accept" | "promote" | "demote" | "restore" | "erase") => act.run(name, { action: "fact", bot: bot.id, id: fact.id, do: what });
  if (typed) return (
    <div class="fact-open"><FactForm title="What is true now" typed={typed} onTyped={setTyped} subjects={subjects} save="Save" note="The old value stays in its history." act={act} onCancel={() => setTyped(undefined)} onSave={async next => {
      const saved = await act.run("save", { action: "remember", bot: bot.id, id: fact.id, ...next });
      if (!saved) return;
      setTyped(undefined);
      if (act.here()) go({ view: "memory", item: saved.fact.id, ...(panel.subject ? { subject: panel.subject } : {}) }, true);
      memoryMap.ring(saved.fact.id);
    }} /></div>
  );
  const active = fact.status === "active", kept = fact.essential === "yes";
  return (
    <div class="fact-open">
      <dl class="fact-facts">
        <dt>From</dt><dd>{fact.source.label}, {inline(moment(fact.source.at, now, zone))}</dd>
        <dt>Came to mind</dt><dd>{!fact.reads ? "Never" : `${fact.reads === 1 ? "Once" : `${fact.reads} times`}${fact.lastReadAt ? `, ${fact.reads === 1 ? "" : "last "}${inline(day(fact.lastReadAt, now, zone))}` : ""}`}</dd>
        {trace && trace.before.length > 0 && <><dt>Before</dt><dd><ol>{trace.before.map(old => <li key={old.id}><span class="was">{old.text}</span>{old.validTo && <span class="sub"> until {inline(day(old.validTo, now, zone))}</span>}</li>)}</ol></dd></>}
        {trace && trace.merged.length > 0 && <><dt>Joined from</dt><dd><ol>{trace.merged.map(old => <li key={old.id}>{old.text}</li>)}</ol></dd></>}
        {fact.supersededBy && <><dt>Replaced by</dt><dd><button type="button" class="link" onClick={() => onOpen(fact.supersededBy!)}>See the newer memory</button></dd></>}
      </dl>
      <Refusal act={act} />
      {erasing ? <Confirm text="Erase this memory, its page and the conversation excerpt it came from? This cannot be undone." yes="Erase permanently" busy={act.busy !== undefined} onNo={() => setErasing(false)} onYes={async () => {
        memoryMap.fall(fact.id);
        if (await change("erase", "erase") && act.here()) go({ view: "memory", ...(panel.subject ? { subject: panel.subject } : {}) }, true);
      }} /> : <div class="fact-actions">
        {active && <button type="button" class="btn" onClick={() => { act.clear(); setTyped({ text: fact.text, subject: fact.subject, kind: fact.kind }); }}>Correct</button>}
        {active && <button type="button" class="btn" disabled={act.busy !== undefined} onClick={async () => { if (await change("essential", kept ? "demote" : fact.essential === "proposed" ? "accept" : "promote")) memoryMap.ring(fact.id); }}>{kept ? "No longer keep in mind" : "Keep always in mind"}</button>}
        {active && <button type="button" class="btn" disabled={act.busy !== undefined} onClick={onForget}>Forget</button>}
        {(fact.status === "archived" || fact.status === "forgotten") && <button type="button" class="btn" disabled={act.busy !== undefined} onClick={() => void change("restore", "restore")}>Bring it back</button>}
        <button type="button" class="link erase" onClick={() => { act.clear(); setErasing(true); }}>Erase permanently</button>
      </div>}
    </div>
  );
}

function FactForm({ title, typed, subjects, save, note, act, onTyped, onSave, onCancel }: {
  title: string; typed: Typed; subjects: string[]; save: string; note?: string; act: ReturnType<typeof useBotAct>;
  onTyped(change: (now: Typed) => Typed): void; onSave(fact: Typed, button: Element): Promise<void>; onCancel(): void;
}) {
  const { text, subject: about, kind } = typed, put = (change: Partial<Typed>) => onTyped(now => ({ ...now, ...change }));
  const input = useRef<HTMLTextAreaElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => arrive(input.current), []);
  const ready = text.trim() !== "" && about.trim() !== "" && act.busy === undefined;
  return (
    <form class="sheet" aria-label={title} onSubmit={event => { event.preventDefault(); if (ready) void onSave({ text: text.trim(), subject: about.trim(), kind }, button.current!); }}>
      <Fields busy={act.busy === "save"}>
      <label class="name">{title}<textarea ref={input} value={text} placeholder="One sentence, one fact." onInput={event => put({ text: event.currentTarget.value })} /></label>
      <div class="sentence">
        <select class="pick" aria-label="Kind of memory" value={kind} onChange={event => put({ kind: event.currentTarget.value as FactKind })}>{Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        about <input class="pick" aria-label="About" list="bot-subjects" value={about} placeholder="project" autocomplete="off" spellcheck={false} onInput={event => put({ subject: event.currentTarget.value })} />
        <datalist id="bot-subjects">{subjects.map(name => <option key={name} value={name} />)}</datalist>
      </div>
      {note && <p class="upcoming">{note}</p>}
      <Refusal act={act} name="save" />
      <div class="sheet-foot"><button ref={button} type="submit" class="btn primary" disabled={!ready}>{act.busy === "save" ? "Saving…" : save}</button><button type="button" class="btn" onClick={() => { act.clear(); onCancel(); }}>Cancel</button></div>
      </Fields>
    </form>
  );
}
