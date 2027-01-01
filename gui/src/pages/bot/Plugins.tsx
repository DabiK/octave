import { useEffect, useRef, useState } from "preact/hooks";
import { Fields, Refusal, Switch } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import type { Plugin, PluginResult, PluginTool } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";
import { PluginJira } from "./PluginJira.tsx";
import { PluginMail } from "./PluginMail.tsx";
import { ServerReview } from "./PluginReview.tsx";

export function Unlock({ desk }: { desk: Desk }) {
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/unlock`);
  return <form class="sheet" method="post" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    const phrase = String(new FormData(e.currentTarget).get("phrase"));
    e.currentTarget.reset();
    void act.run("unlock", { action: "plugin-unlock", bot: desk.target.id, phrase });
  }}>
    <h3>Imported plugins are locked</h3>
    <p>Restore access to your system vault first. Your phrase can then recover the key and resume previously enabled servers for {desk.target.name} only.</p>
    <Fields busy={!!act.busy}>
      <label class="name">Recovery phrase<input class="field" type="password" name="phrase" required autoComplete="off" /></label>
      <button class="btn primary" type="submit">Unlock and resume</button>
    </Fields>
    <Refusal act={act} />
  </form>;
}

type Card = { desk: Desk; plugin: Plugin; refresh(): void };

export function PluginCard({ desk, plugin, refresh, focus }: Card & { focus?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus) heading.current?.focus(); }, [focus]);
  const { id, label, enabled, blocked, mcp } = plugin;
  const jira = id === "jira" && !mcp && desk.target.id === "profile";
  const act = useBotAct(desk.bots, `${desk.target.id}/plugins/${id}/access`);
  const toggle = async (on: boolean) => {
    if (!await act.run("toggle", { action: "plugin-toggle", bot: desk.target.id, plugin: id, enabled: on, revision: plugin.revision })) refresh();
  };
  // A new revision must not inherit consent, passwords, tool selections or test output.
  const version = JSON.stringify([plugin.revision, mcp?.revision, enabled, blocked, !!mcp?.tools]);
  return (
    <section class="sheet plugin" aria-label={label}>
      <div class="plugin-head">
        <h3 ref={heading} tabIndex={-1}>{label}</h3>
        <span class="sub">{act.busy ? "Working…" : enabled ? "On" : mcp?.tools ? "Inspected · Off" : "Off"}</span>
        {!mcp && <Switch label={label} on={enabled} disabled={!!act.busy || (!enabled && blocked !== undefined)} onChange={toggle} />}
      </div>
      <p class="sub">Source: {plugin.source}</p>
      <p>{plugin.access}</p>
      {jira && <PluginJira desk={desk} plugin={plugin} refresh={refresh} />}
      {!jira && id !== "gmail" && blocked !== undefined && <p class="bad-text" role="alert">Blocked: {blocked || "Access denied."}</p>}
      {id === "gmail" && !blocked && <p class="sub">Search with <bdi>{plugin.account}</bdi>. Turning search off keeps the connection.</p>}
      {id === "gmail" && <PluginMail key={version} account={plugin.account} bots={desk.bots} bot={desk.target.id} refresh={refresh} />}
      {mcp && <ServerReview key={version} desk={desk} plugin={plugin} mcp={mcp} act={act} refresh={refresh} />}
      {enabled && desk.target.id === "profile" && <Access desk={desk} plugin={plugin} refresh={refresh} />}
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

function argument(field: Field, raw: string) {
  if (raw === "") return undefined;
  if (field.choices) return field.choices[Number(raw)];
  if (field.type === "boolean") return raw === "true";
  if (field.type === "string") return raw;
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
      : type === "string" ? <input class="field" type="text" maxLength={500} required={required} autoComplete="off" spellcheck={false} value={value} onInput={event => change(event.currentTarget.value)} />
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
  const supported = tool.fields.every(field => ["boolean", "string", "integer", "number"].includes(field.type));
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
      {plugin.mcp && <p class="sub">{friendly ? "Your search goes to the publisher. Use public information only. Results are excerpts." : "Testing calls the server. Tools may change data. Do not enter secrets."}</p>}
      {!supported && <p class="bad-text">This tool uses an unsupported field type.</p>}
      <Fields busy={!!act.busy}>
        {tool.fields.map((field, index) => <Parameter friendly={!!friendly} key={field.name} field={field} value={values[index]!} search={search && index === 0} change={value => {
          setValues(values.map((before, i) => i === index ? value : before)); setResult(undefined); if (act.error) act.clear();
        }} />)}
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
      {matches.length ? <ul>{matches.map((text, index) => <li key={index} dir="auto">{text}</li>)}</ul> : <p>No matches.</p>}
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
  const people = [...sessions, ...(!plugin.mcp ? [] : bots.state.bots.filter(bot => !bot.unreadable).map(bot => ({ id: bot.id, name: `Bot · ${bot.name}` })))];
  return <div class="plugin-access">
    <strong>Who can use this?</strong>
    {!sessions.some(s => granted.includes(s.id)) && <p>No sessions have access.</p>}
    {!sessions.length && <p class="sub">Open a local session, then return here to allow it.</p>}
    {people.map(({ id, name }) => {
      const title = id === current ? `This session · ${name}` : name;
      return <div class="plugin-head" key={id}>
        <span>{title} <small class="sub">{id.slice(0, 8)}</small></span>
        <Switch label={`Allow ${plugin.label} for ${title} (${id})`} on={granted.includes(id)} disabled={!!act.busy} onChange={enabled => void toggle(id, enabled)} />
      </div>;
    })}
    {!!people.length && <p class="sub">Access ends when the session closes, the service restarts or the tools change. Tests below use your access, not a session’s.</p>}
    <Refusal act={act} />
  </div>;
}
