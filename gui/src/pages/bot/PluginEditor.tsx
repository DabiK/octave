import { useRef, useState } from "preact/hooks";
import { Fields, Refusal } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import type { Plugin } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";

const limit = 64 * 1024;
const tooLarge = "Use an mcp.json file or configuration of at most 64 KiB.";
const values = (data: FormData, key: string) => data.getAll(key).map(String);

// A JSON import goes to the service unchanged, including options this editor cannot represent.
async function configuration(data: FormData, raw: boolean) {
  if (raw) {
    const file = data.get("file"), paste = String(data.get("json"));
    if (!(file instanceof File) || !file.name) return paste;
    if (paste.trim()) throw new Error("Choose a file or paste JSON, not both.");
    if (file.size > limit) throw new Error(tooLarge);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
    catch { throw new Error("Could not read this file. Use UTF-8 JSON."); }
  }
  const type = data.get("transport"), local = type === "stdio";
  const args = values(data, "arg"), url = String(data.get("url"));
  if ((local ? args : [url]).some(value => value.includes("${"))) throw new Error("Put secret references in environment variables or headers, not arguments or URLs.");
  if (!local) {
    let target: URL;
    try { target = new URL(url); } catch { throw new Error("Check the server URL."); }
    if (target.username || target.password) throw new Error("Use a URL without credentials. Put authentication in a header.");
  }
  const keys = values(data, "key"), secrets = values(data, "value");
  if (new Set(keys.map(key => local ? key : key.toLowerCase())).size !== keys.length) throw new Error("Each key must be unique.");
  const pairs = Object.fromEntries(keys.map((key, i) => [key, secrets[i]]));
  const server = local ? { command: data.get("command"), args, cwd: data.get("cwd"), env: pairs }
    : { url, headers: pairs };
  const ids = new Set(secrets.flatMap(value => [...value.matchAll(/\$\{input:([\w.-]+)\}/g)].map(match => match[1]!)));
  const inputs = Array.from(ids, id => ({ id, type: "promptString", password: true }));
  return JSON.stringify({ inputs, mcpServers: { [String(data.get("label"))]: {
    type, ...server, timeoutMs: Number(data.get("timeout")), ...(data.has("restrict") ? { allowedTools: values(data, "tool") } : {}),
  } } });
}

// Stable keys keep each password with its own row when an adjacent row is removed.
function Rows({ kind, label, initial = [] }: { kind: "arg" | "key" | "tool"; label: string; initial?: string[] }) {
  const [rows, setRows] = useState(() => initial.map((value, id) => ({ id, value })));
  const next = useRef(initial.length);
  return (
    <div class="plugin-rows">
      {rows.map(({ id, value }, index) => {
        const title = `${label} ${index + 1}`;
        return <div class="plugin-row" key={id}>
          <label class="name">{title}{kind === "key" && " key"}
            <input class="field" name={kind} defaultValue={value} required={kind !== "arg"} placeholder={kind === "arg" ? "Empty argument" : undefined} />
          </label>
          {kind === "key" && <label class="name">{title} value
            <input class="field" type="password" autoComplete="new-password" name="value" required placeholder="Value or reference" />
          </label>}
          <button class="link" type="button" aria-label={`Remove ${title}`} onClick={() => setRows(rows.filter(row => row.id !== id))}>Remove</button>
        </div>;
      })}
      <button type="button" class="btn" onClick={() => setRows([...rows, { id: next.current++, value: "" }])}>Add {label.toLowerCase()}</button>
    </div>
  );
}

function Guided({ plugin }: { plugin?: Plugin }) {
  const mcp = plugin?.mcp;
  const [transport, setTransport] = useState(mcp?.transport ?? "stdio");
  const [restrict, setRestrict] = useState(mcp?.allowedTools !== undefined);
  const local = transport === "stdio";
  return <>
    <label class="name">Server name<input class="field" name="label" required defaultValue={plugin?.label} /></label>
    <label class="name">Transport
      <select class="field" name="transport" value={transport} onChange={event => setTransport(event.currentTarget.value)}>
        <option value="stdio">Local program (stdio)</option><option value="http">Streamable HTTP</option>
      </select>
    </label>
    <p class="sub">Only settings for the selected transport will be saved. Keep secrets out of paths, arguments and URLs.</p>
    <fieldset class="plugin-mode" hidden={!local} disabled={!local}>
      <label class="name">Program · absolute path<input class="field" name="command" required defaultValue={mcp?.command} /></label>
      <Rows kind="arg" label="Argument" initial={mcp?.args} />
      <p class="sub">One argument per field. Spaces and empty arguments are kept. No shell is added. Use one reference per environment value. Literal values must be entered again at inspection.</p>
      <label class="name">Working directory · absolute path<input class="field" name="cwd" required defaultValue={mcp?.cwd} /></label>
      <Rows kind="key" label="Variable" initial={mcp?.transport === "stdio" ? mcp.keys : []} />
    </fieldset>
    <fieldset class="plugin-mode" hidden={local} disabled={local}>
      <label class="name">Server URL · HTTPS or HTTP on loopback<input class="field" name="url" type="url" required defaultValue={mcp?.url} /></label>
      <Rows kind="key" label="Header" initial={mcp?.transport === "http" ? mcp.keys : []} />
    </fieldset>
    <details class="more" open={mcp?.allowedTools !== undefined}>
      <summary>Advanced · timeout and tool limits</summary>
      <label class="name">Timeout (ms)<input class="field" type="number" required name="timeout" min="500" max="30000" step="1" defaultValue={mcp?.timeoutMs ?? 10000} /></label>
      <label class="plugin-check"><input type="checkbox" name="restrict" checked={restrict} onChange={event => setRestrict(event.currentTarget.checked)} />Limit available tools by original name</label>
      <fieldset class="plugin-mode" hidden={!restrict} disabled={!restrict}>
        <Rows kind="tool" label="Tool" initial={mcp?.allowedTools} />
      </fieldset>
      <p class="sub">You will still choose which tools to enable after inspection.</p>
    </details>
  </>;
}

