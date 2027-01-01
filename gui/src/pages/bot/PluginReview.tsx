import { useState } from "preact/hooks";
import { Confirm, Fields } from "../../components/bots/parts.tsx";
import type { BotAct } from "../../hooks/use-bots.ts";
import type { Plugin, PluginReview, PluginTool } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";
import { PluginEditor } from "./PluginEditor.tsx";

// Quotes make empty args and whitespace visible. Do not let formatting characters reorder the review.
const quoted = (value: string) => JSON.stringify(value).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
const names = (items: string[]) => items.map(quoted).join(", ") || "None";

export function Target({ mcp }: { mcp: PluginReview }) {
  return <dl class="plugin-target">
    <dt>Transport</dt><dd>{mcp.transport}</dd>
    {mcp.command !== undefined && <><dt>Program</dt><dd>{quoted(mcp.command)}</dd></>}
    {(mcp.transport === "stdio" || mcp.args.length > 0) && <><dt>Arguments</dt><dd>{mcp.args.length
      ? mcp.args.map((arg, i) => <div key={i}>{i + 1}. {quoted(arg)}</div>) : "None"}</dd></>}
    {mcp.cwd !== undefined && <><dt>Directory</dt><dd>{quoted(mcp.cwd)}</dd></>}
    {mcp.url !== undefined && <><dt>URL</dt><dd>{quoted(mcp.url)}</dd></>}
    <dt>{mcp.transport === "stdio" ? "Environment keys" : "Header keys"}</dt><dd>{mcp.sources.map(source => <div key={source}>{source}</div>)}{!mcp.sources.length && "None"}</dd>
    <dt>Inputs</dt><dd>{names(mcp.inputs)}</dd>
    <dt>Timeout</dt><dd>{mcp.timeoutMs} ms</dd>
    <dt>Tool filter</dt><dd>{mcp.allowedTools ? names(mcp.allowedTools) : "No filter"}</dd>
  </dl>;
}

type Access = { desk: Desk; plugin: Plugin; mcp: PluginReview; act: BotAct; refresh(): void };

function Inspection({ desk, plugin, mcp, act, refresh }: Access) {
  const [consent, setConsent] = useState(false);
  const missing = mcp.missing ?? mcp.inputs;
  const docs = plugin.publicPreset && mcp.allowedTools !== undefined;
  const local = mcp.transport === "stdio";
  const inspect = async (form: HTMLFormElement) => {
    if (act.busy || !consent || !form.reportValidity()) return;
    const data = new FormData(form);
    const bindings = Object.fromEntries(missing.map((name, index) => [name, String(data.get(`input${index}`))]));
    setConsent(false); form.reset();
    if (!await act.run("inspect", { action: "plugin-inspect", plugin: plugin.id, bot: desk.target.id, consent: true, revision: mcp.revision, bindings })) refresh();
  };
  // Enter in a password input must never launch a program. Only the explicit button can inspect.
  return <details class="more" open={!mcp.tools && !plugin.enabled}>
    <summary>{mcp.tools || plugin.enabled ? "Inspect again and review access" : docs ? "1 · Connect to review tools" : "1 · Review and inspect"}</summary>
    <form method="post" autoComplete="off" onSubmit={event => event.preventDefault()}>
      {docs ? <p>Octave will check which tools are available. Searches go to {plugin.source} only when you run a tool. Free usage limits apply.</p>
        : <p class="plugin-caution">{local
        ? "This program runs with your account permissions, not in a sandbox. It can read or change files and use the network. It inherits HOME, LOGNAME, PATH, SHELL, TERM and USER when set."
        : "Octave will contact this URL and send the configured headers. Use HTTPS. Loopback HTTP cannot verify who owns the port. Use test data only."}
        {" "}Only proceed if you trust the destination with your values. Inspection can have side effects.</p>}
      <Fields busy={!!act.busy}>
        {mcp.inputs.length > missing.length && <p class="sub">Saved values will be reused for this destination. Edit to replace them.</p>}
        {missing.map((name, index) => <label key={index} class="name">{name}
          <input class="field" type="password" required name={`input${index}`} autoComplete="new-password" spellcheck={false} />
        </label>)}
        <label class="plugin-check">
          <input type="checkbox" checked={consent} onChange={event => setConsent(event.currentTarget.checked)} />
          {docs ? `I approve contacting ${new URL(mcp.url!).hostname} to check available tools.`
            : `I approve ${local ? "running this program" : "contacting this URL"} to inspect tools for ${desk.target.name}.`}
        </label>
        <button type="button" class="btn" disabled={!consent} onClick={event => void inspect(event.currentTarget.form!)}>
          {act.busy === "inspect" ? "Inspecting…" : docs ? "Connect" : local ? "Run and inspect" : "Connect and inspect"}
        </button>
      </Fields>
    </form>
  </details>;
}

