import { useState } from "preact/hooks";
import { discover, categories } from "../../../src/plugins/catalog.ts";
import { previousSetup } from "../../../src/plugins/previous.ts";
import contextIcon from "../assets/context7.svg";
import { Pending, Refusal } from "../components/bots/parts.tsx";
import { Close, Search } from "../components/content/icons.tsx";
import { useBotAct, useBotData } from "../hooks/use-bots.ts";
import type { BotAnswer } from "../protocol/bots.ts";
import type { BotsStore } from "../store/bots.ts";
import { PluginEditor } from "./bot/PluginEditor.tsx";
import { PluginCard, Unlock } from "./bot/Plugins.tsx";
import "./plugins.css";

type Library = BotAnswer<"plugins">;
type Recipient = { id: string; name: string };
export type PluginDesk = { bots: BotsStore; current?: string; sessions: Recipient[]; target: Recipient };
const local = { id: "profile", name: "Local profile" };
type Props = { bots: BotsStore; session?: string; bot?: string; close(): void };

export function Plugins({ bots, session, bot, close }: Props) {
  const [mine, setMine] = useState(!!bot);
  const [target, choose] = useState(bot ?? local.id);
  const [focus, select] = useState<string>();
  const recipient = target === local.id ? local : bots.state.bots.find(b => b.id === target);
  const { data, error, stale, again } = useBotData(bots, `plugins/${target}`, () => bots.call({ action: "plugins", bot: target }));
  return <div class="bot-body plugin-space"><div class="bot-page">
    <div class="plugin-head"><h1>Plugins</h1><button class="icon-btn" aria-label="Close plugins" onClick={close}><Close /></button></div>
    <p class="plugin-intro">Add tools to your local profile. You choose which sessions and bots can use them.</p>
    <div class="plugin-tabs">
      <button aria-pressed={!mine} onClick={() => { choose(local.id); setMine(false); select(undefined); }}>Discover</button>
      <button aria-pressed={mine} onClick={() => setMine(true)}>Installed</button>
      <span class="sub">Local profile</span>
    </div>
    {mine && !!bots.state.bots.length && <label class="plugin-scope">Manage plugins for
      <select aria-label="Manage plugins for" class="field" value={target} onChange={event => { choose(event.currentTarget.value); select(undefined); }}>
        {[local, ...bots.state.bots].map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    {error || !data || stale || !recipient ? <Pending error={error} onRetry={again} /> : mine
      ? <Installed key={target} desk={{ bots, target: recipient, sessions: data.sessions ?? [], current: session }} data={data} refresh={again} focus={focus} />
      : <Discover bots={bots} data={data} show={id => { select(id); setMine(true); }} />}
  </div></div>;
}

function Mark({ id }: { id: typeof discover[number]["id"] }) {
  if (id === "context7") return <img width="42" height="42" alt="" src={contextIcon} />;
  return <span class={`plugin-mark ${id}`} aria-hidden="true">
    <svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
      {id === "jira" ? <path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 7 2 2 4-5m-6 9h10m-2-6h2" />
        : id === "microsoft_learn" ? <path d="M2 5q5-2 10 1 5-3 10-1v14q-5-2-10 1-5-3-10-1zM12 6v14" />
        : <path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16" />}
    </svg>
  </span>;
}

function Discover({ bots, data, show }: { bots: BotsStore; data: Library; show(id: string): void }) {
  const act = useBotAct(bots, "profile/discover");
  const [query, search] = useState("");
  const [group, filter] = useState<string>("All");
  const items = discover.filter(item => (group === "All" || group === item.category) &&
    [item.name, item.description, item.publisher, item.category].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const locked = data.storage === "locked" || data.storage === "damaged";
  const add = async (id: string) => {
    if (await act.run(id, { action: "plugin-install", bot: "profile", plugin: id }) && act.here()) show(id);
  };
  return <>
    <label class="plugin-search"><Search /><input type="search" aria-label="Search plugins" placeholder="Search plugins" value={query} onInput={event => search(event.currentTarget.value)} /></label>
    <div class="plugin-filters" role="group" aria-label="Categories">
      {categories.map(name => <button key={name} aria-pressed={name === group} onClick={() => filter(name)}>{name}</button>)}
    </div>
    {locked && <p role="alert">Check your saved settings in Installed before adding plugins.</p>}
    <Refusal act={act} />
    <div class="plugin-grid">{items.map(({ id, name, description, publisher, source }) => {
      const existing = data.plugins.find(p => p.id === id);
      const conflict = existing && !existing.publicPreset && !!existing.mcp;
      return <article class="sheet" key={id} aria-label={name}>
        <div class="plugin-head"><Mark id={id} /><div><h3>{name}</h3>
          <a class="sub" href={source} target="_blank" rel="noopener noreferrer">{publisher} ↗</a></div></div>
        <p>{description}</p>
        <div class="plugin-actions">
          <span class="sub">{conflict ? "Name used by a custom plugin" : id === "jira" ? "Atlassian account" : "Free · No account"}</span>
          {existing ? <button class="btn" aria-label={conflict ? `Review custom plugin ${id}` : `Manage ${name}`} onClick={() => show(id)}>{conflict ? "Review" : "Manage"}</button>
            : <button class="btn primary" aria-label={`Add ${name}`} disabled={!!act.busy || locked} onClick={() => void add(id)}>Add</button>}
        </div>
      </article>;
    })}</div>
    {!items.length ? <div class="plugin-empty" role="status">
      <p>{query.trim() ? "No matching plugins." : `No plugins in ${group} yet.`}</p>
      <button class="btn" onClick={() => { search(""); filter("All"); }}>Show all plugins</button>
    </div> : <p class="plugin-info sub">Adding opens setup. Nothing is sent until you approve the connection. Provider limits apply.</p>}
  </>;
}

function Installed({ desk, data, refresh, focus }: { desk: PluginDesk; data: Library; refresh(): void; focus?: string }) {
  const [add, setAdd] = useState<"form" | "json">();
  const profile = desk.target.id === local.id;
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/advanced`);
  const installed = data.installed ?? [];
  const visible = data.plugins.filter(p => !profile || p.mcp || installed.includes(p.id) || p.enabled || p.account);
  const pending = previousSetup.filter(item => profile && installed.includes(item.id) && !visible.some(p => p.id === item.id));
  const locked = data.storage === "locked" || data.storage === "damaged";
  return <div class="plugin-shelf">
    <p class="plugin-intro">{profile ? <>Enable tools to test them here. Sharing is always separate.{!!desk.bots.state.bots.length && " To manage a bot’s own tools, select it above."}</>
      : `Only ${desk.target.name} can use these tools. Existing connections, permissions and approvals stay with this bot.`}</p>
    {data.cleanup && <p role="alert">Vault key cleanup pending. Check your system vault before restarting.</p>}
    {data.storage === "saved" && <p class="sub">Imported settings encrypted · Key saved in the system vault.</p>}
    {data.storage === "locked" ? <Unlock desk={desk} /> : data.storage === "damaged" ?
      <p class="bad-text" role="alert">Imported settings are damaged or not private. No imported servers will run.</p>
      : null}
    {!visible.length && !pending.length && <p class="bot-none">No plugins installed. Add one from Discover or open Advanced.</p>}
    {!locked && pending.map(item => <Preset key={item.id} desk={desk} first={data.storage === "new"} item={item} />)}
    {visible.sort((a,b) => Number(b.id === focus) - Number(a.id === focus)).map(plugin => <PluginCard key={plugin.id} desk={desk} plugin={plugin} refresh={refresh} focus={plugin.id === focus} />)}
    <details class="plugin-advanced">
      <summary>Advanced</summary>
      {profile && !visible.some(p => p.id === "gmail") && <div class="plugin-actions">
        <span class="sub">Gmail search needs a Google desktop client JSON file or a connected bot.</span>
        <button class="btn" disabled={!!act.busy} onClick={() => void act.run("gmail", { action: "plugin-install", bot: "profile", plugin: "gmail" })}>Set up Gmail</button>
      </div>}
      {profile && !visible.some(p => p.id === "notes") && <div class="plugin-actions">
        <span class="sub">Try a search with fictional notes on this device.</span>
        <button class="btn" disabled={!!act.busy} onClick={() => void act.run("notes", { action: "plugin-install", bot: "profile", plugin: "notes" })}>Add Notes demo</button>
      </div>}
      <Refusal act={act} />
      {!locked && (add ? <PluginEditor desk={desk} first={data.storage === "new"} raw={add === "json"} close={() => setAdd(undefined)} />
        : <div class="plugin-actions"><span class="sub">Connect a custom server you trust.</span>
          <button class="btn" onClick={() => setAdd("form")}>Add server</button>
          <button class="btn" onClick={() => setAdd("json")}>Import mcp.json</button></div>)}
    </details>
  </div>;
}

function Preset({ item, desk, first }: { item: typeof previousSetup[number]; desk: PluginDesk; first: boolean }) {
  const [open, setOpen] = useState(false);
  const act = useBotAct(desk.bots, `profile/preset/${item.id}`);
  return <section class="sheet plugin" aria-label={item.name}>
    <h3>{item.name}</h3>
    <p>Previously added · Requires an API key. Compatibility is not verified. Provider charges may apply.</p>
    <code>{item.url}</code>
    {open ? <PluginEditor desk={desk} first={first} preset={{ name: item.name, config: item.config }} raw={false} close={() => setOpen(false)} /> :
      <div class="plugin-actions"><button class="btn" onClick={() => setOpen(true)}>Set up {item.name}</button>
        <button class="link" onClick={() => void act.run("remove", { action: "plugin-install", bot: "profile", plugin: item.id, remove: true })}>Remove</button></div>}
    <Refusal act={act} />
  </section>;
}
