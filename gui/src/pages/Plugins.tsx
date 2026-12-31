import { useState } from "preact/hooks";
import { catalog, installable, type Listing } from "../../../src/plugins/catalog.ts";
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
    <p class="plugin-intro">Tools for your local sessions and bots. Incoming messages and events go to a bot’s Channels.</p>
    <div class="plugin-tabs">
      <button aria-pressed={!mine} onClick={() => { choose(local.id); setMine(false); }}>Catalog</button>
      <button aria-pressed={mine} onClick={() => setMine(true)}>My plugins</button>
      <span class="sub">Local profile · Experimental</span>
    </div>
    {mine && !!bots.state.bots.length && <label class="plugin-scope">Manage plugins for
      <select aria-label="Manage plugins for" class="field" value={target} onChange={event => { choose(event.currentTarget.value); select(undefined); }}>
        {[local, ...bots.state.bots].map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    {error || !data || stale || !recipient ? <Pending error={error} onRetry={again} /> : mine
      ? <Installed key={target} desk={{ bots, target: recipient, sessions: data.sessions ?? [], current: session }} data={data} refresh={again} focus={focus} />
      : <Catalog bots={bots} data={data} show={id => { select(id); setMine(true); }} />}
  </div></div>;
}

function method(item: Listing) {
  if (item.id === "notes" || item.auth === "none" && item.config) return "Direct add";
  if (item.id === "gmail" || item.config) return "Guided setup";
  return "Reference only";
}
const authNames: Record<string, string> = {
  "none": "Public access", "oauth": "OAuth required", "oauth-client": "Registered client required", "oauth-region": "Choose region before OAuth",
  "oauth-project": "Project and OAuth required", "google-cloud": "Google Cloud project required", "api-key": "API key required",
  "approved-client": "Approved clients only", "account-login": "Publisher sign-in", "keyless-ipv4": "Direct IPv4 only",
  "local": "Local installation", "local-reference": "Educational example", "local-api-key": "Local setup and API key",
};

function Catalog({ bots, data, show }: { bots: BotsStore; data: Library; show(id: string): void }) {
  const act = useBotAct(bots, "profile/catalog");
  const [query, search] = useState("");
  const [group, filter] = useState("");
  const [mode, select] = useState("");
  const items = catalog.filter(item => (!group || group === item.category) && (!mode || mode === method(item)) &&
    [item.name, item.description, item.publisher, item.category, item.official?.requirements].join(" ").toLowerCase().includes(query.toLowerCase().trim())).sort((a, b) => Number(installable.has(b.id)) - Number(installable.has(a.id)));
  const add = async (item: Listing) => {
    const result = await act.run(item.id, { action: "plugin-install", bot: "profile", plugin: item.id });
    if (result && act.here()) show(item.id);
  };
  return <>
    <div class="plugin-filters">
      <label><Search /><input type="search" aria-label="Search plugins" placeholder="Search by name, publisher or task" value={query} onInput={event => search(event.currentTarget.value)} /></label>
      <select class="field" aria-label="Category" value={group} onChange={event => filter(event.currentTarget.value)}>
        <option value="">All categories</option>
        {[...new Set(catalog.map(item => item.category))].sort().map(name => <option key={name}>{name}</option>)}
      </select>
      <select class="field" aria-label="Setup" value={mode} onChange={event => select(event.currentTarget.value)}>
        <option value="">All setup types</option><option>Direct add</option><option>Guided setup</option><option>Reference only</option>
      </select>
    </div>
    <p class="sub">Adding does not connect or grant access. Publisher details are based on documentation, not live compatibility tests.</p>
    <Refusal act={act} />
    <div class="plugin-grid">{items.map(item => {
      const { id, name, publisher, description, official } = item;
      const added = data.installed?.includes(id), conflict = !!official && data.plugins.some(p => p.id === id && !p.publicPreset);
      return <article class="sheet" key={id}>
        <div class="plugin-head"><span class="plugin-glyph" aria-hidden="true">{name.slice(0, 1)}</span>
          <div><h3>{name}{id === "google_gmail" && " MCP"}</h3><span class="sub">{publisher} · {item.category}</span></div>
        </div>
        <p>{description}</p>
        <div class="plugin-meta">
          <span class="sub">{official ? official.transport === "stdio" ? "Local MCP" : "MCP" : id === "gmail" ? "Native" : "Local MCP"} · {authNames[item.auth] ?? item.auth}</span>
          {official && <details><summary>Publisher details</summary>
            <p>{official.requirements}</p>{official.url && <code>{official.url}</code>}
            <p><a class="link" href={official.source} target="_blank" rel="noopener noreferrer">Official documentation ↗</a></p>
          </details>}
        </div>
        <span class={`plugin-method${installable.has(id) ? " supported" : ""}`}>{method(item)}</span>
        {conflict ? <button class="btn" onClick={() => show(id)}>Review existing server</button>
          : added ? <button class="btn" onClick={() => show(id)}>Manage {name}</button>
          : installable.has(id) ? <button class="btn" disabled={!!act.busy} onClick={() => void add(item)}>Add {name}</button>
          : <span class="plugin-later">No Octave connection yet</span>}
      </article>;
    })}</div>
    {!items.length && <p class="bot-none">No matches. Try another search or category.</p>}
  </>;
}

function Installed({ desk, data, refresh, focus }: { desk: PluginDesk; data: Library; refresh(): void; focus?: string }) {
  const [add, setAdd] = useState<"form" | "json">();
  const profile = desk.target.id === local.id;
  const installed = data.installed ?? [];
  const visible = data.plugins.filter(p => !profile || p.mcp || installed.includes(p.id) || p.enabled);
  const pending = catalog.filter(item => item.config && installed.includes(item.id) && !visible.some(p => p.id === item.id));
  const locked = data.storage === "locked" || data.storage === "damaged";
  return <div class="plugin-shelf">
    <p class="plugin-intro">{profile ? <>Turn on a tool to test it here. Allow each session separately.{!!desk.bots.state.bots.length && " To manage a bot’s own tools, select it above."}</>
      : `Only ${desk.target.name} can use these tools. Existing connections, permissions and approvals stay with this bot.`}</p>
    {data.cleanup && <p role="alert">Vault key cleanup pending. Check your system vault before restarting.</p>}
    {data.storage === "saved" && <p class="sub">Imported settings encrypted · Key saved in the system vault.</p>}
    {data.storage === "locked" ? <Unlock desk={desk} /> : data.storage === "damaged" ?
      <p class="bad-text" role="alert">Imported settings are damaged or not private. No imported servers will run.</p>
      : add ? <PluginEditor desk={desk} first={data.storage === "new"} raw={add === "json"} close={() => setAdd(undefined)} />
      : <div class="plugin-actions"><button class="btn" onClick={() => setAdd("form")}>Add server</button>
        <button class="btn" onClick={() => setAdd("json")}>Import mcp.json</button></div>}
    {!visible.length && !pending.length && <p class="bot-none">Add a plugin from the catalog or connect a server here.</p>}
    {!locked && pending.map(item => <Preset key={item.id} desk={desk} first={data.storage === "new"} item={item} />)}
    {visible.sort((a,b) => Number(b.id === focus) - Number(a.id === focus)).map(plugin => <PluginCard key={plugin.id} desk={desk} plugin={plugin} refresh={refresh} />)}
  </div>;
}

function Preset({ item, desk, first }: { item: Listing; desk: PluginDesk; first: boolean }) {
  const [open, setOpen] = useState(false);
  const act = useBotAct(desk.bots, `profile/preset/${item.id}`);
  return <section class="sheet plugin" aria-label={item.name}>
    <h3>{item.name}</h3>
    <p>{item.publisher} · {authNames[item.auth]}</p><p>{item.official!.requirements}</p>
    <code>{item.official!.url}</code>
    {open ? <PluginEditor desk={desk} first={first} preset={{ name: item.name, config: item.config! }} raw={false} close={() => setOpen(false)} /> :
      <div class="plugin-actions"><button class="btn" onClick={() => setOpen(true)}>Set up {item.name}</button>
        <button class="link" onClick={() => void act.run("remove", { action: "plugin-install", bot: "profile", plugin: item.id, remove: true })}>Remove</button></div>}
    <Refusal act={act} />
  </section>;
}
