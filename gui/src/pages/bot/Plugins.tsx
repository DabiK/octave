import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { Confirm, Fields, Refusal, Switch } from "../../components/bots/parts.tsx";
import { ChevronDown } from "../../components/content/icons.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import type { Plugin, PluginResult, PluginTool } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";
import { PluginJira } from "./PluginJira.tsx";
import { PluginMail } from "./PluginMail.tsx";
import type { Wanted } from "./PluginConnect.tsx";
import { markOf, PluginMark } from "./PluginMark.tsx";
import { Part } from "./PluginPart.tsx";
import { ServerReview } from "./PluginReview.tsx";
import { again, Functions, remedy, returning, ServerFoot, serverSays, wantedOn } from "./PluginServer.tsx";

export function Unlock({ desk, recoverable }: { desk: Desk; /** Une phrase a été choisie et peut rouvrir ces réglages. */ recoverable: boolean }) {
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/unlock`);
  const [reset, setReset] = useState(false);
  const bot = desk.target.id;
  return <section class="sheet plugin" aria-label="Saved plugins are locked">
    <h3>Saved plugins are locked</h3>
    <p>Octave keeps their key in your system vault (Keychain on macOS, Secret Service on Linux), which did not give it. Unlock the vault, then try again. Nothing is lost.</p>
    {reset ? <Confirm text={`Delete the saved plugins, keys and sign-ins of ${desk.target.name}? You will add them again. This cannot be undone.`} yes="Delete and start over" busy={!!act.busy}
      onYes={() => void act.run("reset", { action: "plugin-unlock", bot, reset: true })} onNo={() => setReset(false)} />
      : <div class="plugin-actions"><button type="button" class="btn primary" disabled={!!act.busy} onClick={() => void act.run("retry", { action: "plugin-unlock", bot })}>{act.busy === "retry" ? "Trying…" : "Try again"}</button>
        <button type="button" class="link" disabled={!!act.busy} onClick={() => setReset(true)}>The key is gone, start over</button></div>}
    {recoverable && <Phrase desk={desk} act={act} />}
    <Refusal act={act} />
  </section>;
}

function Phrase({ desk, act }: { desk: Desk; act: ReturnType<typeof useBotAct> }) {
  return <form method="post" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    const phrase = String(new FormData(e.currentTarget).get("phrase"));
    e.currentTarget.reset();
    void act.run("unlock", { action: "plugin-unlock", bot: desk.target.id, phrase });
  }}>
    <p>If the vault works but lost the key, your recovery phrase restores it.</p>
    <Fields busy={!!act.busy}>
      <label class="name">Recovery phrase<input class="field" type="password" name="phrase" required autoComplete="off" /></label>
      <div class="sheet-foot"><button class="btn" type="submit">Use the phrase</button></div>
    </Fields>
  </form>;
}

type Card = { desk: Desk; plugin: Plugin; refresh(): void };
type Row = Card & { /** Absent : la fiche reste ouverte, comme celles d'un bot. */ toggle?(): void; open: boolean; /** On vient de l'ajouter ou de la demander : le curseur y va. */ focus: boolean; connect(wanted: Wanted): void };

/** Une ligne par plugin : son état et son interrupteur se lisent sans l'ouvrir. */
export function PluginCard({ desk, plugin, refresh, open, toggle, focus, connect }: Row) {
  const name = useRef<HTMLButtonElement>(null), body = useId(), seen = useRef(open);
  // Une configuration en cours d'écriture reste quand on referme la fiche.
  if (open) seen.current = true;
  useEffect(() => { if (focus) { name.current?.focus({ preventScroll: true }); name.current?.closest("section")?.scrollIntoView({ block: "nearest" }); } }, [focus]);
  const { id, label, enabled, blocked, mcp } = plugin;
  const profile = desk.target.id === "profile", jira = id === "jira" && !mcp && profile;
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/${id}/access`);
  const turn = async (on: boolean) => {
    // Rallumer un serveur le relance ou le rejoint : la fenêtre redemande l'accord.
    if (on && mcp) { connect(again(plugin, desk)); return; }
    if (!await act.run("toggle", { action: "plugin-toggle", bot: desk.target.id, plugin: id, enabled: on, revision: plugin.revision })) refresh();
  };
  // A new revision must not inherit consent, passwords, tool selections or test output.
  const version = JSON.stringify([plugin.revision, mcp?.revision, enabled, blocked, !!mcp?.tools]);
  // Le même serveur, qu'il soit joint ou non : la configuration que la personne est en train d'écrire reste quand il revient.
  const server = mcp && JSON.stringify([mcp.name, mcp.transport, mcp.command, mcp.args, mcp.cwd, mcp.url, mcp.keys, mcp.inputs, mcp.timeoutMs, mcp.allowedTools]);
  const says = profile ? serverSays(desk, plugin) : { tone: enabled ? "on" : "off", text: enabled ? "On" : mcp?.tools ? "Inspected · Off" : returning(plugin) ? "Not connected" : "Off" } as const;
  const on = wantedOn(plugin), fix = profile ? remedy(plugin) : undefined, note = "note" in says && says.note;
  return (
    <section class={`sheet plugin plugin-item ${toggle ? "folds" : ""}`} aria-label={label}>
      <div class="plugin-top">
        <PluginMark name={label} item={markOf(plugin)} />
        <div class="plugin-who">
          <h3>{toggle ? <button type="button" ref={name} aria-expanded={open} aria-controls={body} onClick={toggle}>{label}</button> : label}</h3>
          <div aria-live="polite"><p class={`plugin-state ${says.tone}`}>{act.busy ? "Working…" : says.text}</p>
            {note && <p class="plugin-state bad">{note}</p>}</div>
        </div>
        {fix && <button type="button" class="btn plugin-fix" disabled={!!act.busy} onClick={() => connect(again(plugin, desk))}>{fix}</button>}
        {(!mcp || profile) && <Switch label={label} on={on} disabled={!!act.busy || (!on && blocked !== undefined)} onChange={turn} />}
        {toggle && <span class="plugin-fold" aria-hidden="true"><ChevronDown /></span>}
      </div>
      <Refusal act={act} />
      {seen.current && <div class="plugin-body" id={body} hidden={!open}>
        {!(mcp && profile) && <Part title="What it can do"><p>{plugin.access}</p><p class="sub">Source: {plugin.source}</p>
          {!profile && id !== "gmail" && blocked !== undefined && <p class="bad-text" role="alert">Blocked: {blocked || "Access denied."}</p>}</Part>}
        {jira && <Part title="Account"><PluginJira desk={desk} plugin={plugin} refresh={refresh} /></Part>}
        {id === "gmail" && <Part title="Account">{!blocked && <p class="sub">Search with <bdi>{plugin.account}</bdi>. Turning search off keeps the connection.</p>}
          <PluginMail key={version} account={plugin.account} bots={desk.bots} bot={desk.target.id} refresh={refresh} /></Part>}
        {enabled && profile && <Access desk={desk} plugin={plugin} refresh={refresh} />}
        {/* En attente d'un compte, choisir une fonction rejoindrait le serveur sans passer par la fenêtre d'accord. */}
        {enabled && profile && mcp?.tools && !mcp.signIn && <Functions desk={desk} plugin={plugin} mcp={mcp} refresh={refresh} />}
        {mcp && !profile && <div class="plugin-foot"><ServerReview key={server} version={version} desk={desk} plugin={plugin} mcp={mcp} act={act} refresh={refresh} /></div>}
        {open && enabled && blocked === undefined && !act.busy && <Try key={`tools:${version}`} desk={desk} plugin={plugin} refresh={refresh} />}
        {mcp && profile && <ServerFoot key={`server:${server}`} version={version} desk={desk} plugin={plugin} mcp={mcp} act={act} refresh={refresh} />}
      </div>}
    </section>
  );
}

