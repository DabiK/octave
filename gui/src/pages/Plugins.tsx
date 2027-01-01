import { useEffect, useRef, useState } from "preact/hooks";
import { discover, categories, popular, type Popular } from "../../../src/plugins/catalog.ts";
import { distinct, readPaste, type Pasted } from "../../../src/plugins/paste.ts";
import { previousSetup } from "../../../src/plugins/previous.ts";
import contextIcon from "../assets/context7.svg";
import { Pending, Refusal } from "../components/bots/parts.tsx";
import { Close, Cloud, Laptop, Search } from "../components/content/icons.tsx";
import { useBotAct, useBotData } from "../hooks/use-bots.ts";
import type { BotAnswer } from "../protocol/bots.ts";
import type { BotsStore } from "../store/bots.ts";
import { PluginConnect, type Wanted } from "./bot/PluginConnect.tsx";
import { PluginEditor } from "./bot/PluginEditor.tsx";
import { PluginCard, Unlock } from "./bot/Plugins.tsx";
import { returning } from "./bot/PluginServer.tsx";
import "./plugins.css";

type Library = BotAnswer<"plugins">;
type Recipient = { id: string; name: string };
export type PluginDesk = { bots: BotsStore; current?: string; sessions: Recipient[]; target: Recipient };
const local = { id: "profile", name: "Local profile" };
type Props = { bots: BotsStore; session?: string; bot?: string; close(): void; /** Revient à la session avec ce message, sans l’envoyer. */ ask(text: string): void };

