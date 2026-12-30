import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { BotModel } from "../../components/bots/BotModel.tsx";
import { arrive, Confirm, Fields, Refusal, Switch, useRegain } from "../../components/bots/parts.tsx";
import { ModelPicker } from "../../components/providers/ModelPicker.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import { forgetKept, useKept } from "../../hooks/use-kept.ts";
import type { BotAct } from "../../hooks/use-bots.ts";
import { askPermission, permission } from "../../lib/notify.ts";
import { timeZones } from "../../lib/when.ts";
import type { BotChannel, BotSettings as Settings, NotificationKind, SettingsChange } from "../../protocol/bots.ts";
import { linkLine } from "./Connections.tsx";
import type { Desk } from "./desk.ts";

const NOTICES: Record<NotificationKind, string> = { message: "Messages", approval: "Approvals", goal: "Goals", memory: "Memory", automation: "Automations", error: "Problems" };
const SOUL_MAX = 8000;

const Row = ({ name, sub, tall, children }: { name: string; sub?: ComponentChildren; tall?: boolean; children: ComponentChildren }) =>
  <div class={`row ${tall ? "tall" : ""}`}><div><span class="provider-name">{name}</span>{sub && <span class="sub">{sub}</span>}</div><div>{children}</div></div>;

export function BotSettings({ desk, defaults, onRemoved }: { desk: Desk; defaults?: { model: string; effort: string }; onRemoved(): void }) {
  const { bot, bots, launcher, store, client } = desk, { settings } = bot, { consolidation, notifications } = settings;
  const act = useBotAct(bots, `${bot.id}/settings`);
  // Une écriture après l'autre, chacune sur les réglages que la précédente a laissés. Rien n'est désactivé pendant ce temps : le focus
  // reste où il est, et deux gestes rapprochés comptent tous les deux.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const after = <T,>(write: () => Promise<T>) => { const next = queue.current.then(write); queue.current = next; return next; };
  const save = (name: string, change: SettingsChange | ((now: Settings) => SettingsChange)) => after(() =>
    act.run(name, { action: "update", bot: bot.id, change: typeof change === "function" ? change(bots.state.details[bot.id]?.settings ?? settings) : change }));
  const night = (change: Partial<Settings["consolidation"]>) => save("night", now => ({ consolidation: { ...now.consolidation, ...change } }));
  const notify = (change: (now: Settings["notifications"]) => Partial<Settings["notifications"]>) => void save("notices", now => ({ notifications: { ...now.notifications, ...change(now.notifications) } }));
  const power = (action: "start" | "stop") => { if (act.busy !== "power") void after(() => act.run("power", { action, bot: bot.id })); };
  const running = bot.state !== "stopped";
  const [typed, setTyped] = useState("");
  const [allowed, setAllowed] = useState(permission);
  const models = store.state.settings;
  return (
    <div class="bot-page single bot-settings">
      <h2 class="settings-title">Settings</h2>
      <h3 class="settings-heading">Who it is</h3>
      <Row name="Name"><Draft kept={`${bot.id}/name`} label="Name" value={settings.name} act={act} name="name" max={60} onSave={name => save("name", { name })} /></Row>
      <Row name="Identity" sub={`Only you write this. ${settings.name} reads it before every answer.`} tall><Draft kept={`${bot.id}/soul`} label="Identity" long value={settings.soul} act={act} name="soul" max={SOUL_MAX} placeholder="Who it is, how it speaks, what it must never do." onSave={soul => save("soul", { soul })} /></Row>
      <FolderRow kept={`${bot.id}/folder`} folder={settings.folder} act={act} pick={signal => launcher.pickFolder(signal)} onSave={folder => save("folder", { folder })} />
      <Row name="Messaging apps" sub={bot.links.map(linkLine).join(" ") || `No messaging app yet. Link one to talk to ${settings.name} from there.`}><button type="button" class="btn" onClick={() => desk.go({ view: "connections" })}>Open connections</button></Row>

      <h3 class="settings-heading">How it thinks</h3>
      <Row name="Model" sub="Used from its next turn."><BotModel id="bot-settings" settings={models} client={client} defaults={defaults} model={settings.model} effort={settings.effort}
        onModel={model => save("model", { model })} onEffort={effort => save("model", { effort })} /></Row>
      <Refusal act={act} name="model" />
      <Row name="Memories recalled" sub="Looked up when a turn starts. Zero turns this off."><NumberField label="Memories recalled" value={settings.recall} max={20} onSave={recall => void save("recall", { recall })} /></Row>
      <Refusal act={act} name="recall" />
      <Row name="Sessions at once" sub={settings.sessions ? "It opens them for long work, and you see them in your list." : "Off. It does the work itself."}><NumberField label="Sessions at once" value={settings.sessions} max={8} onSave={sessions => void save("sessions", { sessions })} /></Row>
      <Refusal act={act} name="sessions" />
      <Row name="Time zone" sub="Its schedules follow this clock."><select class="pick" aria-label="Time zone" value={settings.timezone} onChange={event => void save("zone", { timezone: event.currentTarget.value })}>
        {[...new Set([settings.timezone, ...timeZones()])].map(zone => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}</select></Row>
      <Refusal act={act} name="zone" />
      <Row name={bot.state === "error" ? "Not running" : running ? "Running" : "Stopped"} sub={bot.state === "error" ? bot.problem ?? "Octave does not know why." : running ? "It wakes on its own for its goals and automations." : "Nothing wakes it. Its memory waits."}>
        {bot.state === "error" && <button type="button" class="btn" onClick={() => power("start")}>Restart</button>}
        <button type="button" class="btn" onClick={() => power(running ? "stop" : "start")}>{running ? "Stop" : "Start"}</button></Row>
      <Refusal act={act} name="power" />

      <h3 class="settings-heading">Consolidation</h3>
      <Row name="Hour" sub="The same for every pass."><TimeField label="Consolidation time" value={consolidation.time} onSave={time => void night({ time })} /></Row>
      <Row name="Every night" sub="Rereads the day."><Switch on={consolidation.nightly} label="Every night" onChange={nightly => void night({ nightly })} /></Row>
      <Row name="Every week" sub="Joins what repeats, on Monday."><Switch on={consolidation.weekly} label="Every week" onChange={weekly => void night({ weekly })} /></Row>
      <Row name="Every month" sub="Retires what no longer serves, on the 1st."><Switch on={consolidation.monthly} label="Every month" onChange={monthly => void night({ monthly })} /></Row>
      {models && <Row name="Model for these passes"><ModelPicker id="bot-night-model" label="Model for passes" value={consolidation.model} settings={models} client={client} empty="Same as the bot" onChange={model => night({ model })} /></Row>}
      <Refusal act={act} name="night" />

      <h3 class="settings-heading">Messages it sends</h3>
      <Row name="Before a message leaves" sub={settings.outbox === "ask" ? "Each one waits for you." : "They leave on their own."}>
        <div class="nav-collections seg" role="group" aria-label="Sending rule">
          <button type="button" class="nav-control" aria-pressed={settings.outbox === "ask"} onClick={() => void save("outbox", { outbox: "ask" })}>Ask me first</button>
          <button type="button" class="nav-control" aria-pressed={settings.outbox === "allow"} onClick={() => void save("outbox", { outbox: "allow" })}>Send freely</button>
        </div></Row>
      <Refusal act={act} name="outbox" />
      <Channels desk={desk} act={act} />

      <h3 class="settings-heading">Notifications</h3>
      <Row name="Desktop notifications" sub={!notifications.desktop || allowed === "granted" ? "Besides the list in Activity." : allowed === "default" ? "This window may not show them yet." : "Blocked in this window. The list in Activity still works."}>
        {notifications.desktop && allowed === "default" && <button type="button" class="btn" onClick={async () => setAllowed(await askPermission())}>Allow</button>}<Switch on={notifications.desktop} label="Desktop notifications" onChange={desktop => notify(() => ({ desktop }))} /></Row>
      <Row name="Quiet hours" sub={notifications.quiet ? "The desktop stays silent." : "Off."}>
        {notifications.quiet && <><TimeField label="Quiet from" value={notifications.quiet.from} onSave={from => notify(({ quiet }) => ({ quiet: { to: "07:30", ...quiet, from } }))} /> to <TimeField label="Quiet until" value={notifications.quiet.to} onSave={to => notify(({ quiet }) => ({ quiet: { from: "22:00", ...quiet, to } }))} /></>}
        <Switch on={!!notifications.quiet} label="Quiet hours" onChange={on => notify(() => ({ quiet: on ? { from: "22:00", to: "07:30" } : null }))} /></Row>
      <Row name="Tell me about" sub="The others stay in the list, already read." tall><div class="chips" role="group" aria-label="Tell me about">{(Object.keys(NOTICES) as NotificationKind[]).map(kind => {
        const on = !notifications.muted.includes(kind);
        return <button type="button" key={kind} class={`chip ${on ? "on" : ""}`} aria-pressed={on} onClick={() => notify(({ muted }) => ({ muted: on ? [...muted.filter(item => item !== kind), kind] : muted.filter(item => item !== kind) }))}>{NOTICES[kind]}</button>;
      })}</div></Row>
      <Refusal act={act} name="notices" />

      <h3 class="settings-heading">Delete</h3>
      <Row name={`Delete ${settings.name}`} sub="Its memory, goals and automations go with it. This cannot be undone.">
        <form class="drop-form" onSubmit={async event => { event.preventDefault(); if (typed.trim() === settings.name && await after(() => act.run("remove", { action: "remove", bot: bot.id }))) { forgetKept(bot.id); onRemoved(); } }}>
          <input class="field" aria-label="Type its name to confirm" placeholder={`Type ${settings.name}`} value={typed} autocomplete="off" onInput={event => setTyped(event.currentTarget.value)} />
          <button type="submit" class="btn danger" disabled={typed.trim() !== settings.name || act.busy === "remove"}>Delete</button>
        </form></Row>
      <Refusal act={act} name="remove" />
    </div>
  );
}

/** Texte gardé seulement quand la personne l'enregistre. Tant qu'elle écrit, une relecture de la fiche ne l'efface pas. */
function Draft({ kept, label, value, long, max, placeholder, act, name, onSave }: { /** Où garder la saisie quand la vue change. */ kept: string; label: string; value: string; long?: boolean; max: number; placeholder?: string; act: BotAct; name: string; onSave(value: string): Promise<unknown> }) {
  const [draft, setDraft] = useKept<string>(kept), input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const shown = draft ?? value, dirty = draft !== undefined && draft !== value, ready = dirty && (long || !!shown.trim());
  // Les deux boutons disparaissent avec la saisie : le focus revient au champ.
  const back = () => { if (document.activeElement === document.body || document.activeElement?.closest("form") === input.current?.form) input.current?.focus({ preventScroll: true }); };
  const field = { ref: input, "aria-label": label, value: shown, maxLength: max, placeholder, onInput: (event: { currentTarget: { value: string } }) => setDraft(event.currentTarget.value === value ? undefined : event.currentTarget.value) };
  return (
    <form class={`draft ${long ? "long" : ""}`} onSubmit={async event => { event.preventDefault(); if (ready) { const sent = shown; if (await onSave(long ? sent : sent.trim())) setDraft(now => now === sent ? undefined : now); back(); } }}>
      {long ? <textarea {...field} /> : <input class="field" autocomplete="off" {...field} />}
      {dirty && <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>Save</button><button type="button" class="btn" onClick={() => { setDraft(undefined); act.clear(); back(); }}>Cancel</button><span class="sub">{shown.length > max * 0.9 && long ? `${(max - shown.length).toLocaleString("en-US")} characters left` : "Not saved yet"}</span></div>}
      <Refusal act={act} name={name} />
    </form>
  );
}

/** Enregistré en quittant le champ : une heure se tape en deux fois. */
function TimeField({ label, value, onSave }: { label: string; value: string; onSave(value: string): void }) {
  const [draft, setDraft] = useState<string>();
  // Avant l'affichage : un effet tardif effacerait une heure déjà en train d'être tapée.
  useLayoutEffect(() => setDraft(undefined), [value]);
  return <input class="pick" type="time" aria-label={label} value={draft ?? value} onInput={event => setDraft(event.currentTarget.value)}
    onBlur={() => { if (draft && draft !== value) onSave(draft); else setDraft(undefined); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />;
}
function NumberField({ label, value, max, onSave }: { label: string; value: number; max: number; onSave(value: number): void }) {
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [value]);
  return <input class="pick short" type="number" min={0} max={max} step={1} aria-label={label} value={draft ?? String(value)} onInput={event => setDraft(event.currentTarget.value)}
    onBlur={() => { const next = draft === undefined || !draft.trim() ? value : Math.min(max, Math.max(0, Math.round(Number(draft)))); if (next !== value && Number.isFinite(next)) onSave(next); setDraft(undefined); }}
    onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />;
}

function FolderRow({ kept, folder, act, pick, onSave }: { kept: string; folder: string; act: BotAct; pick(signal: AbortSignal): Promise<string | undefined>; onSave(folder: string): Promise<unknown> }) {
  const [next, setNext] = useKept<string>(kept);
  const [typing, setTyping] = useKept(`${kept}/typing`, false);
  const [error, setError] = useState<string>();
  const picking = useRef<AbortController | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => () => picking.current?.abort(), []);
  const choose = async () => {
    const controller = picking.current = new AbortController();
    setError(undefined); setOpen(true);
    try { const chosen = await pick(controller.signal); if (chosen && chosen !== folder) setNext(chosen); }
    catch (cause) { if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : "Folder picker unavailable. Enter the path."); setTyping(true); setNext(folder); } }
    finally { if (picking.current === controller) { picking.current = undefined; setOpen(false); } }
  };
  const stop = () => { setNext(undefined); setTyping(undefined); act.clear(); };
  return <>
    <Row name="Folder" sub="Where it works. Changing it opens a new conversation; its memory stays.">
      {typing ? <input class="field" aria-label="Folder path" value={next ?? ""} spellcheck={false} placeholder="/path/to/project or ~/project" onInput={event => setNext(event.currentTarget.value)} />
        : <span class="folder-path" title={next ?? folder}>{next ?? (folder || "Its own folder")}</span>}
      {next === undefined && <>{open ? <button type="button" class="btn" onClick={() => picking.current?.abort()}>Cancel</button> : <button type="button" class="btn" onClick={() => void choose()}>Choose</button>}
        {folder && !open && <button type="button" class="link" onClick={() => setNext("")}>Use its own folder</button>}</>}
    </Row>
    {error && <p class="bot-refusal bad-text" role="alert">{error}</p>}
    {next !== undefined && next !== folder && <Confirm text={`Move it to ${next || "its own folder"}? It starts a new conversation there.`} yes="Change the folder" no="Cancel" busy={act.busy !== undefined} onNo={stop} onYes={async () => { if (await onSave(next.trim())) stop(); }} />}
    <Refusal act={act} name="folder" />
  </>;
}