function JsonSource() {
  return <>
    <p>Import one or more servers under <code>mcpServers</code> or <code>servers</code>. Use stdio or Streamable HTTP. Unsupported options block use.</p>
    <label class="name">Choose mcp.json · 64 KiB max<input type="file" name="file" accept=".json,application/json" /></label>
    <label class="name">Or paste JSON · masked<textarea class="plugin-json" name="json" autoComplete="off" rows={3} /></label>
    <p class="sub">Keep secrets out of paths, arguments and URLs. Check the original file before importing.</p>
  </>;
}

export function PluginEditor({ desk, plugin, raw, close, first, preset }: { preset?: { name: string; config: string }; desk: Desk; first?: boolean; plugin?: Plugin; raw: boolean; close(): void }) {
  const { bots, target: bot } = desk;
  const act = useBotAct(bots, `${bot.id}/plugins/editor/${plugin?.id ?? ""}`);
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const busy = reading || !!act.busy;
  async function save(form: HTMLFormElement) {
    if (busy) return;
    const data = new FormData(form);
    setError(undefined); act.clear(); setReading(true);
    try {
      const phrase = first ? String(data.get("phrase")) : undefined;
      if (first && phrase !== data.get("repeat")) { setError("Recovery phrases do not match."); return; }
      const json = preset?.config ?? await configuration(data, raw);
      if (!json.trim()) { setError("Choose a file or paste JSON."); return; }
      if (new TextEncoder().encode(json).length > limit) { setError(tooLarge); return; }
      if (!act.here()) return;
      const result = await act.run("save", { action: "plugin-import", bot: bot.id, json, phrase,
        ...(plugin?.mcp ? { replace: plugin.id, revision: plugin.mcp.revision } : {}) });
      if (result && act.here()) close();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not read the configuration."); }
    finally { setReading(false); }
  }
  return (
    <form class="sheet plugin plugin-editor" method="post" autoComplete="off" spellcheck={false} onSubmit={event => { event.preventDefault(); void save(event.currentTarget); }}>
      <h3>{preset ? `Set up ${preset.name}` : plugin ? `Edit ${plugin.label}` : raw ? "Import mcp.json" : "Add MCP server"}</h3>
      <p class="sub">Saving never runs a program or contacts a server. New servers start off.</p>
      {plugin && <p class="plugin-caution">This replaces the entire configuration and revokes access. {raw ? "Provide the complete JSON for this server only." : "Re-enter all values and references. To keep options not shown here, cancel and replace from JSON."}</p>}
      <Fields busy={busy}>
        {!preset && (raw ? <JsonSource /> : <Guided plugin={plugin} />)}
        {first && <fieldset class="plugin-mode">
          <legend>Protect imported plugins for {bot.name}</legend>
          <p class="sub">Choose a long, unique phrase. Imports require macOS Keychain or Linux Secret Service. Keep this phrase separately to restore a missing key.</p>
          <label class="name">New recovery phrase<input class="field" type="password" name="phrase" required minLength={16} maxLength={512} autoComplete="new-password" placeholder="At least 16 characters" /></label>
          <label class="name">Repeat recovery phrase<input class="field" type="password" name="repeat" required autoComplete="new-password" /></label>
        </fieldset>}
        {!preset && <p class="sub">Use <code>{"${env:KEY}"}</code>, <code>{"${input:KEY}"}</code> or <code>{"${KEY}"}</code> in header or environment values. You supply them at inspection, never from your system environment.</p>}
        {error && <p class="bad-text" role="alert">{error}</p>}
        <Refusal act={act} />
        <div class="sheet-foot">
          <button type="submit" class="btn primary">{busy ? "Saving…" : plugin ? "Replace server" : raw ? "Import" : "Save server"}</button>
          <button type="button" class="btn" onClick={close}>Cancel</button>
        </div>
      </Fields>
    </form>
  );
}
