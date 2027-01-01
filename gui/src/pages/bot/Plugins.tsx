import { useEffect, useRef, useState } from "preact/hooks";
import { Confirm, Fields, Refusal, Switch } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import type { Plugin, PluginResult, PluginTool } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";
import { PluginJira } from "./PluginJira.tsx";
import { PluginMail } from "./PluginMail.tsx";
import type { Wanted } from "./PluginConnect.tsx";
import { ServerReview } from "./PluginReview.tsx";
import { PluginServer, returning, serverSays } from "./PluginServer.tsx";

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
type Connect = (wanted: Wanted) => void;

export function PluginCard({ desk, plugin, refresh, focus, connect }: Card & { focus?: boolean; connect: Connect }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus) heading.current?.focus(); }, [focus]);
  const { id, label, enabled, blocked, mcp } = plugin;
  const profile = desk.target.id === "profile", jira = id === "jira" && !mcp && profile;
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/${id}/access`);
  const toggle = async (on: boolean) => {
    if (!await act.run("toggle", { action: "plugin-toggle", bot: desk.target.id, plugin: id, enabled: on, revision: plugin.revision })) refresh();
  };
  // A new revision must not inherit consent, passwords, tool selections or test output.
  const version = JSON.stringify([plugin.revision, mcp?.revision, enabled, blocked, !!mcp?.tools]);
  // Le même serveur, qu'il soit joint ou non : la configuration que la personne est en train d'écrire reste quand il revient.
  const server = mcp && JSON.stringify([mcp.name, mcp.transport, mcp.command, mcp.args, mcp.cwd, mcp.url, mcp.keys, mcp.inputs, mcp.timeoutMs, mcp.allowedTools]);
  return (
    <section class="sheet plugin" aria-label={label}>
      <div class="plugin-head">
        <h3 ref={heading} tabIndex={-1}>{label}</h3>
        <span class="sub">{act.busy ? "Working…" : mcp && profile ? serverSays(plugin) : enabled ? "On" : mcp?.tools ? "Inspected · Off" : returning(plugin) ? "Not connected" : "Off"}</span>
        {!mcp && <Switch label={label} on={enabled} disabled={!!act.busy || (!enabled && blocked !== undefined)} onChange={toggle} />}
      </div>
      {!(mcp && profile) && <><p class="sub">Source: {plugin.source}</p><p>{plugin.access}</p></>}
      {jira && <PluginJira desk={desk} plugin={plugin} refresh={refresh} />}
      {!jira && !(mcp && profile) && id !== "gmail" && blocked !== undefined && <p class="bad-text" role="alert">Blocked: {blocked || "Access denied."}</p>}
      {id === "gmail" && !blocked && <p class="sub">Search with <bdi>{plugin.account}</bdi>. Turning search off keeps the connection.</p>}
      {id === "gmail" && <PluginMail key={version} account={plugin.account} bots={desk.bots} bot={desk.target.id} refresh={refresh} />}
      {mcp && profile && <PluginServer key={`server:${server}`} version={version} desk={desk} plugin={plugin} mcp={mcp} act={act} refresh={refresh} connect={connect} />}
      {mcp && !profile && <ServerReview key={server} version={version} desk={desk} plugin={plugin} mcp={mcp} act={act} refresh={refresh} />}
      {enabled && profile && <Access desk={desk} plugin={plugin} refresh={refresh} />}
      <Refusal act={act} />
      {enabled && blocked === undefined && !act.busy && <Tools key={`tools:${version}`} desk={desk} plugin={plugin} refresh={refresh} />}
    </section>
  );
}

/** Seul le bouton demande les outils. Fermer la fiche ou couper le plugin oublie la recherche et ses résultats. */
function Tools({ desk, plugin, refresh }: Card) {
  const [tools, setTools] = useState<PluginTool[]>();
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/${plugin.id}`);
  const explore = async () => {
    if (tools) { setTools(undefined); return; }
    const reply = await act.run("tools", { action: "plugin-tools", bot: desk.target.id, plugin: plugin.id, revision: plugin.revision });
    if (!act.here()) return;
    if (reply) setTools(reply.tools); else refresh();
  };
  return (
    <div>
      <button type="button" class="btn" aria-expanded={!!tools} disabled={!!act.busy} onClick={explore}>
        {act.busy ? "Loading tools…" : tools ? "Hide tools" : "Explore tools"}
      </button>
      <Refusal act={act} />
      {tools?.length === 0 && <p class="sub">No tools available.</p>}
      {tools?.map(tool => <TryTool key={tool.name} desk={desk} plugin={plugin} tool={tool} refresh={refresh} />)}
    </div>
  );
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