function ToolGrant({ desk, plugin, mcp, tools, act, refresh }: Access & { tools: PluginTool[] }) {
  const [selected, setSelected] = useState<string[]>(mcp.selected ?? []);
  const grant = async () => {
    if (!selected.length || act.busy) return;
    if (!await act.run("enable", { action: "plugin-toggle", bot: desk.target.id, plugin: plugin.id, revision: mcp.revision, enabled: true, tools: selected })) refresh();
  };
  if (!tools.length) return <p class="sub">No eligible tools. Check the filter or stop this server.</p>;
  return <div class="plugin-grant">
    <strong>2 · Choose tools for {desk.target.name}</strong>
    <p class="sub">{desk.target.id === "profile" ? "Tools remain private until you share them." : "Only checked tools will be available to this bot."} {mcp.manualRestart ? "Reconnect after each restart." : "Enabling also allows this server to restart with Octave."} Only enable tools from providers you trust.</p>
    <Fields busy={!!act.busy}>
      {tools.map(tool => <label class="plugin-check" key={tool.name}>
        <input type="checkbox" checked={selected.includes(tool.name)} onChange={event => setSelected(event.currentTarget.checked
          ? [...selected, tool.name] : selected.filter(name => name !== tool.name))} />
        {plugin.publicPreset && mcp.allowedTools ? <span>{tool.description} <code class="sub">{tool.original}</code></span>
          : <span><code>{tool.name}</code> · Original: <code>{quoted(tool.original)}</code><br /><code>{tool.signature}</code></span>}
      </label>)}
      <button type="button" class="btn primary" disabled={!selected.length} onClick={grant}>Enable selected tools</button>
    </Fields>
  </div>;
}

/** `version` change avec l'accord donné ou l'état : un consentement, un mot de passe ou un choix d'avant ne vaut plus. Une configuration en cours d'écriture reste. */
export function ServerReview({ version, ...props }: Access & { version: string }) {
  const { desk, plugin, mcp, act, refresh } = props;
  const [edit, setEdit] = useState<"form" | "json">(), [asked, ask] = useState<string>(), removing = asked === version;
  const request = { bot: desk.target.id, plugin: plugin.id, revision: mcp.revision };
  const stop = async () => {
    if (!await act.run("stop", { action: "plugin-toggle", ...request, enabled: false })) refresh();
  };
  const remove = async () => {
    if (!await act.run("remove", { action: "plugin-remove", confirmed: true, ...request })) refresh();
  };
  const supported = mcp.transport === "stdio" || mcp.transport === "http";
  const ready = plugin.blocked === undefined && supported;
  const active = plugin.enabled || mcp.tools !== undefined;
  return <>
    {plugin.publicPreset && mcp.allowedTools ? <p class="sub">Destination: <bdi>{mcp.url}</bdi></p> : <Target mcp={mcp} />}
    {mcp.reviewRequired && <p role="alert">The server changed or could not be verified. Review and inspect it again before enabling.</p>}
    {!active && !mcp.waiting && !!mcp.selected?.length && <p class="sub">Saved selection: {mcp.selected.join(", ")}. Inspect again to reactivate.</p>}
    {!supported && plugin.blocked === undefined && <p class="bad-text">Unsupported transport. Use stdio or Streamable HTTP.</p>}
    {active && <div class="plugin-actions">
      <button type="button" class="btn" disabled={!!act.busy} onClick={stop}>{plugin.enabled ? "Turn off and stop" : "Stop"}</button>
      <span class="sub">Closes the connection and revokes access. Reconnect before enabling.</span>
    </div>}
    {!active && mcp.waiting && <div class="plugin-actions">
      <button type="button" class="btn" disabled={!!act.busy} onClick={stop}>Turn off</button>
      <span class="sub">Not connected. Octave will try again.</span>
    </div>}
    {ready && !edit && !removing && <Inspection key={`inspect:${version}`} {...props} />}
    {!!mcp.withheld?.length && <p class="sub">Not given to bots, because they can change something: {mcp.withheld.join(", ")}.</p>}
    {!!mcp.skipped?.length && <p class="sub">Not supported yet: {mcp.skipped.join(", ")}.</p>}
    {ready && !edit && !removing && !plugin.enabled && act.busy !== "inspect" && mcp.tools && <ToolGrant key={`grant:${version}`} {...props} tools={mcp.tools} />}
    {!edit && !removing && <div class="plugin-actions">
      {ready && !plugin.publicPreset && <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("form")}>Edit</button>}
      {!plugin.publicPreset && <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("json")}>Replace from JSON</button>}
      <button type="button" class="link" disabled={!!act.busy} onClick={() => ask(version)}>Remove</button>
    </div>}
    {removing && !edit && <Confirm text={`Delete ${plugin.label} from ${desk.target.name}? This stops the server and permanently removes its settings and saved secrets. External data and shared connections are not deleted.`} yes="Remove server" busy={!!act.busy} onYes={remove} onNo={() => ask(undefined)} />}
    {edit && <PluginEditor desk={desk} plugin={plugin} raw={edit === "json"} close={() => setEdit(undefined)} />}
  </>;
}
