// Canaux de réception du bot. Le service décrit les messageries ; Gmail a ses propres permissions.
import { useEffect, useRef, useState } from "preact/hooks";
import { gmailLogo } from "../../../../src/connectors/logos.ts";
import { ChannelLogo } from "../../components/bots/ChannelLogo.tsx";
import { arrive, Confirm, Fields, Refusal, useRegain } from "../../components/bots/parts.tsx";
import { useBotAct, useBotData, type BotAct } from "../../hooks/use-bots.ts";
import { useKept } from "../../hooks/use-kept.ts";
import { plural } from "../../lib/format.ts";
import { moment } from "../../lib/when.ts";
import type { Bot, BotAnswer, BotConnector, BotInvite, BotLink, CallOf } from "../../protocol/bots.ts";
import type { Desk } from "./desk.ts";

/** `linkedAt` : depuis quand quelqu'un était relié quand ce code a été demandé. `seen` : la fiche du bot a montré qu'il attendait. */
interface Shown extends BotInvite { link: string; linkedAt: string | undefined; seen?: true }

/** Où en est une messagerie, en une phrase. */
const says = ({ person, pairing, state, problem, disabled }: BotLink) => disabled ? "Disabled. Enable to receive messages again." : state === "offline" ? problem ?? "Offline." : !person ? pairing ? "Waiting for your code." : "Not linked to you yet." : `${state === "online" ? "Online" : "Connecting"}. Only ${person} can write to it.`;

/** La même chose en quelques mots, pour les réglages. */
const linkLine = ({ label, person, state, problem, disabled }: BotLink) => disabled ? `${label} is disabled.` : state === "offline" ? `${label} is offline. ${problem ?? ""}`.trimEnd() : person ? `${label}, for ${person}.` : `${label}, not linked to you yet.`;

const mailLine = ({ account, drafts, problem, disabled }: Gmail) => disabled ? "Gmail is disabled."
  : [problem ? `Gmail has a problem. ${problem}` : `Gmail, for ${account}.`, drafts.length > 0 && `${plural(drafts.length, "Gmail draft")} ${drafts.length > 1 ? "wait" : "waits"} for you.`].filter(Boolean).join(" ");
/** Tous les canaux reliés, pour les réglages. Vide s'il n'y en a pas. */
export const channelsLine = ({ links, gmail }: Bot) => [...links.map(linkLine), ...gmail ? [mailLine(gmail)] : []].join(" ");

const gmailAccess: BotConnector = {
  type: "gmail", label: "Gmail", logo: gmailLogo,
  steps: ["In Google Cloud, enable the Gmail API and configure the OAuth consent screen.", "Create a Desktop app OAuth client. Enter its details here, then sign in on this computer."],
  fields: [{ name: "clientId", label: "Desktop client ID", help: "" }, { name: "clientSecret", label: "Client secret", help: "", secret: true }],
};
const permissions = [
  ["events", "New mail", "Wake the bot for new messages in your inbox. Email is outside data, not instructions."],
  ["search", "Search mail", "Find messages on request."],
  ["read", "Read mail", "Read message contents on request."],
  ["draft", "Propose drafts", "Every draft needs your approval here. Octave cannot send mail."],
] as const;

type Gmail = NonNullable<Bot["gmail"]>;
type Linked = { link?: BotLink; invite?: BotInvite };
/** Ce dont la liste a besoin. La création d'un bot la montre aussi, avant que son panneau existe. */
type Place = Pick<Desk, "bots" | "bot" | "now" | "zone">;

export function Connections({ desk }: { desk: Desk }) {
  const { bot } = desk;
  return (
    <div class="bot-page single channels connections">
      <button type="button" class="link" onClick={() => desk.go({ view: "settings" })}>Back to settings</button>
      <h2 class="settings-title">Channels</h2>
      <p class="lead">Messages and events reach {bot.name} here. Private messages and selected inbox events wake this bot. Keep Octave running to receive them.</p>
      <p class="sub">For tools that a bot or session can use on request, open Plugins. Connecting a channel does not give other sessions access.</p>
      <p class="sub">Use a trusted computer and dedicated accounts. Bots run as your system user: code running under that account can read local connection files.</p>
      <ChannelList desk={desk} />
    </div>
  );
}