function Channels({ desk, act }: { desk: Desk; act: BotAct }) {
  const { bot } = desk;
  const [form, setForm] = useKept<Address>(`${bot.id}/channel`);
  const [removing, setRemoving] = useState<string>(), root = useRef<HTMLDivElement>(null);
  useRegain(form ? 1 : 0, () => root.current?.querySelector<HTMLElement>(".btn"));
  const save = async (channel: { id?: string; name: string; url: string; enabled: boolean }) => !!await act.run("channel", { action: "channel", bot: bot.id, ...channel });
  const sheet = (initial?: BotChannel) => form && <ChannelForm initial={initial} typed={form} onTyped={setForm} act={act} onCancel={() => setForm(undefined)} onSave={async channel => { if (await save(channel)) setForm(undefined); }} />;
  return (
    <div class="channels" ref={root}>
      <Row name="Destinations" sub="Where its messages can go. A webhook receives a JSON POST.">{(!form || form.id) && <button type="button" class="btn" onClick={() => { act.clear(); setForm({ name: "", url: "" }); }}>Add a webhook</button>}</Row>
      {!form?.id && sheet()}
      <ul aria-label="Destinations">{bot.channels.map(channel => form?.id === channel.id ? <li key={channel.id}>{sheet(channel)}</li> : (
        <li key={channel.id} class="channel">
          <div><span>{channel.type === "gui" ? "This app" : channel.name}</span><span class="sub">{channel.type === "gui" ? "Arrives in Activity, without approval." : channel.type === "link" ? "Your own conversation with it, without approval." : channel.url}</span></div>
          {channel.type === "webhook" && <div><button type="button" class="link" onClick={() => { act.clear(); setForm({ id: channel.id, name: channel.name, url: channel.url ?? "" }); }}>Edit</button><button type="button" class="link" onClick={() => setRemoving(channel.id)}>Remove</button>
            <Switch on={channel.enabled} label={`${channel.name} is on`} disabled={act.busy !== undefined} onChange={enabled => void save({ id: channel.id, name: channel.name, url: channel.url ?? "", enabled })} /></div>}
          {removing === channel.id && <Confirm text="Remove this destination? Messages waiting for it will not leave." yes="Remove it" busy={act.busy !== undefined} onNo={() => setRemoving(undefined)} onYes={async () => { if (await act.run("channel", { action: "channel-remove", bot: bot.id, id: channel.id })) setRemoving(undefined); }} />}
        </li>
      ))}</ul>
      {!form && <Refusal act={act} name="channel" />}
    </div>
  );
}

