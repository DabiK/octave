// Un serveur installé : son état en une phrase, le geste qui le répare, ses fonctions, puis ses réglages techniques repliés.
import { useId, useRef, useState } from "preact/hooks";
import { knownItem } from "../../../../src/plugins/catalog.ts";
import { settingsLine } from "../../../../src/plugins/paste.ts";
import { Confirm, Refusal } from "../../components/bots/parts.tsx";
import { useBotAct, type BotAct } from "../../hooks/use-bots.ts";
import { plural } from "../../lib/format.ts";
import type { Plugin, PluginReview } from "../../protocol/bots.ts";
import type { PluginDesk as Desk } from "../Plugins.tsx";
import type { Wanted } from "./PluginConnect.tsx";
import { PluginEditor } from "./PluginEditor.tsx";
import { markOf } from "./PluginMark.tsx";
import { Part } from "./PluginPart.tsx";
import { Target } from "./PluginReview.tsx";

/** Rouvrir la fenêtre d'accord pour un serveur déjà enregistré. */
export const again = (plugin: Plugin, { sessions, current }: Pick<Desk, "sessions" | "current">): Wanted => ({ name: plugin.label, kind: plugin.mcp!.transport === "stdio" ? "program" : "url", from: { plugin: plugin.id }, limited: plugin.limited,
  others: sessions.some(({ id }) => id !== current && plugin.granted?.includes(id)),
  also: settingsLine(plugin.mcp!), item: markOf(plugin), keyPage: knownItem(plugin.mcp!)?.keyPage,
  detail: plugin.mcp!.transport === "stdio" ? [plugin.mcp!.command, ...plugin.mcp!.args].join(" ") : plugin.mcp!.url?.split("?")[0] ?? "" });

/** Laissé allumé, il revient seul dès que son serveur répond : rien à faire, sinon l'éteindre. */
export const returning = ({ blocked, mcp }: Plugin) => !!mcp?.waiting && blocked === undefined && !mcp.signIn && !mcp.missing?.length;
/** Ce que la personne a choisi, même quand son serveur ne suit pas. */
export const wantedOn = ({ enabled, mcp }: Plugin) => enabled || !!mcp?.waiting;
/** Il ne marchera pas sans elle : un compte ou une clé à redonner. */
const stuck = ({ enabled, mcp }: Plugin) => !!mcp?.signIn || enabled && !!mcp?.missing?.length;
/** Allumé, et rien ne l'empêche de répondre. */
export const works = (plugin: Plugin) => plugin.enabled && plugin.blocked === undefined && !stuck(plugin);
/** Le seul geste qui répare ce que l'état annonce. */
export function remedy(plugin: Plugin): string | undefined {
  const { enabled, blocked, mcp } = plugin;
  if (!mcp || blocked !== undefined) return;
  return mcp.signIn ? mcp.signIn.key ? "Add a key" : "Sign in" : stuck(plugin) ? "Replace the key" : mcp.problem && !enabled ? "Try again" : undefined;
}

/** Un bot n'hérite jamais de « toutes les sessions » : il est toujours nommé à part. */
function reach({ sessions, bots }: Desk, { granted = [] }: Plugin): string | undefined {
  const open = sessions.filter(({ id }) => granted.includes(id)), helpers = bots.state.bots.filter(({ id }) => granted.includes(id));
  const also = helpers.length ? ` and ${plural(helpers.length, "bot")}` : "";
  if (granted.includes("all")) return `On in every session${also}`;
  if (!open.length) return !helpers.length ? undefined : helpers.length === 1 ? `On only for the bot “${helpers[0]!.name}”` : `On only for ${plural(helpers.length, "bot")}`;
  return open.length === 1 && !also ? `On only in “${open[0]!.name}”` : `On in ${plural(open.length, "session")}${also}`;
}
/** L'état sous le nom : lisible sans ouvrir la fiche. `note` : à savoir, sans rien empêcher. */
export function serverSays(desk: Desk, plugin: Plugin): { tone: "on" | "off" | "bad"; text: string; note?: string } {
  const { enabled, blocked, mcp } = plugin, problem = mcp?.problem;
  if (blocked !== undefined) return { tone: "bad", text: blocked || "Octave cannot use this plugin." };
  if (stuck(plugin)) return { tone: "bad", text: problem ?? (mcp!.signIn && !mcp!.signIn.key ? "Waiting for you to sign in." : "Waiting for your key.") };
  const who = enabled && reach(desk, plugin);
  // Allumé sans personne pour s'en servir : ce n'est pas encore prêt.
  if (enabled && !who) return { tone: "bad", text: "On, but no session can use it yet.", note: problem };
  if (who) return { tone: "on", text: who + (mcp?.selected ? `, ${plural(mcp.selected.length, "function")}` : ""), note: problem };
  if (returning(plugin)) return { tone: "bad", text: `${problem ?? "Not connected."} Octave will try again.` };
  return problem ? { tone: "bad", text: problem } : { tone: "off", text: "Off" };
}

