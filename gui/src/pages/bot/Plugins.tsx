import { useState } from "preact/hooks";
import { Fields, Pending, Refusal, Switch } from "../../components/bots/parts.tsx";
import { useBotAct, useBotData } from "../../hooks/use-bots.ts";
import type { Plugin, PluginResult, PluginTool } from "../../protocol/bots.ts";
import type { Desk } from "./desk.ts";
import { PluginEditor } from "./PluginEditor.tsx";
import { ServerReview } from "./PluginReview.tsx";

function Unlock({ desk }: { desk: Desk }) {
  const act = useBotAct(desk.bots, `${desk.bot.id}/plugins/unlock`);
  return <form class="sheet" method="post" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    const phrase = String(new FormData(e.currentTarget).get("phrase"));
    e.currentTarget.reset();
    void act.run("unlock", { action: "plugin-unlock", bot: desk.bot.id, phrase });
  }}>
    <h3>Imported plugins are locked</h3>
    <p>The system vault is unavailable. Unlock to resume previously enabled servers for {desk.bot.name} only. No need to import again.</p>
    <Fields busy={!!act.busy}>
      <label class="name">Recovery phrase<input class="field" type="password" name="phrase" required autoComplete="off" /></label>
      <button class="btn primary" type="submit">Unlock and resume</button>
    </Fields>
    <Refusal act={act} />
  </form>;
}

export function Plugins({ desk }: { desk: Desk }) {
  const { bots, bot } = desk;
  const [add, setAdd] = useState<"form" | "json">();
  const { data, error, again, stale } = useBotData(bots, `${bot.id}/plugins`, () => bots.call({ action: "plugins", bot: bot.id }));
  if (error || !data || stale) return <Pending error={error} onRetry={again} />;
  return (
    <div class="bot-page single">
      <h2 class="settings-title">Plugins</h2>
      <p class="lead">Choose which tools {bot.name} can use. Access applies to this bot only.</p>
      <p class="sub plugin-notice">Enabled plugins resume after restart when their target can be verified. Turning off keeps your settings. Built-in plugins stay in the catalog.</p>
      {data.cleanup && <p role="alert">Encrypted settings deleted. Vault key cleanup pending. Check your system vault before the next restart.</p>}
      {data.storage === "manual" && <p role="status">System vault unavailable. Settings are encrypted. Keep your recovery phrase for the next restart.</p>}
      {data.storage === "saved" && <p class="sub">Imported settings encrypted · Key saved in the system vault.</p>}
      {data.storage === "locked" ? <Unlock desk={desk} /> : data.storage === "damaged" ?
        <p class="bad-text" role="alert">Imported settings are damaged or not private. No imported servers will run. Check the local profile.</p>
        : add ? <PluginEditor desk={desk} first={data.storage === "new"} raw={add === "json"} close={() => setAdd(undefined)} />
        : <div class="sheet-foot">
          <button class="btn" type="button" onClick={() => setAdd("form")}>Add server</button>
          <button class="btn" type="button" onClick={() => setAdd("json")}>Import mcp.json</button>
        </div>}
      {!data.plugins.length && <p class="bot-none">No plugins available.</p>}
      {data.plugins.map(plugin => <PluginCard key={plugin.id} desk={desk} plugin={plugin} refresh={again} />)}
    </div>
  );
}

type Card = { desk: Desk; plugin: Plugin; refresh(): void };