/** Destination en cours de saisie. Sans `id`, une nouvelle. */
interface Address { id?: string; name: string; url: string }
function ChannelForm({ initial, typed, act, onTyped, onSave, onCancel }: { initial?: BotChannel; typed: Address; act: BotAct; onTyped(change: (now: Address) => Address): void; onSave(channel: { id?: string; name: string; url: string; enabled: boolean }): Promise<void>; onCancel(): void }) {
  const { name, url } = typed, first = useRef<HTMLInputElement>(null);
  useEffect(() => arrive(first.current), []);
  const ready = !!name.trim() && !!url.trim() && act.busy === undefined;
  return (
    <form class="sheet" aria-label={initial ? `Edit ${initial.name}` : "New destination"} onSubmit={event => { event.preventDefault(); if (ready) void onSave({ ...(initial ? { id: initial.id } : {}), name: name.trim(), url: url.trim(), enabled: initial?.enabled ?? true }); }}>
      <Fields busy={act.busy === "channel"}>
      <label class="name">Name<input class="field" ref={first} value={name} placeholder="Support desk" onInput={event => { const { value } = event.currentTarget; onTyped(now => ({ ...now, name: value })); }} /></label>
      <label class="name">Address<input class="field" type="url" value={url} placeholder="https://" spellcheck={false} autocomplete="off" onInput={event => { const { value } = event.currentTarget; onTyped(now => ({ ...now, url: value })); }} /></label>
      <Refusal act={act} name="channel" />
      <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{initial ? "Save" : "Add"}</button><button type="button" class="btn" onClick={() => { act.clear(); onCancel(); }}>Cancel</button></div>
      </Fields>
    </form>
  );
}
