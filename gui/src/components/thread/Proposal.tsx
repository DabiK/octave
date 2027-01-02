// Un serveur proposé par l'agent : où il mène, pourquoi, puis la même fenêtre d'ajout que dans Plugins. Seul un clic de la personne l'ajoute.
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { disclosed, identity, otherSettings, pastedItem, pastedMark, sameServer, trust } from "../../../../src/plugins/catalog.ts";
import { addCommand, distinct, readPaste } from "../../../../src/plugins/paste.ts";
import { PluginConnect, type Wanted } from "../../pages/bot/PluginConnect.tsx";
import { PluginMark } from "../../pages/bot/PluginMark.tsx";
import { again, works } from "../../pages/bot/PluginServer.tsx";
import { listed, wantedFrom } from "../../pages/Plugins.tsx";
import type { EngineClient } from "../../protocol/client.ts";
import type { Plugin } from "../../protocol/bots.ts";
import type { PluginProposal } from "../../protocol/frames.ts";
import type { BotsStore } from "../../store/bots.ts";
import type { QuestionItem } from "../../store/state.ts";

type Opened = { question: string; wanted: Wanted; session?: { id: string; name: string } };

/** Ouvre la fenêtre d'ajout d'une proposition, puis dit à l'agent ce que la personne a fait. Jamais une clé. */
export function useProposals(bots: BotsStore | undefined, session: string | undefined, onAnswer: EngineClient["answer"]): { connect?(item: QuestionItem): Promise<string | undefined>; connecting: ComponentChildren } {
  const [opened, open] = useState<Opened>();
  if (!bots) return { connecting: null };
  const library = () => bots.call({ action: "plugins", bot: "profile" });
  const allowed = ({ granted = [] }: Plugin) => granted.some(id => id === "all" || id === session);
  return {
    async connect({ id, plugin }) {
      try {
        const { plugins, sessions = [], storage } = await library(), here = sessions.find(item => item.id === session), { server } = plugin!;
        if (storage === "locked" || storage === "damaged") return "Check your saved settings in Plugins, under Installed, before adding this.";
        const alike = plugins.filter(item => item.mcp && sameServer(item.mcp, server)), there = alike.filter(item => !otherSettings(item.mcp!, server)), ready = there.find(item => works(item) && allowed(item));
        if (ready) {
          const result = await onAnswer(id, `Already connected as ${ready.id}.`);
          return result.ok ? undefined : result.reason;
        }
        const same = there.find(item => item.enabled) ?? there[0], item = pastedItem(server), [fresh] = distinct(readPaste(server), name => plugins.some(known => known.id === name));
        open({ question: id, session: here, wanted: same ? { ...again(same, { sessions, current: session }), joins: true } : { ...wantedFrom({ ...fresh!, also: disclosed(server)!.also, detail: disclosed(server)!.detail }, identity(server).title), ...(item ? listed(item) : { item: pastedMark(server) }),
          ...(alike[0] ? { note: `You already have ${alike[0].label}. Its settings may differ, so this adds another one.` } : {}) } });
      } catch (cause) { return cause instanceof Error && cause.message ? cause.message : "The plugins service is unavailable."; }
    },
    connecting: opened ? <PluginConnect key={opened.question} bots={bots} wanted={opened.wanted} session={opened.session} close={added => {
      open(undefined);
      if (!added) return;
      // La question a pu se fermer entre-temps : l'agent apprendra alors le changement à la demande suivante.
      void library().then(({ plugins }) => plugins.find(item => item.id === added), () => undefined)
        .then(plugin => onAnswer(opened.question, !plugin ? `Added as ${added}. Check plugins.list().` : !plugin.enabled ? `Added as ${added}, with no function turned on yet.`
          : allowed(plugin) ? `Connected as ${added}.` : `Added as ${added}, but this session cannot use it.`));
    }} /> : null,
  };
}

export function Proposal({ id, plugin, disabled, connect, answer }: { id: string; plugin: PluginProposal; disabled: boolean; /** Absent : cette page ne gère pas les plugins. */ connect?(): void; answer(text: string): void }) {
  const server = disclosed(plugin.server);
  if (!server) return <p class="message" id={id}>Octave cannot read this proposal.</p>;
  const verb = server.kind === "url" ? "Connect" : "Add", name = identity(plugin.server).title;
  return <>
    <div class="proposal">
      <PluginMark name={name} item={pastedMark(plugin.server)} />
      <div>
        <p class="message" id={id}>{verb} {name}?</p>
        {plugin.reason && <p><span class="muted">The agent says:</span> {plugin.reason}</p>}
        <p class="small muted"><code>{server.detail}</code></p>
        {server.also && <p class="small muted">{server.also}</p>}
        <p class="small muted">{trust(plugin.server)}</p>
      </div>
    </div>
    {!connect && <div class="small"><p>To connect it, run this on the computer where Octave works:</p><code class="proposal-command">{addCommand(plugin.server)}</code></div>}
    <div class="options">
      <button class="btn primary" disabled={disabled} onClick={() => connect ? connect() : answer("It is connected")}>{connect ? verb : "It is connected"}</button>
      <button class="btn" disabled={disabled} onClick={() => answer("Not now")}>Not now</button>
    </div>
  </>;
}
