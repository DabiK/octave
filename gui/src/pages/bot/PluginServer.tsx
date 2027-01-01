// Un serveur installé : ce qu'il fait, ce qui ne va pas, et le geste qui le répare. Les détails techniques restent pliés.
import { useEffect, useState } from "preact/hooks";
import { settingsLine } from "../../../../src/plugins/paste.ts";
import { Confirm } from "../../components/bots/parts.tsx";
import type { BotAct } from "../../hooks/use-bots.ts";
import { plural } from "../../lib/format.ts";
import type { Plugin, PluginReview } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";
import { Choices, type Wanted } from "./PluginConnect.tsx";
import { PluginEditor } from "./PluginEditor.tsx";
import { Target } from "./PluginReview.tsx";

/** Rouvrir la fenêtre d'accord pour un serveur déjà enregistré. */
export const again = (plugin: Plugin, { sessions, current }: Desk): Wanted => ({ name: plugin.label, kind: plugin.mcp!.transport === "stdio" ? "program" : "url", from: { plugin: plugin.id }, limited: plugin.limited,
  others: sessions.some(({ id }) => id !== current && plugin.granted?.includes(id)),
  also: settingsLine(plugin.mcp!),
  detail: plugin.mcp!.transport === "stdio" ? [plugin.mcp!.command, ...plugin.mcp!.args].join(" ") : plugin.mcp!.url?.split("?")[0] ?? "" });

/** Laissé allumé, il revient seul dès que son serveur répond : rien à faire, sinon l'éteindre. */
const returning = ({ blocked, mcp }: Plugin) => !!mcp?.waiting && blocked === undefined && !mcp.signIn && !mcp.missing?.length;
/** État en deux ou trois mots, à côté du nom. */
export function serverSays(plugin: Plugin): string {
  const { enabled, blocked, mcp } = plugin;
  if (enabled && !mcp?.missing?.length) return mcp?.selected ? `On · ${plural(mcp.selected.length, "function")}` : "On";
  return enabled || blocked !== undefined || mcp?.signIn || mcp?.problem ? "Needs attention" : returning(plugin) ? "Not connected" : "Off";
}

type Props = { desk: Desk; plugin: Plugin; mcp: PluginReview; act: BotAct; refresh(): void; connect(wanted: Wanted): void };

export function PluginServer({ desk, plugin, mcp, act, refresh, connect }: Props) {
  const [edit, setEdit] = useState<"form" | "json" | "remove">();
  const request = { bot: "profile", plugin: plugin.id, revision: mcp.revision };
  const remote = mcp.transport === "http", blocked = plugin.blocked !== undefined;
  // Une valeur masquée ne peut pas être réécrite par le formulaire : seul un JSON complet la remplace.
  const hidden = [...mcp.args, mcp.url ?? ""].some(text => text.includes("••••"));
  const stop = async () => { if (!await act.run("stop", { action: "plugin-toggle", ...request, enabled: false })) refresh(); };
  const remove = async () => { if (!await act.run("remove", { action: "plugin-remove", confirmed: true, ...request })) refresh(); };
  const name = plugin.label, away = returning(plugin) && !edit;
  // Il peut revenir pendant que la page est ouverte : la relire tant qu'on l'attend, sauf pendant une saisie.
  useEffect(() => {
    if (!away) return;
    const timer = setInterval(refresh, 2_000);
    return () => clearInterval(timer);
  }, [away]);
  return <>
    <p class="sub"><bdi>{remote ? mcp.url?.split("?")[0] : mcp.package ?? mcp.command}</bdi>{mcp.version && ` · ${mcp.version}`} · {remote ? "Online service" : "Runs on this computer"}</p>
    {blocked && <p class="bad-text" role="alert">{plugin.blocked || "Octave cannot use this server."}</p>}
    {!blocked && mcp.problem && <p class={plugin.enabled ? "sub" : "bad-text"} role="alert">{mcp.problem}</p>}
    {returning(plugin) && <p class="sub">Not connected. Octave will try again.</p>}
    {!edit && <div class="plugin-actions">
      {plugin.enabled && !mcp.signIn && !mcp.missing?.length ? <button type="button" class="btn" disabled={!!act.busy} onClick={() => void stop()}>{act.busy === "stop" ? "Turning off…" : "Turn off"}</button>
        : !blocked && <button type="button" class="btn primary" disabled={!!act.busy} onClick={() => connect(again(plugin, desk))}>{mcp.signIn ? mcp.signIn.key ? "Add a key" : "Sign in" : plugin.enabled ? "Replace the key" : mcp.problem ? "Try again" : "Turn on"}</button>}
      {mcp.waiting && <button type="button" class="btn" disabled={!!act.busy} onClick={() => void stop()}>{act.busy === "stop" ? "Turning off…" : "Turn off"}</button>}
      <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("remove")}>Remove</button>
    </div>}
    {edit === "remove" && <Confirm text={`Remove ${name}? This stops it and deletes its settings, access and saved keys from this computer. Your data at the publisher stays.`} yes="Remove plugin" busy={!!act.busy} onYes={() => void remove()} onNo={() => setEdit(undefined)} />}
    {plugin.enabled && mcp.tools && <Functions key={`functions:${plugin.revision}`} plugin={plugin} mcp={mcp} act={act} refresh={refresh} />}
    {!!mcp.skipped?.length && <p class="sub">Not supported yet: {mcp.skipped.join(", ")}.</p>}
    <details class="more" open={edit === "form" || edit === "json"}>
      <summary>Technical details</summary>
      <Target mcp={mcp} />
      {!plugin.publicPreset && !edit && <div class="plugin-actions">
        {!blocked && !hidden && <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("form")}>Edit</button>}
        <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("json")}>Replace from JSON</button>
      </div>}
      {(edit === "form" || edit === "json") && <PluginEditor desk={desk} plugin={plugin} raw={edit === "json"} close={() => setEdit(undefined)} />}
    </details>
  </>;
}

function Functions({ plugin, mcp, act, refresh }: Omit<Props, "desk" | "connect">) {
  const tools = mcp.tools!, before = mcp.selected ?? [];
  const [picked, setPicked] = useState(before);
  const reads = tools.filter(tool => !tool.writes), writes = tools.filter(tool => tool.writes);
  const changed = picked.length !== before.length || picked.some(name => !before.includes(name));
  const save = async () => { if (!await act.run("functions", { action: "plugin-connect", bot: "profile", plugin: plugin.id, revision: plugin.revision!, consent: true, tools: picked })) refresh(); };
  return <details class="more">
    <summary>Functions · {before.length} of {tools.length} on</summary>
    {!!reads.length && <Choices title="Only read" tools={reads} picked={picked} pick={setPicked} busy={!!act.busy} />}
    {!!writes.length && <Choices title="Can change something" tools={writes} picked={picked} pick={setPicked} busy={!!act.busy} />}
    <div class="plugin-actions"><button type="button" class="btn primary" disabled={!changed || !picked.length || !!act.busy} onClick={() => void save()}>{act.busy === "functions" ? "Saving…" : "Save choices"}</button>
      {!picked.length && <span class="sub">Keep at least one, or turn the plugin off.</span>}</div>
  </details>;
}