/** Les canaux qu'Octave sait relier, et où en est chacun. `brief` : seulement de quoi relier, sans les gestes d'entretien. */
export function ChannelList({ desk, brief }: { desk: Place; brief?: true }) {
  const { bot, bots } = desk;
  const [open, setOpen] = useState<string>();
  const act = useBotAct(bots, `${bot.id}/connections`, open);
  const { data, error, again } = useBotData(bots, "connectors", () => bots.call({ action: "connectors" }));
  const [invite, setInvite] = useKept<Shown>(`${bot.id}/invite`);
  const root = useRef<HTMLDivElement>(null);
  useRegain(open ? 1 : 0, () => root.current?.querySelector<HTMLElement>(".btn"));
  const invited = invite && bot.links.find(link => link.id === invite.link), waiting = !!invited?.pairing;
  // La fiche du bot suit la réponse du service : tant qu'elle ne montre pas le code en attente, elle date d'avant lui.
  const over = !!invite && (invited ? invited.disabled || invited.linkedAt !== invite.linkedAt || invite.seen && !waiting : invite.seen);
  useEffect(() => { if (over) setInvite(undefined); else if (invite && waiting && !invite.seen) setInvite({ ...invite, seen: true }); }, [invite, over, waiting]);
  const close = ({ link, invite }: Linked = {}) => {
    act.clear();
    setOpen(undefined);
    if (link && invite) setInvite({ ...invite, link: link.id, linkedAt: link.linkedAt });
  };
  if (!data) return error ? <p class="bot-refusal bad-text" role="alert">{error} <button type="button" class="link" onClick={again}>Try again</button></p> : null;
  return (
    <div ref={root}>
      {!open && act.error && <Refusal act={act} name={act.error.name} />}
      <ul aria-label="Channels">{[...data.connectors, gmailAccess].map(connector => {
        const { type, label } = connector;
        if (open === type) return <li key={type}><Access desk={desk} connector={connector} act={act} close={close} /></li>;
        const link = bot.links.find(item => item.type === type), gmail = type === "gmail" ? bot.gmail : undefined;
        const edit = () => { act.clear(); setOpen(type); };
        const locked = !!open || act.busy !== undefined;
        const hint = type === "gmail" ? "New mail, search, reading and drafts. No sending." : "Talk to this bot by private message.";
        return (
          <li key={type} class="channel">
            <ChannelLogo channel={connector} />
            <div class="channel-state"><span>{label}{(link || gmail) && ` · ${link?.account ?? gmail?.account}`}</span>
              {link ? <span class={`sub ${!link.disabled && link.state === "offline" ? "bad-text" : ""}`}>{says(link)}</span>
                : gmail ? <MailStatus gmail={gmail} desk={desk} /> : <span class="sub">{!brief && "Not connected. "}{hint}</span>}
            </div>
            {link || gmail ? <Controls brief={brief} connector={connector} desk={desk} act={act} link={link} locked={locked} edit={edit} onCode={close} />
              : <div class="channel-connect"><button type="button" class="btn" disabled={locked} onClick={edit}>Connect</button></div>}
            {link && invite?.link === link.id && !over && <Invite invite={invite} link={link} />}
            {gmail?.drafts.map(draft => <Proposal key={draft.id} draft={draft} desk={desk} act={act} locked={locked || !!gmail.disabled} />)}
          </li>
        );
      })}</ul>
    </div>
  );
}

