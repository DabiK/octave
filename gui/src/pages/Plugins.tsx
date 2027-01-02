import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { knownItem, shelves, type Offer, type Popular } from "../../../src/plugins/catalog.ts";
import { distinct, readPaste, type Pasted } from "../../../src/plugins/paste.ts";
import { previousSetup } from "../../../src/plugins/previous.ts";
import { Pending, Refusal } from "../components/bots/parts.tsx";
import { Close, Cloud, Laptop, Search } from "../components/content/icons.tsx";
import { useBotAct, useBotData } from "../hooks/use-bots.ts";
import type { BotAnswer } from "../protocol/bots.ts";
import type { BotsStore } from "../store/bots.ts";
import { PluginConnect, type Wanted } from "./bot/PluginConnect.tsx";
import { PluginEditor } from "./bot/PluginEditor.tsx";
import { PluginMark } from "./bot/PluginMark.tsx";
import { PluginCard, Unlock } from "./bot/Plugins.tsx";
import { returning } from "./bot/PluginServer.tsx";
import "./plugins.css";

type Library = BotAnswer<"plugins">;
type Recipient = { id: string; name: string };
export type PluginDesk = { bots: BotsStore; current?: string; sessions: Recipient[]; target: Recipient };
const local = { id: "profile", name: "your sessions" };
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
  const held = data && !stale ? shown(data, target === local.id).length : 0;
  return <div class="bot-body plugin-space"><div class="bot-page">
    <div class="plugin-head"><h1>Plugins</h1><button class="icon-btn" aria-label="Close plugins" onClick={close}><Close /></button></div>
    <p class="plugin-intro">Connect an app once. Octave can use it in your sessions.</p>
    <div class="plugin-tabs">
      <button aria-pressed={!mine} onClick={() => { choose(local.id); setMine(false); select(undefined); }}>Discover</button>
      <button aria-pressed={mine} onClick={() => setMine(true)}>Installed{!!held && <span class="sub" aria-hidden="true">{held}</span>}</button>
    </div>
    {mine && !!bots.state.bots.length && <label class="plugin-scope">Manage plugins for
      <select aria-label="Manage plugins for" class="field" value={target} onChange={event => { choose(event.currentTarget.value); select(undefined); }}>
        <option value={local.id}>Your sessions</option>
        {bots.state.bots.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    {/* Un service qui ne répond plus se dit au-dessus : ce qui est ouvert ou en cours de saisie reste. */}
    {(error || !data || stale || !recipient) && <Pending error={error} onRetry={again} />}
    {data && !stale && recipient && (mine
      ? <Installed key={target} desk={{ bots, target: recipient, sessions: data.sessions ?? [], current: session }} data={data} refresh={again} focus={focus} connect={connect} browse={() => setMine(false)} />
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

const installed = (data: Library) => data.installed ?? [];
/** Les outils intégrés jamais demandés restent dans les options avancées. Ceux d'un bot sont tous montrés. */
const shown = (data: Library, profile: boolean) => data.plugins.filter(p => !profile || p.mcp || installed(data).includes(p.id) || p.enabled || p.account);
const needs: Record<Popular["needs"], string> = { account: "Your account", key: "Needs a token", computer: "Runs on this computer", nothing: "No account" };
/** Deux colonnes de même hauteur ; l'une sous l'autre sur un petit écran. */
const columns = (google?: boolean) => (google ? [["Google", "Code"], ["Projects", "Web", "Research"]] : [["Projects", "Web"], ["Code", "Research"]]).map(titles => titles.flatMap(title => shelves.filter(shelf => shelf.title === title)));
export const wantedFrom = (item: Pasted, name = item.name): Wanted => ({ name, kind: item.kind, detail: item.detail, also: item.also, from: { json: item.json } });
/** Ce que la fiche d'un service connu ajoute à la fenêtre. */
export const listed = (item: Popular) => ({ item, needs: item.needs, keyPage: item.keyPage, ask: item.ask, asks: item.asks });

function Discover({ bots, data, show, connect, pasted, paste }: { bots: BotsStore; data: Library; show(id: string): void; connect(wanted: Wanted): void; pasted?: Pasted[]; paste(servers?: Pasted[]): void }) {
  const act = useBotAct(bots, "profile/discover");
  const [query, search] = useState("");
  const [problem, say] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const locked = data.storage === "locked" || data.storage === "damaged";
  const taken = (id: string) => data.plugins.some(p => p.id === id);
  const fresh = (servers: Pasted[]) => distinct(servers, taken);
  const found = pasted ?? fresh(readPaste(query));
  const words = query.trim().toLowerCase(), match = (...texts: string[]) => texts.join(" ").toLowerCase().includes(words);
  const proposed = columns(data.google).map(column => column.map(({ title, items }) => ({ title, items: items.filter(item => match(item.name, item.description, item.publisher, title)) })).filter(({ items }) => items.length)).filter(column => column.length);
  /** Un collage reconnu quitte le champ : il peut contenir une clé. */
  const take = (text: string) => { const servers = fresh(readPaste(text)); if (servers.length) { paste(servers); search(""); say(undefined); } return servers.length > 0; };
  const open = async (chosen?: File) => {
    if (!chosen) return;
    if (chosen.size > 65536 || !take(await chosen.text().catch(() => ""))) say("Octave did not find a server in this file. Choose an mcp.json of up to 64 KB.");
  };
  const add = async (id: string) => { if (await act.run(id, { action: "plugin-install", bot: "profile", plugin: id }) && act.here()) show(id); };
  return <>
    <div class="plugin-entry">
      <label class="plugin-search"><Search /><input type="search" aria-label="Search or paste" placeholder="Search, or paste any MCP address or command" value={query} autoComplete="off" spellcheck={false}
        onPaste={event => { const text = event.clipboardData?.getData("text/plain") ?? ""; if (take(text)) event.preventDefault(); }}
        onInput={event => { paste(undefined); say(undefined); search(event.currentTarget.value); }} /></label>
      <button type="button" class="btn" onClick={() => file.current?.click()}>Open mcp.json</button>
      <input ref={file} type="file" hidden aria-label="mcp.json file" accept=".json,application/json" onChange={event => { const input = event.currentTarget; void open(input.files?.[0]).then(() => { input.value = ""; }); }} />
    </div>
    {problem && <p class="bad-text" role="alert">{problem}</p>}
    {locked && <p role="alert">Check your saved settings in Installed before adding plugins.</p>}
    <Refusal act={act} />
    {found.length ? <div class="plugin-found">{found.map(item => <section class="sheet" key={item.name} aria-label={item.name}>
      <PluginMark name={item.name} />
      <div><h3>{item.name}</h3><p class="sub">{item.kind === "url" ? <Cloud /> : <Laptop />}<code>{item.detail}</code></p></div>
      <button type="button" class="btn primary" disabled={locked} onClick={() => { paste(found); connect(wantedFrom(item)); }}>{item.kind === "url" ? "Connect" : "Add"}</button>
    </section>)}
      <button type="button" class="link" onClick={() => { paste(undefined); search(""); }}>Back to the list</button></div> : <>
      <div class="plugin-shelves">{proposed.map(column => <div key={column[0]!.title}>{column.map(({ title, items }) => <section key={title} aria-label={title}>
        <h2>{title}</h2>
        {items.map(item => <Proposed key={item.id} item={item} data={data} show={show} locked={locked} busy={!!act.busy} add={() => "paste" in item ? connect({ ...wantedFrom(readPaste(item.paste)[0]!, item.name), ...listed(item) })
          : "url" in item ? connect({ name: item.name, item, kind: "url", detail: item.url, from: { preset: item.id }, needs: "nothing" }) : void add(item.id)} />)}
      </section>)}</div>)}</div>
      {!proposed.length ? <div class="plugin-empty" role="status">
        <p>No matching plugins. Paste what the publisher gives you to add another one.</p>
        <button class="btn" onClick={() => search("")}>Show all plugins</button>
      </div> : <p class="plugin-info sub">Nothing is installed or contacted until you agree. Publishers may set limits or charge for use.</p>}
    </>}
  </>;
}

/** Une proposition : ce qu'elle fait, ce qu'il faut avoir, et un seul bouton. */
function Proposed({ item, data, show, add, busy, locked }: { item: Offer; data: Library; show(id: string): void; add(): void; busy: boolean; locked: boolean }) {
  const { id, name, description, publisher, source } = item, pasted = "paste" in item;
  // Le même serveur, même ajouté sous un autre nom.
  const same = data.plugins.find(p => pasted && p.mcp && knownItem(p.mcp) === item), existing = same ?? data.plugins.find(p => p.id === id);
  // Un serveur importé peut porter ce nom et mener ailleurs : ne jamais le présenter comme celui de l'éditeur.
  const conflict = !same && !!existing?.mcp && !existing.publicPreset;
  const account = pasted ? item.needs === "account" || item.needs === "key" : id === "jira";
  return <article class="plugin-offer" aria-label={name}>
    <PluginMark name={name} item={item} />
    <div><h3>{name}</h3><p>{description}</p>
      <p class="sub">{conflict ? "Name used by a custom plugin" : pasted ? needs[item.needs] : account ? needs.account : needs.nothing}
        {publisher !== name && <> · <a href={source} target="_blank" rel="noopener noreferrer">by {publisher} ↗</a></>}</p></div>
    {existing ? <button type="button" class="btn quiet" aria-label={conflict ? `Review custom plugin ${id}` : `Manage ${name}`} onClick={() => show(existing.id)}>{conflict ? "Review" : "Manage"}</button>
      : <button type="button" class="btn" aria-label={`${account ? "Connect" : "Add"} ${name}`} disabled={busy || locked} onClick={add}>{account ? "Connect" : "Add"}</button>}
  </article>;
}

function Installed({ desk, data, refresh, focus, connect, browse }: { browse(): void; desk: PluginDesk; data: Library; refresh(): void; focus?: string; connect(wanted: Wanted): void }) {
  const [add, setAdd] = useState<"form" | "json">();
  const profile = desk.target.id === local.id;
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/advanced`);
  const visible = shown(data, profile);
  // Une fiche ouverte à la fois. Celle qu'on vient d'ajouter s'ouvre d'elle-même.
  const [open, unfold] = useState(focus);
  // Avant l'affichage : plus tard, cela rouvrirait une fiche que la personne vient de refermer.
  useLayoutEffect(() => { if (focus) unfold(focus); }, [focus]);
  const install = async (plugin: "gmail" | "notes") => { if (await act.run(plugin, { action: "plugin-install", bot: "profile", plugin })) unfold(plugin); };
  const pending = previousSetup.filter(item => profile && installed(data).includes(item.id) && !visible.some(p => p.id === item.id));
  const locked = data.storage === "locked" || data.storage === "damaged";
  // Un serveur absent peut revenir pendant que la page est ouverte : la relire tant qu'on l'attend. Une saisie en cours reste.
  const away = data.plugins.some(returning);
  useEffect(() => {
    if (!away) return;
    const timer = setInterval(refresh, 2_000);
    return () => clearInterval(timer);
  }, [away]);
  return <div class="plugin-shelf">
    {!profile && <p class="plugin-intro">Only {desk.target.name} can use these tools. Existing connections, permissions and approvals stay with this bot.</p>}
    {data.cleanup && <p role="alert">Vault key cleanup pending. Check your system vault before restarting.</p>}
    {data.storage === "locked" ? <Unlock desk={desk} recoverable={data.recoverable !== false} /> : data.storage === "damaged" ?
      <p class="bad-text" role="alert">Imported settings are damaged or not private. No imported servers will run.</p>
      : null}
    {!visible.length && !pending.length && <div class="plugin-empty"><p>No plugins installed.</p>{profile && <button type="button" class="btn primary" onClick={browse}>Find one</button>}</div>}
    {!locked && pending.map(item => <Preset key={item.id} desk={desk} first={data.storage === "new"} item={item} />)}
    {visible.map(plugin => <PluginCard key={plugin.id} desk={desk} plugin={plugin} refresh={refresh} focus={plugin.id === focus} connect={connect}
      open={!profile || open === plugin.id} toggle={profile ? () => unfold(open === plugin.id ? undefined : plugin.id) : undefined} />)}
    {data.storage === "saved" && <p class="plugin-info sub">Keys and sign-ins are encrypted on this computer.</p>}
    <details class="plugin-advanced">
      <summary>Advanced</summary>
      {/* Avec l'app Google d'Octave, Gmail est dans Discover et sait lire : ne plus proposer la recherche seule. */}
      {profile && !data.google && !visible.some(p => p.id === "gmail") && <div class="plugin-actions">
        <span class="sub">Gmail search needs a Google desktop client JSON file or a connected bot.</span>
        <button class="btn" disabled={!!act.busy} onClick={() => void install("gmail")}>Set up Gmail</button>
      </div>}
      {profile && !visible.some(p => p.id === "notes") && <div class="plugin-actions">
        <span class="sub">Try a search with fictional notes on this device.</span>
        <button class="btn" disabled={!!act.busy} onClick={() => void install("notes")}>Add Notes demo</button>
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
    <div class="plugin-head"><PluginMark name={item.name} /><h3>{item.name}</h3></div>
    <p>Previously added · Requires an API key. Compatibility is not verified. Provider charges may apply.</p>
    <code>{item.url}</code>
    {open ? <PluginEditor desk={desk} first={first} preset={{ name: item.name, config: item.config }} raw={false} close={() => setOpen(false)} /> :
      <div class="plugin-actions"><button class="btn" onClick={() => setOpen(true)}>Set up {item.name}</button>
        <button class="link" onClick={() => void act.run("remove", { action: "plugin-install", bot: "profile", plugin: item.id, remove: true })}>Remove</button></div>}
    <Refusal act={act} />
  </section>;
}