export function Plugins({ bots, session, bot, close, ask }: Props) {
  const [mine, setMine] = useState(!!bot);
  const [target, choose] = useState(bot ?? local.id);
  const [focus, select] = useState<string>();
  const [wanted, connect] = useState<Wanted>();
  // Gardés ici : ajouter le premier serveur d'un fichier ne fait pas perdre les suivants.
  const [pasted, paste] = useState<Pasted[]>();
  const recipient = target === local.id ? local : bots.state.bots.find(b => b.id === target);
  const { data, error, stale, again } = useBotData(bots, `plugins/${target}`, () => bots.call({ action: "plugins", bot: target }));
  return <div class="bot-body plugin-space"><div class="bot-page">
    <div class="plugin-head"><h1>Plugins</h1><button class="icon-btn" aria-label="Close plugins" onClick={close}><Close /></button></div>
    <p class="plugin-intro">Connect an app once. Octave can use it in your sessions.</p>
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
    {/* Un service qui ne répond plus se dit au-dessus : ce qui est ouvert ou en cours de saisie reste. */}
    {(error || !data || stale || !recipient) && <Pending error={error} onRetry={again} />}
    {data && !stale && recipient && (mine
      ? <Installed key={target} desk={{ bots, target: recipient, sessions: data.sessions ?? [], current: session }} data={data} refresh={again} focus={focus} connect={connect} />
      : <Discover bots={bots} data={data} show={id => { select(id); setMine(true); }} connect={connect} pasted={pasted} paste={paste} />)}
    {wanted && data && <PluginConnect key={wanted.name} bots={bots} wanted={wanted} session={data.sessions?.find(item => item.id === session)} ask={ask}
      close={added => {
        connect(undefined); again();
        if (!added) return;
        const left = "json" in wanted.from ? pasted?.filter(item => item.name !== wanted.name) : undefined;
        paste(left?.length ? left : undefined);
        if (!left?.length) { choose(local.id); select(added); setMine(true); }
      }} />}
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

const needs: Record<Popular["needs"], string> = { account: "Your account", key: "Needs an API key", computer: "Runs on this computer", nothing: "No account" };
const wantedFrom = (item: Pasted, name = item.name): Wanted => ({ name, kind: item.kind, detail: item.detail, also: item.also, from: { json: item.json } });

function Discover({ bots, data, show, connect, pasted, paste }: { bots: BotsStore; data: Library; show(id: string): void; connect(wanted: Wanted): void; pasted?: Pasted[]; paste(servers?: Pasted[]): void }) {
  const act = useBotAct(bots, "profile/discover");
  const [query, search] = useState("");
  const [group, filter] = useState<string>("All");
  const [problem, say] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const locked = data.storage === "locked" || data.storage === "damaged";
  const taken = (id: string) => data.plugins.some(p => p.id === id);
  const fresh = (servers: Pasted[]) => distinct(servers, taken);
  const found = pasted ?? fresh(readPaste(query));
  const match = (...texts: string[]) => texts.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const shown = (item: { category: string; name: string; description: string; publisher: string }) => (group === "All" || group === item.category) && match(item.name, item.description, item.publisher, item.category);
  const items = found.length ? [] : discover.filter(shown), others = found.length ? [] : popular.filter(shown);
  /** Un collage reconnu quitte le champ : il peut contenir une clé. */
  const take = (text: string) => { const servers = fresh(readPaste(text)); if (servers.length) { paste(servers); search(""); say(undefined); } return servers.length > 0; };
  const open = async (chosen?: File) => {
    if (!chosen) return;
    if (chosen.size > 65536 || !take(await chosen.text().catch(() => ""))) say("Octave did not find a server in this file. Choose an mcp.json of up to 64 KB.");
  };
  const add = async (id: string) => { if (await act.run(id, { action: "plugin-install", bot: "profile", plugin: id }) && act.here()) show(id); };
  return <>
    <label class="plugin-search"><Search /><input type="search" aria-label="Search or paste" placeholder="Search, or paste an address, a command or mcp.json" value={query} autoComplete="off" spellcheck={false}
      onPaste={event => { const text = event.clipboardData?.getData("text/plain") ?? ""; if (take(text)) event.preventDefault(); }}
      onInput={event => { paste(undefined); say(undefined); search(event.currentTarget.value); }} /></label>
    <p class="plugin-file sub">Or <button type="button" class="link" onClick={() => file.current?.click()}>choose an mcp.json file</button>
      <input ref={file} type="file" hidden aria-label="mcp.json file" accept=".json,application/json" onChange={event => { const input = event.currentTarget; void open(input.files?.[0]).then(() => { input.value = ""; }); }} /></p>
    {problem && <p class="bad-text" role="alert">{problem}</p>}
    {locked && <p role="alert">Check your saved settings in Installed before adding plugins.</p>}
    <Refusal act={act} />
    {found.length ? <div class="plugin-found">{found.map(item => <section class="sheet" key={item.name} aria-label={item.name}>
      <span class="plugin-mark letter" aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}</span>
      <div><h3>{item.name}</h3><p class="sub">{item.kind === "url" ? <Cloud /> : <Laptop />}<code>{item.detail}</code></p></div>
      <button type="button" class="btn primary" disabled={locked} onClick={() => { paste(found); connect(wantedFrom(item)); }}>{item.kind === "url" ? "Connect" : "Add"}</button>
    </section>)}
      <button type="button" class="link" onClick={() => { paste(undefined); search(""); }}>Back to the list</button></div> : <>
      <div class="plugin-filters" role="group" aria-label="Categories">
        {categories.map(name => <button key={name} aria-pressed={name === group} onClick={() => filter(name)}>{name}</button>)}
      </div>
      <div class="plugin-grid">{others.map(item => {
        const existing = taken(item.id);
        return <article class="sheet" key={item.id} aria-label={item.name}>
          <div class="plugin-head"><span class="plugin-mark letter" aria-hidden="true">{item.name.slice(0, 1)}</span><div><h3>{item.name}</h3>
            <a class="sub" href={item.source} target="_blank" rel="noopener noreferrer">{item.publisher} ↗</a></div></div>
          <p>{item.description}</p>
          <div class="plugin-actions"><span class="sub">{needs[item.needs]}</span>
            {existing ? <button class="btn" aria-label={`Manage ${item.name}`} onClick={() => show(item.id)}>Manage</button>
              : <button class="btn primary" aria-label={`Add ${item.name}`} disabled={locked} onClick={() => connect({ ...wantedFrom(readPaste(item.paste)[0]!, item.name), needs: item.needs, ask: item.ask, asks: item.asks })}>{item.needs === "account" ? "Connect" : "Add"}</button>}</div>
        </article>;
      })}
      {items.map(item => {
        const { id, name, description, publisher, source } = item, existing = data.plugins.find(p => p.id === id);
        const conflict = existing && !existing.publicPreset && !!existing.mcp;
        return <article class="sheet" key={id} aria-label={name}>
          <div class="plugin-head"><Mark id={id} /><div><h3>{name}</h3>
            <a class="sub" href={source} target="_blank" rel="noopener noreferrer">{publisher} ↗</a></div></div>
          <p>{description}</p>
          <div class="plugin-actions">
            <span class="sub">{conflict ? "Name used by a custom plugin" : id === "jira" ? "Atlassian account" : "No account"}</span>
            {existing ? <button class="btn" aria-label={conflict ? `Review custom plugin ${id}` : `Manage ${name}`} onClick={() => show(id)}>{conflict ? "Review" : "Manage"}</button>
              : <button class="btn primary" aria-label={`Add ${name}`} disabled={!!act.busy || locked} onClick={() => "url" in item ? connect({ name, kind: "url", detail: item.url, from: { preset: id }, needs: "nothing" }) : void add(id)}>Add</button>}
          </div>
        </article>;
      })}</div>
      {!items.length && !others.length ? <div class="plugin-empty" role="status">
        <p>{query.trim() ? "No matching plugins. Paste what the publisher gives you to add another one." : `No plugins in ${group} yet.`}</p>
        <button class="btn" onClick={() => { search(""); filter("All"); }}>Show all plugins</button>
      </div> : <p class="plugin-info sub">Nothing is installed or contacted until you agree. Publishers may set limits or charge for use.</p>}
    </>}
  </>;
}