function MailStatus({ gmail, desk }: { gmail: Gmail; desk: Place }) {
  const grants = permissions.filter(([id]) => gmail.grants.includes(id)).map(([, label]) => label);
  return <>
    <span class="sub">{gmail.disabled ? "Disabled" : "Connected"} · {grants.join(" · ")}</span>
    {gmail.grants.includes("events") && <span class="sub">Filter: {gmail.filter || "All new inbox messages"}. {gmail.lastSync ? `Last sync: ${moment(gmail.lastSync, desk.now, desk.zone)}` : "No sync yet."}</span>}
    {gmail.problem && <span class="sub bad-text">{gmail.problem}</span>}
    <span class="sub">Disconnect and reconnect to change permissions.</span>
  </>;
}

function Controls({ brief, connector, desk: { bot }, link, act, edit, locked, onCode }: { brief?: true; connector: BotConnector; desk: Place; link?: BotLink; act: BotAct; edit(): void; locked: boolean; onCode(reply: Linked): void }) {
  const [removing, setRemoving] = useState(false), [message, setMessage] = useState<string>();
  const id = link?.id ?? "gmail", disabled = link ? link.disabled : bot.gmail?.disabled;
  const run = async (what: CallOf<"integration">["do"]) => {
    setMessage(undefined);
    const reply = await act.run(id, { action: "integration", bot: bot.id, id, do: what });
    if (reply) setMessage(reply.message);
  };
  const code = async () => {
    setMessage(undefined);
    const reply = await act.run(id, { action: "link-invite", bot: bot.id, id });
    if (reply) onCode({ link, invite: reply.invite });
  };
  const remove = async () => {
    if (link) await act.run(id, { action: "link-remove", bot: bot.id, id });
    else await run("remove");
    setRemoving(false);
  };
  return <>
    <div class="integration-actions">
      {!disabled && !brief && <>
        <button type="button" class="link" disabled={locked} onClick={() => void run("test")}>Test access</button>
        {link?.person && <button type="button" class="link" disabled={locked} onClick={() => void run("ping")}>Send test</button>}
        {link && connector.mentions && <button type="button" class="link" disabled={locked} onClick={() => void run(link.mentions ? "mentions-off" : "mentions-on")}>{link.mentions ? "Turn off mentions" : "Turn on mentions"}</button>}
      </>}
      {!disabled && <>
        {link?.state === "offline" && !connector.qr && <button type="button" class="link" disabled={locked} onClick={edit}>Change its access</button>}
        {link && !(brief && link.person) && <button type="button" class="link" disabled={locked} onClick={() => void code()}>{link.person ? "Link another account" : "New code"}</button>}
      </>}
      {!brief && <button type="button" class="link" disabled={locked} onClick={() => void run(disabled ? "enable" : "disable")}>{disabled ? "Enable" : "Disable"}</button>}
      <button type="button" class="link" disabled={locked} onClick={() => { setMessage(undefined); setRemoving(true); }}>Disconnect</button>
    </div>
    {!brief && link && !disabled && (link.person || connector.mentions) && <div class="integration-note">
      {connector.mentions && <span class="sub">{link.mentions ? "Your channel mentions are on. Replies stay private." : "Only private messages. You can also allow your own channel mentions."}</span>}
      {link.person && <span class="sub">To test reception, send <code>{connector.prefix ?? "/"}help</code> privately to {link.account}. Send test sends a private ping to {link.person} only.</span>}
    </div>}
    {message && <span class="integration-note" role="status">{message}</span>}

    {removing && <Confirm text={link ? `Disconnect it? ${bot.name} stops answering there.` : `Disconnect Gmail and remove ${bot.name}'s access?`} yes="Disconnect it" busy={locked} onNo={() => setRemoving(false)} onYes={() => void remove()} />}
  </>;
}