/** Une fonction à la fois, lancée seulement par son bouton. Refermer la fiche ou couper le plugin oublie l'essai et son résultat. */
function Try({ desk, plugin, refresh }: Card) {
  const { mcp, revision } = plugin, act = useBotAct(desk.bots, `${desk.target.id}/plugins/${plugin.id}`);
  const [tools, setTools] = useState<PluginTool[] | undefined>(() => mcp?.tools?.filter(tool => mcp.selected?.includes(tool.name)).map(tool => ({ ...tool, revision })));
  const [chosen, choose] = useState<string>();
  // Une lecture locale : la liste acceptée, sans joindre le serveur.
  useEffect(() => { if (!tools) void act.run("tools", { action: "plugin-tools", bot: desk.target.id, plugin: plugin.id, revision }).then(reply => { if (!act.here()) return; if (reply) setTools(reply.tools); else refresh(); }); }, []);
  const tool = tools?.find(item => item.name === chosen) ?? tools?.[0];
  return <Part title="Try it">
    <Refusal act={act} />
    {tools && !tool && <p class="sub">No functions available.</p>}
    {tool && <TryTool desk={desk} plugin={plugin} tool={tool} refresh={refresh} pick={<label class="name">Function
      <select class="pick" value={tool.name} onChange={event => choose(event.currentTarget.value)}>{tools!.map(({ name }) => <option key={name} value={name}>{name.replaceAll("_", " ")}</option>)}</select></label>} />}
  </Part>;
}