function TryTool({ desk, plugin, tool, refresh }: Card & { tool: PluginTool }) {
  const friendly = plugin.publicPreset && plugin.mcp?.allowedTools !== undefined;
  const [values, setValues] = useState(() => tool.fields.map(field => {
    if (!plugin.mcp && plugin.id === "jira") return tool.example;
    if (friendly && field.name === "libraryName") return "Preact";
    if (friendly && field.name === "libraryId") return "/preactjs/preact";
    return initialValue(field, tool.example);
  }));
  const [result, setResult] = useState<PluginResult>();
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/${plugin.id}/${tool.name}`);
  const search = (friendly || !plugin.mcp) && tool.fields[0]?.name === "query";
  const supported = tool.fields.every(field => json(field) || ["boolean", "string", "integer", "number"].includes(field.type));
  const entries = tool.fields.map((field, index) => [field.name, argument(field, values[index]!)] as const);
  const ready = !act.busy && supported && (!search || !!values[0]?.trim())
    && entries.every(([, value], index) => value !== undefined || (!tool.fields[index]!.required && values[index] === ""));
  const run = async () => {
    if (!ready || !tool.revision) return;
    setResult(undefined);
    const args = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
    const reply = await act.run("test", { action: "plugin-call", bot: desk.target.id, plugin: plugin.id, tool: tool.name, revision: tool.revision, args });
    if (!act.here()) return;
    if (reply) setResult(reply.result); else refresh();
  };
  return (
    <form aria-label={`Try ${plugin.label} ${tool.name}`} autoComplete="off" onSubmit={event => { event.preventDefault(); void run(); }}>
      {plugin.mcp && !friendly && <p><strong>{tool.name}</strong> · Original: <code>{tool.original}</code><br /><code>{tool.signature}</code></p>}
      <p>{tool.description}</p>
      {plugin.mcp && <p class="sub">{friendly ? "Your search goes to the publisher. Use public information only. Results are excerpts." : tool.writes ? "This calls the server and can change something there." : "This calls the server now. Do not enter secrets."}</p>}
      {!supported && <p class="bad-text">This tool uses an unsupported field type.</p>}
      <Fields busy={!!act.busy}>
        {tool.fields.map((field, index) => <Parameter friendly={!!friendly} key={field.name} field={field} value={values[index]!} search={search && index === 0} change={value => {
          setValues(values.map((before, i) => i === index ? value : before)); setResult(undefined); if (act.error) act.clear();
        }} />)}
        {tool.fields.some((field, index) => json(field) && values[index] && entries[index]![1] === undefined) && <p class="bad-text">Write lists and objects as JSON, for example ["one", "two"].</p>}
        <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{act.busy ? "Running…" : friendly ? "Search" : search ? "Test search" : "Test tool"}</button></div>
      </Fields>
      <Refusal act={act} />
      {result && <Results result={result} />}
      {!plugin.mcp && <details class="more"><summary>Tool details</summary>
        <p>Original name: <code>{tool.original}</code></p>
        <code>plugins.{plugin.id}.{tool.name}{tool.signature}</code>
      </details>}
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
  const granted = plugin.granted ?? [];
  const toggle = async (session: string, enabled: boolean) => {
    if (!plugin.revision) return;
    if (!await act.run("grant", { action: "plugin-grant", bot: "profile", plugin: plugin.id, session, enabled, revision: plugin.revision })) refresh();
  };
  const everywhere = granted.includes("all");
  const people = [...(everywhere ? [] : sessions), ...(!plugin.mcp ? [] : bots.state.bots.filter(bot => !bot.unreadable).map(bot => ({ id: bot.id, name: `Bot · ${bot.name}` })))];
  return <div class="plugin-access">
    <strong>Who can use this?</strong>
    <div class="plugin-head"><span>Every session on this computer</span>
      <Switch label={`Allow ${plugin.label} for every session`} on={everywhere} disabled={!!act.busy} onChange={enabled => void toggle("all", enabled)} /></div>
    {!everywhere && !sessions.some(s => granted.includes(s.id)) && <p>No sessions have access.</p>}
    {!everywhere && !sessions.length && <p class="sub">Open a local session, then return here to allow it.</p>}
    {people.map(({ id, name }) => {
      const title = id === current ? `This session · ${name}` : name;
      return <div class="plugin-head" key={id}>
        <span>{title} <small class="sub">{id.slice(0, 8)}</small></span>
        <Switch label={`Allow ${plugin.label} for ${title} (${id})`} on={granted.includes(id)} disabled={!!act.busy} onChange={enabled => void toggle(id, enabled)} />
      </div>;
    })}
    {!!people.length && <p class="sub">Access given to one session or bot ends when it closes or Octave restarts.</p>}
    <Refusal act={act} />
  </div>;
}