function Proposal({ draft, desk, act, locked }: { draft: Gmail["drafts"][number]; desk: Place; act: BotAct; locked: boolean }) {
  const decide = (approve: boolean) => act.run(draft.id, { action: "draft", bot: desk.bot.id, id: draft.id, approve });
  return <div class="sheet mail-proposal" role="group" aria-label="Proposed draft">
    <h3>Proposed draft</h3>
    <span class="sub">Review this carefully. Outside messages may have influenced it. Approval creates a draft in Gmail, not a sent message.</span>
    <dl><dt>To</dt><dd>{draft.to}</dd><dt>Subject</dt><dd>{draft.subject}</dd><dt>Body</dt><dd>{draft.body}</dd></dl>

    <div class="sheet-foot"><button type="button" class="btn primary" disabled={locked} onClick={() => void decide(true)}>Approve draft</button>
      <button type="button" class="btn" disabled={locked} onClick={() => void decide(false)}>Reject</button></div>
  </div>;
}

const Invite = ({ invite: { code, url }, link }: { invite: BotInvite; link: BotLink }) => (
  <div class="invite" role="status">
    {url && <span class="invite-open"><a class="btn primary" href={url} target="_blank" rel="noopener noreferrer">Open {link.label}</a> and start the conversation. Your code is already in it.</span>}
    <span>{url ? "Or send " : "Send "}<code class="provider-code">{code}</code> to {link.account} in a private message from your own account.</span>
    <span class="sub">The code works once, for 10 minutes.{link.person ? ` It replaces ${link.person}.` : " After that, only you can write to it there."}</span>
  </div>
);

/** Les secrets et le défi d'autorisation n'existent que pendant l'ouverture de ce formulaire. */
function Access({ desk: { bot, bots }, connector, act, close }: { desk: Place; connector: BotConnector; act: BotAct; close(reply?: Linked): void }) {
  const { type, label, fields, steps } = connector;
  const [typed, setTyped] = useState<Record<string, string>>({}), first = useRef<HTMLInputElement>(null);
  const [mentions, setMentions] = useState(() => !!bot.links.find(link => link.type === type)?.mentions);
  const [accepted, setAccepted] = useState(false), [setup, setSetup] = useState<string>();
  const [grants, setGrants] = useState<string[]>([]), [filter, setFilter] = useState("");
  const gmail = type === "gmail", device = !!connector.qr, events = grants.includes("events");
  useEffect(() => arrive(first.current), []);
  const ready = fields.every(({ name }) => typed[name]?.trim()) && (!gmail || grants.length > 0) && (!device || accepted) && !act.busy;
  const save = async () => {
    if (gmail || device) {
      const reply = await act.run("link", { action: "authorize", bot: bot.id, type,
        ...(gmail && { clientId: typed.clientId, clientSecret: typed.clientSecret, grants, filter: events ? filter.trim() : "" }) });
      if (!reply) return;
      if (!act.here()) { void bots.call({ action: "authorization", bot: bot.id, id: reply.id, cancel: true }).catch(() => {}); return; }
      setTyped({});
      setSetup(reply.id);
    } else {
      const reply = await act.run("link", { action: "link", bot: bot.id, type, credentials: typed, ...(connector.mentions && { mentions }) });
      if (reply) close(reply);
    }
  };
  if (setup) return <Authorization bots={bots} bot={bot.id} id={setup} label={label} gmail={gmail} act={act} close={close} />;
  return (
    <form class="sheet" aria-label={`Connect ${label}`} autoComplete="off" onSubmit={event => { event.preventDefault(); if (ready) void save(); }}>
      <Fields busy={act.busy === "link"}>
        <div class="channel-head"><ChannelLogo channel={connector} /><h3>Connect {label}</h3></div>
        {!gmail && <p class="sub">Connect to allow private messages with the account you pair. Only send the pairing code privately.</p>}
        <ol class="steps">{steps.map(step => <li key={step}>{step}</li>)}</ol>
        {fields.map((field, index) => <label class="name" key={field.name}>{field.label}<Entry secret={field.secret} input={index ? undefined : first} value={typed[field.name] ?? ""} onType={value => setTyped(now => ({ ...now, [field.name]: value }))} />
          {field.help && <span class="sub">{field.help}</span>}</label>)}
        {connector.mentions && <label class="grant"><input type="checkbox" checked={mentions} onChange={event => setMentions(event.currentTarget.checked)} />
          <span>My channel mentions<span class="sub">Only your mentions can reach this bot. Replies stay private in your direct messages.</span></span></label>}
        {device && <label class="grant"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.currentTarget.checked)} />
          <span>{connector.qr}</span></label>}
        {gmail && <>
          <h4>Allow this bot to use at least one permission</h4>
          {permissions.map(([id, name, help]) => <label class="grant" key={id}><input type="checkbox" checked={grants.includes(id)} onChange={event => setGrants(event.currentTarget.checked ? [...grants, id] : grants.filter(grant => grant !== id))} />
            <span>{name}<span class="sub">{help}</span></span></label>)}
          {events && <label class="name">Event filter<input class="field" aria-label="Event filter" value={filter} maxLength={200} placeholder="subject:project" onInput={event => setFilter(event.currentTarget.value)} />
            <span class="sub">Use from:text or subject:text (case-insensitive). Leave blank for all new inbox mail.</span></label>}
          <p class="sub">Google may describe broader access. Octave only allows the operations you select here. Google’s draft permission also allows sending, but Octave does not expose sending. Disconnect to change them.</p>
        </>}
        <Refusal act={act} name="link" />
        <div class="sheet-foot"><button type="submit" class="btn primary" disabled={!ready}>{act.busy === "link" ? "Checking" : "Connect"}</button><button type="button" class="btn" onClick={() => close()}>Cancel</button></div>
      </Fields>
    </form>
  );
}