/** Une pastille par fonction. Chaque choix est enregistré aussitôt ; ceux faits pendant l'enregistrement partent ensuite, ensemble. */
export function Functions({ desk, plugin, mcp, refresh }: { desk: Desk; plugin: Plugin; mcp: PluginReview; refresh(): void }) {
  const act = useBotAct(desk.bots, `profile/functions/${plugin.id}`), saved = mcp.selected ?? [], tools = mcp.tools!;
  const [wish, setWish] = useState<string[]>(), [last, setLast] = useState(false), about = useId();
  const next = useRef<string[]>([]), going = useRef(false);
  // Le service répond avant que la page ne relise sa liste : partir de sa dernière réponse, pas d'une révision qu'il vient de remplacer.
  const known = useRef({ revision: plugin.revision, names: saved, past: [] as (string | undefined)[] });
  if (!going.current && plugin.revision !== known.current.revision && !known.current.past.includes(plugin.revision)) known.current = { revision: plugin.revision, names: saved, past: [] };
  const picked = wish ?? known.current.names;
  const choose = async (names: string[]) => {
    // Sans aucune fonction, le plugin ne sert plus : c'est l'interrupteur qui l'éteint.
    setLast(!names.length);
    if (!names.length) return;
    setWish(names); next.current = names;
    if (going.current) return;
    going.current = true;
    let sent: string[] | undefined;
    while (known.current.revision && sent !== next.current) {
      const { revision, past } = known.current;
      sent = next.current;
      const reply = await act.run("functions", { action: "plugin-connect", bot: "profile", plugin: plugin.id, revision, consent: true, tools: sent });
      // Refusé : montrer ce qui est vraiment allumé, pas ce qui était demandé.
      if (!reply) { refresh(); break; }
      known.current = { revision: reply.plugin.revision, names: sent, past: [...past, revision] };
    }
    going.current = false; setWish(undefined);
  };
  const groups = [["Only reads", tools.filter(tool => !tool.writes)], ["Can change something", tools.filter(tool => tool.writes)]] as const;
  return <Part title="What it can do">
    {groups.map(([title, list]) => {
      const names = list.map(tool => tool.name), on = names.filter(name => picked.includes(name)), all = on.length === names.length;
      return !!names.length && <div class="plugin-functions" role="group" aria-label={title} key={title}>
        <p>{title} <span class="sub">{on.length} of {names.length} on</span>
          {names.length > 1 && <button type="button" class="link" aria-label={`${all ? "Turn all off" : "Turn all on"}: ${title}`} onClick={() => void choose([...picked.filter(name => !names.includes(name)), ...(all ? [] : names)])}>{all ? "Turn all off" : "Turn all on"}</button>}</p>
        <div>{list.map(({ name, description }) => <label class="plugin-chip" key={name} title={description}>
          <input type="checkbox" aria-label={name} aria-describedby={description ? `${about}-${name}` : undefined} checked={picked.includes(name)} onChange={event => {
            const on = event.currentTarget.checked; event.currentTarget.checked = picked.includes(name);
            void choose(on ? [...picked, name] : picked.filter(item => item !== name));
          }} />{name.replaceAll("_", " ")}{description && <span id={`${about}-${name}`} hidden>{description}</span>}</label>)}</div>
      </div>;
    })}
    {tools.some(tool => tool.description) && <details class="more plugin-about"><summary>What each one does</summary>
      <dl>{groups.flatMap(([, list]) => list).map(({ name, description }) => <div key={name}><dt>{name.replaceAll("_", " ")}</dt><dd>{description}</dd></div>)}</dl></details>}
    {last && <p class="sub" role="status">Keep at least one, or turn the plugin off.</p>}
    {!!mcp.skipped?.length && <p class="sub">Not supported yet: {mcp.skipped.join(", ")}.</p>}
    <Refusal act={act} />
  </Part>;
}

type Props = { /** Change avec l'accord donné ou l'état : une suppression demandée avant ne vaut plus. */ version: string; desk: Desk; plugin: Plugin; mcp: PluginReview; act: BotAct; refresh(): void };

/** Ce qu'il joint ou lance, ses réglages, et de quoi le retirer. */
export function ServerFoot({ version, desk, plugin, mcp, act, refresh }: Props) {
  const [details, show] = useState(false), [edit, setEdit] = useState<"form" | "json">(), [asked, ask] = useState<string>(), removing = asked === version;
  const blocked = plugin.blocked !== undefined, remote = mcp.transport === "http";
  // Une valeur masquée ne peut pas être réécrite par le formulaire : seul un JSON complet la remplace.
  const hidden = [...mcp.args, mcp.url ?? ""].some(text => text.includes("••••"));
  const remove = async () => { if (!await act.run("remove", { action: "plugin-remove", confirmed: true, bot: "profile", plugin: plugin.id, revision: mcp.revision })) refresh(); };
  return <div class="plugin-foot">
    {removing && !edit ? <Confirm text={`Remove ${plugin.label}? This stops it and deletes its settings, access and saved keys from this computer. Your data at the publisher stays.${mcp.signedIn && markOf(plugin)?.google ? " To end the access at Google too, go to myaccount.google.com/connections." : ""}`} yes="Remove plugin" busy={!!act.busy} onYes={() => void remove()} onNo={() => ask(undefined)} />
      : <div class="plugin-actions">
        <code class="sub"><bdi>{remote ? mcp.url?.split("?")[0] : mcp.package ?? mcp.command?.split(/[\\/]/).pop()}</bdi>{mcp.version && ` · version ${mcp.version}`}</code>
        <button type="button" class="link" aria-expanded={details || !!edit} disabled={!!edit} onClick={() => show(!details)}>Technical details</button>
        <button type="button" class="link" disabled={!!act.busy || !!edit} onClick={() => ask(version)}>Remove</button>
      </div>}
    {(details || edit) && <>
      <Target mcp={mcp} />
      {!plugin.publicPreset && !edit && <div class="plugin-actions">
        {!blocked && !hidden && <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("form")}>Edit</button>}
        <button type="button" class="link" disabled={!!act.busy} onClick={() => setEdit("json")}>Replace from JSON</button>
      </div>}
      {edit && <PluginEditor desk={desk} plugin={plugin} raw={edit === "json"} close={() => setEdit(undefined)} />}
    </>}
  </div>;
}