function PluginCard({ desk, plugin, refresh }: Card) {
  const { id, label, enabled, blocked, mcp } = plugin;
  const act = useBotAct(desk.bots, `${desk.bot.id}/plugins/${id}/access`);
  const toggle = async (on: boolean) => {
    if (!await act.run("toggle", { action: "plugin-toggle", bot: desk.bot.id, plugin: id, enabled: on })) refresh();
  };
  // A new revision must not inherit consent, passwords, tool selections or test output.
  const version = JSON.stringify([mcp?.revision, enabled, blocked, !!mcp?.tools]);
  return (
    <section class="sheet plugin" aria-label={label}>
      <div class="plugin-head">
        <h3>{label}</h3>
        <span class="sub">{act.busy ? "Working…" : enabled ? "On" : mcp?.tools ? "Inspected · Off" : "Off"}</span>
        {!mcp && <Switch label={label} on={enabled} disabled={!!act.busy || (!enabled && blocked !== undefined)} onChange={toggle} />}
      </div>
      <p class="sub">Source: {plugin.source}</p>
      <p>{plugin.access}</p>
      {blocked !== undefined && <p class="bad-text" role="alert">Blocked: {blocked || "Access denied."}</p>}
      {id === "gmail" && <p class="sub">Requires the “Search mail” permission in <button type="button" class="link" onClick={() => desk.go({ view: "connections" })}>Connections</button>. Turning off this plugin leaves your connection and permissions unchanged.</p>}
      {mcp && <ServerReview key={version} desk={desk} plugin={plugin} mcp={mcp} act={act} refresh={refresh} />}
      <Refusal act={act} />
      {enabled && blocked === undefined && !act.busy && <Tools key={`tools:${version}`} desk={desk} plugin={plugin} refresh={refresh} />}
    </section>
  );
}

/** Seul le bouton demande les outils. Fermer la fiche ou couper le plugin oublie la recherche et ses résultats. */
function Tools({ desk, plugin, refresh }: Card) {
  const [tools, setTools] = useState<PluginTool[]>();
  const act = useBotAct(desk.bots, `${desk.bot.id}/plugins/${plugin.id}`);
  const explore = async () => {
    if (tools) { setTools(undefined); return; }
    const reply = await act.run("tools", { action: "plugin-tools", bot: desk.bot.id, plugin: plugin.id, revision: plugin.mcp?.revision });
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

function Parameter({ field, value, search, change }: { field: Field; value: string; search: boolean; change(value: string): void }) {
  const { name, original, required, choices, type } = field;
  const label = search ? "Search for" : `${name}${name === original ? "" : ` (${original})`} · ${type}${required ? "" : " · optional"}`;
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
  const [values, setValues] = useState(() => tool.fields.map(field => initialValue(field, tool.example)));
  const [result, setResult] = useState<PluginResult>();
  const act = useBotAct(desk.bots, `${desk.bot.id}/plugins/${plugin.id}/${tool.name}`);
  const search = !plugin.mcp && tool.fields[0]?.name === "query";
  const supported = tool.fields.every(field => ["boolean", "string", "integer", "number"].includes(field.type));
  const entries = tool.fields.map((field, index) => [field.name, argument(field, values[index]!)] as const);
  const ready = !act.busy && supported && (!search || !!values[0]?.trim())
    && entries.every(([, value], index) => value !== undefined || (!tool.fields[index]!.required && values[index] === ""));
  const run = async () => {
    if (!ready || !tool.revision) return;
    setResult(undefined);
    const args = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
    const reply = await act.run("test", { action: "plugin-call", bot: desk.bot.id, plugin: plugin.id, tool: tool.name, revision: tool.revision, args });
    if (!act.here()) return;
    if (reply) setResult(reply.result); else refresh();
  };
  return (
    <form aria-label={`Try ${plugin.label} ${tool.name}`} autoComplete="off" onSubmit={event => { event.preventDefault(); void run(); }}>
      {plugin.mcp && <p><strong>{tool.name}</strong> · Original: <code>{tool.original}</code><br /><code>{tool.signature}</code></p>}
      <p>{tool.description}</p>
      {plugin.mcp && <p class="sub">Testing calls the server. Tools may change data. Do not enter secrets.</p>}
      {!supported && <p class="bad-text">This tool uses an unsupported field type.</p>}
      <Fields busy={!!act.busy}>
        {tool.fields.map((field, index) => <Parameter key={field.name} field={field} value={values[index]!} search={search && index === 0} change={value => {
          setValues(values.map((before, i) => i === index ? value : before)); setResult(undefined); if (act.error) act.clear();
        }} />)}
        <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{act.busy ? "Running…" : search ? "Test search" : "Test tool"}</button></div>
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