type Field = PluginTool["fields"][number];

function initialValue(field: Field, example: string) {
  if (field.name !== "query" || field.type !== "string" || !example) return "";
  if (!field.choices) return example;
  const index = field.choices.indexOf(example);
  return index < 0 ? "" : String(index);
}

/** Listes et objets s’écrivent en JSON, comme ils partent. */
const json = (field: Field) => ["array", "object", "any"].includes(field.type);

function argument(field: Field, raw: string) {
  if (raw === "") return undefined;
  if (field.choices) return field.choices[Number(raw)];
  if (field.type === "boolean") return raw === "true";
  if (field.type === "string") return raw;
  if (json(field)) { try { const value: unknown = JSON.parse(raw); return field.type === "any" || (field.type === "array") === Array.isArray(value) ? value : undefined; } catch { return undefined; } }
  const value = Number(raw);
  if (field.type === "integer" && Number.isSafeInteger(value)) return value;
  if (field.type === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function Parameter({ field, value, search, change, friendly }: { friendly: boolean; field: Field; value: string; search: boolean; change(value: string): void }) {
  const { name, original, required, choices, type } = field;
  const label = friendly ? (name === "libraryName" ? "Library name" : name === "libraryId" ? "Library ID" : "Search for") : search ? "Search for" : `${name}${name === original ? "" : ` (${original})`} · ${type}${required ? "" : " · optional"}`;
  return <label class="name">{label}
    {choices || type === "boolean"
      ? <select class="field" value={value} required={required} onChange={event => change(event.currentTarget.value)}>
        <option value="">{required ? "Choose…" : "Omit"}</option>
        {choices ? choices.map((choice, index) => <option key={index} value={String(index)}>{choice || '""'}</option>)
          : <><option value="true">True</option><option value="false">False</option></>}
      </select>
      : json(field) ? <textarea class="field" required={required} spellcheck={false} placeholder={type === "array" ? "[]" : type === "object" ? "{}" : "JSON value"} value={value} onInput={event => change(event.currentTarget.value)} />
      : type === "string" ? <input class="field" type="text" maxLength={10000} required={required} autoComplete="off" spellcheck={false} value={value} onInput={event => change(event.currentTarget.value)} />
      : <input class="field" type="number" step={type === "integer" ? "1" : "any"} required={required} value={value} onInput={event => change(event.currentTarget.value)} />}
  </label>;
}

function TryTool({ desk, plugin, tool, refresh, pick }: Card & { tool: PluginTool; pick: ComponentChildren }) {
  const friendly = plugin.publicPreset && plugin.mcp?.allowedTools !== undefined;
  // Une saisie par fonction : en changer ne démonte rien, le curseur reste sur le choix.
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const values = drafts[tool.name] ?? tool.fields.map(field => {
    if (!plugin.mcp && plugin.id === "jira") return tool.example;
    if (friendly && field.name === "libraryName") return "Preact";
    if (friendly && field.name === "libraryId") return "/preactjs/preact";
    return initialValue(field, tool.example);
  });
  const [shown, setShown] = useState<{ tool: string; result: PluginResult }>(), result = shown?.tool === tool.name ? shown.result : undefined;
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/${plugin.id}/${tool.name}`, tool.name);
  const search = (friendly || !plugin.mcp) && tool.fields[0]?.name === "query";
  const supported = tool.fields.every(field => json(field) || ["boolean", "string", "integer", "number"].includes(field.type));
  const entries = tool.fields.map((field, index) => [field.name, argument(field, values[index]!)] as const);
  const ready = !act.busy && supported && (!search || !!values[0]?.trim())
    && entries.every(([, value], index) => value !== undefined || (!tool.fields[index]!.required && values[index] === ""));
  const run = async () => {
    if (!ready || !tool.revision) return;
    setShown(undefined);
    const args = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
    const reply = await act.run("test", { action: "plugin-call", bot: desk.target.id, plugin: plugin.id, tool: tool.name, revision: tool.revision, args });
    if (!act.here()) return;
    if (reply) setShown({ tool: tool.name, result: reply.result }); else refresh();
  };
  const parameter = (field: Field, index: number) => <Parameter friendly={!!friendly} key={field.name} field={field} value={values[index]!} search={search && index === 0} change={value => {
    setDrafts({ ...drafts, [tool.name]: values.map((before, i) => i === index ? value : before) }); setShown(undefined); if (act.error) act.clear();
  }} />;
  // Une fonction peut avoir des dizaines de réglages facultatifs : ils attendent qu'on les demande.
  const optional = tool.fields.filter(field => !field.required);
  return (
    <form class="plugin-try" aria-label={`Try ${plugin.label} ${tool.name}`} autoComplete="off" onSubmit={event => { event.preventDefault(); void run(); }}>
      <Fields busy={!!act.busy}>
        {pick}
        {tool.fields.map((field, index) => field.required && parameter(field, index))}
        <button type="submit" class="btn" disabled={!ready}>{act.busy ? "Running…" : "Run"}</button>
        {!!optional.length && <details class="more"><summary>Options · {optional.length}</summary><div>{tool.fields.map((field, index) => !field.required && parameter(field, index))}</div></details>}
      </Fields>
      {tool.fields.some((field, index) => json(field) && values[index] && entries[index]![1] === undefined) && <p class="bad-text">Write lists and objects as JSON, for example ["one", "two"].</p>}
      {!supported && <p class="bad-text">This function uses an unsupported field type.</p>}
      <p class="sub">{tool.description}</p>
      {plugin.mcp && <p class="sub">{friendly ? "Your search goes to the publisher. Use public information only. Results are excerpts." : tool.writes ? "This calls the server and can change something there." : "This calls the server now. Do not enter secrets."}</p>}
      <Refusal act={act} />
      {result && <Results result={result} />}
      <details class="more"><summary>Use it from Python</summary><code>await plugins.{plugin.id}.{tool.name}{tool.signature}</code></details>
    </form>
  );
}

/** Texte brut uniquement, même quand une note ressemble à une consigne, un lien ou du HTML. */
function Results({ result }: { result: PluginResult }) {
  const matches = result.notes ?? result.ids ?? result.text ?? [];
  return (
    <div class="plugin-results" role="status">
      <p>{result.ids ? "Message IDs" : "Results"} · {result.source}</p>
      <p class="sub">{result.warning}</p>
      {matches.length ? <ul>{matches.map((text, index) => <li key={index} dir="auto">{text}</li>)}</ul> : !result.images?.length && <p>No matches.</p>}
      {result.images?.map(({ type, data }, index) => <img key={index} alt={`Picture ${index + 1} from ${result.source}`} src={`data:${type};base64,${data}`} />)}
      {result.truncated && <p class="sub">This result was longer. Only its beginning is kept.</p>}
    </div>
  );
}

function Access({ desk, plugin, refresh }: Card) {
  const { bots, sessions, current } = desk;
  const act = useBotAct(bots, `profile/share/${plugin.id}`);
  const granted = plugin.granted ?? [], everywhere = granted.includes("all");
  const allow = async (session: string, enabled: boolean) => {
    if (!plugin.revision || act.busy) return;
    if (!await act.run("grant", { action: "plugin-grant", bot: "profile", plugin: plugin.id, session, enabled, revision: plugin.revision })) refresh();
  };
  const people = [...(everywhere ? [] : sessions), ...(plugin.mcp ? bots.state.bots.filter(bot => !bot.unreadable).map(bot => ({ id: bot.id, name: `Bot · ${bot.name}` })) : [])];
  const twins = (name: string) => people.filter(item => item.name === name).length > 1;
  return <Part title="Who can use it">
    <div class="seg" role="group" aria-label={`Who can use ${plugin.label}`}>
      <button type="button" class="nav-control" aria-pressed={everywhere} onClick={() => { if (!everywhere) void allow("all", true); }}>Every session</button>
      <button type="button" class="nav-control" aria-pressed={!everywhere} onClick={() => { if (everywhere) void allow("all", false); }}>Only some</button>
    </div>
    {!everywhere && !sessions.length && <p class="sub">Open a local session, then return here to allow it.</p>}
    {people.map(({ id, name }) => {
      // Deux sessions du même nom se distinguent par le début de leur identifiant.
      const title = `${id === current ? "This session · " : ""}${name}${twins(name) ? ` (${id.slice(0, 8)})` : ""}`;
      return <div class="plugin-person" key={id}><span>{title}</span>
        <Switch label={`Allow ${plugin.label} for ${title}`} on={granted.includes(id)} disabled={!!act.busy} onChange={enabled => void allow(id, enabled)} /></div>;
    })}
    {!!people.length && <p class="sub">Access given to one session or bot ends when it closes or Octave restarts.</p>}
    <Refusal act={act} />
  </Part>;
}
