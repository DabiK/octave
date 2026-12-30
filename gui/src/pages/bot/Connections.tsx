// Messageries d'un bot. Rien ici ne sait lesquelles existent : étapes et champs viennent du service.
import { useEffect, useRef, useState } from "preact/hooks";
import { arrive, Confirm, Fields, Refusal, useRegain } from "../../components/bots/parts.tsx";
import { useBotAct, useBotData, type BotAct } from "../../hooks/use-bots.ts";
import { useKept } from "../../hooks/use-kept.ts";
import type { BotConnector, BotInvite, BotLink } from "../../protocol/bots.ts";
import type { Desk } from "./desk.ts";

/** `linkedAt` : depuis quand quelqu'un était relié quand ce code a été demandé. `seen` : la fiche du bot a montré qu'il attendait. */
interface Shown extends BotInvite { link: string; linkedAt: string | undefined; seen?: true }

/** Où en est une messagerie, en une phrase. */
const says = ({ person, pairing, state, problem }: BotLink) => state === "offline" ? problem ?? "Offline." : !person ? pairing ? "Waiting for your code." : "Not linked to you yet." : `${state === "online" ? "Online" : "Connecting"}. Only ${person} can write to it.`;

/** La même chose en quelques mots, pour les réglages. */
export const linkLine = ({ label, person, state, problem }: BotLink) => state === "offline" ? `${label} is offline. ${problem ?? ""}`.trimEnd() : person ? `${label}, for ${person}.` : `${label}, not linked to you yet.`;

export function Connections({ desk: { bot, bots } }: { desk: Desk }) {
  const act = useBotAct(bots, `${bot.id}/connections`);
  const { data, error, again } = useBotData(bots, "connectors", () => bots.call({ action: "connectors" }));
  /** Messagerie dont le formulaire est ouvert. Ses champs ne sont pas gardés : ce sont des secrets. */
  const [open, setOpen] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [invite, setInvite] = useKept<Shown>(`${bot.id}/invite`);
  const root = useRef<HTMLDivElement>(null);
  useRegain(open ? 1 : 0, () => root.current?.querySelector<HTMLElement>(".btn"));
  const invited = invite && bot.links.find(link => link.id === invite.link), waiting = !!invited?.pairing;
  // La fiche du bot suit la réponse du service : tant qu'elle ne montre pas le code en attente, elle date d'avant lui.
  const over = !!invite && (invited ? invited.linkedAt !== invite.linkedAt || invite.seen && !waiting : invite.seen);
  useEffect(() => { if (over) setInvite(undefined); else if (invite && waiting && !invite.seen) setInvite({ ...invite, seen: true }); }, [invite, over, waiting]);
  const connect = async (type: string, credentials: Record<string, string>) => {
    const reply = await act.run("link", { action: "link", bot: bot.id, type, credentials });
    if (!reply) return;
    setOpen(undefined);
    if (reply.invite) setInvite({ ...reply.invite, link: reply.link.id, linkedAt: reply.link.linkedAt });
  };
  const code = async (id: string) => { const reply = await act.run("link", { action: "link-invite", bot: bot.id, id }); if (reply) setInvite({ ...reply.invite, link: id, linkedAt: bot.links.find(link => link.id === id)?.linkedAt }); };
  if (!data) return error ? <p class="bot-refusal bad-text" role="alert">{error} <button type="button" class="link" onClick={again}>Try again</button></p> : null;
  return (
    <div class="bot-page single channels connections" ref={root}>
      <h2 class="settings-title">Connections</h2>
      <p class="lead">Talk to {bot.name} from a messaging app. It is the same conversation as here, and only you can write to it.</p>
      <ul aria-label="Connections">{data.connectors.map(connector => {
        const link = bot.links.find(item => item.type === connector.type);
        if (open === connector.type) return <li key={connector.type}><Access connector={connector} act={act} onCancel={() => { act.clear(); setOpen(undefined); }} onSave={credentials => void connect(connector.type, credentials)} /></li>;
        const form = () => { act.clear(); setOpen(connector.type); };
        return (
          <li key={connector.type} class="channel">
            <div><span>{connector.label}{link && ` · ${link.account}`}</span><span class={`sub ${link?.state === "offline" ? "bad-text" : ""}`}>{link ? says(link) : "Not connected. Octave must be running on this computer for it to answer."}</span></div>
            {link ? <div>{link.state === "offline" && <button type="button" class="link" onClick={form}>Change its access</button>}
              <button type="button" class="link" onClick={() => void code(link.id)}>{link.person ? "Link another account" : "New code"}</button><button type="button" class="link" onClick={() => setRemoving(link.id)}>Disconnect</button></div>
              : <div><button type="button" class="btn" onClick={form}>Connect</button></div>}
            {link && invite?.link === link.id && !over && <Invite invite={invite} link={link} />}
            {link && removing === link.id && <Confirm text={`Disconnect it? ${bot.name} stops answering there.`} yes="Disconnect it" busy={act.busy !== undefined} onNo={() => setRemoving(undefined)}
              onYes={async () => { if (await act.run("link", { action: "link-remove", bot: bot.id, id: link.id })) setRemoving(undefined); }} />}
          </li>
        );
      })}</ul>
      {!open && <Refusal act={act} name="link" />}
    </div>
  );
}

const Invite = ({ invite: { code, url }, link }: { invite: BotInvite; link: BotLink }) => (
  <div class="invite" role="status">
    {url && <span class="invite-open"><a class="btn primary" href={url} target="_blank" rel="noopener noreferrer">Open {link.label}</a> and start the conversation. Your code is already in it.</span>}
    <span>{url ? "Or send " : "Send "}<code class="provider-code">{code}</code> to {link.account} yourself.</span>
    <span class="sub">The code works once, for 10 minutes.{link.person ? ` It replaces ${link.person}.` : " After that, only you can write to it there."}</span>
  </div>
);

/** Ce que la messagerie demande pour laisser entrer le bot. */
function Access({ connector: { label, steps, fields }, act, onSave, onCancel }: { connector: BotConnector; act: BotAct; onSave(credentials: Record<string, string>): void; onCancel(): void }) {
  const [typed, setTyped] = useState<Record<string, string>>({}), first = useRef<HTMLInputElement>(null);
  useEffect(() => arrive(first.current), []);
  const ready = fields.every(({ name }) => typed[name]?.trim()) && act.busy === undefined;
  return (
    <form class="sheet" aria-label={`Connect ${label}`} onSubmit={event => { event.preventDefault(); if (ready) onSave(typed); }}>
      <Fields busy={act.busy === "link"}>
        <h3>Connect {label}</h3>
        <ol class="steps">{steps.map(step => <li key={step}>{step}</li>)}</ol>
        {fields.map((field, index) => <label class="name" key={field.name}>{field.label}<Entry secret={field.secret} input={index ? undefined : first} value={typed[field.name] ?? ""} onType={value => setTyped(now => ({ ...now, [field.name]: value }))} />
          <span class="sub">{field.help}</span></label>)}
        <Refusal act={act} name="link" />
        <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{act.busy === "link" ? "Checking" : "Connect"}</button><button type="button" class="btn" onClick={onCancel}>Cancel</button></div>
      </Fields>
    </form>
  );
}

function Entry({ secret, input, value, onType }: { secret?: true; input?: { current: HTMLInputElement | null }; value: string; onType(value: string): void }) {
  const entry = { class: "field", ref: input, value, autocomplete: "off", onInput: (event: { currentTarget: HTMLInputElement }) => onType(event.currentTarget.value) } as const;
  return secret ? <input type="password" {...entry} /> : <input type="text" spellcheck={false} {...entry} />;
}