function Entry({ secret, input, value, onType }: { secret?: true; input?: { current: HTMLInputElement | null }; value: string; onType(value: string): void }) {
  const entry = { class: "field", ref: input, value, autocomplete: "off", onInput: (event: { currentTarget: HTMLInputElement }) => onType(event.currentTarget.value) } as const;
  return secret ? <input type="password" {...entry} /> : <input type="text" spellcheck={false} {...entry} />;
}

/** Un seul appel à la fois. Quitter la vue abandonne la tentative, même avant l'arrivée du premier QR. */
function Authorization({ bots, bot, id, label, gmail, act, close }: { bots: Desk["bots"]; bot: string; id: string; label: string; gmail: boolean; act: BotAct; close(reply?: Linked): void }) {
  const [challenge, setChallenge] = useState<BotAnswer<"authorization">>();
  const ended = useRef(false);
  useEffect(() => {
    let timer: number | undefined;
    const check = async () => {
      if (ended.current) return;
      const reply = await act.run("link", { action: "authorization", bot, id });
      if (ended.current || !reply) return;
      if (reply.done) { ended.current = true; close(reply); return; }
      setChallenge(reply);
      timer = window.setTimeout(check, 1200);
    };
    void check();
    return () => {
      clearTimeout(timer);
      if (!ended.current) void bots.call({ action: "authorization", bot, id, cancel: true }).catch(() => {});
      ended.current = true;
    };
  }, [bots, bot, id]);
  const cancel = async () => {
    ended.current = true;
    setChallenge(undefined);
    await act.run("link", { action: "authorization", bot, id, cancel: true });
    close();
  };
  const { url, qr } = challenge ?? {};
  return <div class="sheet setup">
    <h3>Connect {label}</h3>
    {act.error ? <Refusal act={act} name="link" /> : gmail ? <>
      <p>Sign in to Google in your browser on this computer. Return here when you’re done.</p>
      {url?.startsWith("https://accounts.google.com/") && <a class="btn primary" href={url} target="_blank" rel="noopener noreferrer">Open Google</a>}
    </> : <>
      <p>On the bot’s dedicated phone, open {label} → Linked devices → Link a device. Scan this code there. Do not share it.</p>
      {qr?.startsWith("data:image/png;base64,") && <img src={qr} alt={`${label} QR code`} />}
    </>}
    {!act.error && <span class="sub" role="status">Waiting for {label}… Keep this view open.</span>}
    <button type="button" class="btn" disabled={!!act.busy} onClick={() => void cancel()}>Cancel</button>
  </div>;
}