/** Une saisie en cours : un champ actif, ou qui ne contient plus ce qu'il avait au départ. */
const typing = (shelf: HTMLElement) => [...shelf.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type=checkbox]), textarea")]
  .some(field => field === document.activeElement || field.value !== field.defaultValue);

function Installed({ desk, data, refresh, focus, connect }: { desk: PluginDesk; data: Library; refresh(): void; focus?: string; connect(wanted: Wanted): void }) {
  const [add, setAdd] = useState<"form" | "json">();
  const profile = desk.target.id === local.id;
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/advanced`);
  const installed = data.installed ?? [];
  const visible = data.plugins.filter(p => !profile || p.mcp || installed.includes(p.id) || p.enabled || p.account);
  const pending = previousSetup.filter(item => profile && installed.includes(item.id) && !visible.some(p => p.id === item.id));
  const locked = data.storage === "locked" || data.storage === "damaged";
  // Un serveur absent peut revenir pendant que la page est ouverte : la relire tant qu'on l'attend, jamais pendant une saisie.
  const shelf = useRef<HTMLDivElement>(null), away = data.plugins.some(returning);
  useEffect(() => {
    if (!away) return;
    const timer = setInterval(() => { if (shelf.current && !typing(shelf.current)) refresh(); }, 2_000);
    return () => clearInterval(timer);
  }, [away]);
  return <div class="plugin-shelf" ref={shelf}>
    <p class="plugin-intro">{profile ? <>Turn a plugin off, choose its functions and who can use it.{!!desk.bots.state.bots.length && " To manage a bot’s own plugins, select it above."}</>
      : `Only ${desk.target.name} can use these tools. Existing connections, permissions and approvals stay with this bot.`}</p>
    {data.cleanup && <p role="alert">Vault key cleanup pending. Check your system vault before restarting.</p>}
    {data.storage === "saved" && <p class="sub">Settings, keys and sign-ins are encrypted on this computer. Their key is in the system vault.</p>}
    {data.storage === "locked" ? <Unlock desk={desk} recoverable={data.recoverable !== false} /> : data.storage === "damaged" ?
      <p class="bad-text" role="alert">Imported settings are damaged or not private. No imported servers will run.</p>
      : null}
    {!visible.length && !pending.length && <p class="bot-none">No plugins installed. Add one from Discover.</p>}
    {!locked && pending.map(item => <Preset key={item.id} desk={desk} first={data.storage === "new"} item={item} />)}
    {visible.sort((a,b) => Number(b.id === focus) - Number(a.id === focus)).map(plugin => <PluginCard key={plugin.id} desk={desk} plugin={plugin} refresh={refresh} focus={plugin.id === focus} connect={connect} />)}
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
