import { setTimeout as sleep } from "node:timers/promises";
import type { BotDetail, BotInvite, BotLink, BotNotification, BotState, BotSummary } from "../gui/bot-contract.ts";
import { AgentRunError } from "./agent-run.ts";
import { asksOf } from "./bot/asks.ts";
import type { Ask } from "./bot/asks.ts";
import { formatAgo } from "./chat-theme.ts";
import type { ChatTheme } from "./chat-theme.ts";
import type { ChatUI } from "./chat-ui.ts";
import { botSettings } from "./chat-bot-settings.ts";
import type { ModelChoice } from "./chat-bot-settings.ts";
import type { BotDesk } from "./engine/sessions.ts";

/** L'écran qui ouvre la liste : la session qu'il montre, et comment passer à la conversation d'un bot. */
export interface BotHost {
  ui: ChatUI; theme: ChatTheme; bots: BotDesk; /** Session montrée, et le bot dont c'est la conversation : il en change en redémarrant. */ current: string; shown?: string;
  open(bot: { id: string; name: string }): Promise<void>;
  /** Modèles à proposer. Aucun si aucun fournisseur n'est connecté. */
  models(): Promise<readonly ModelChoice[]>;
  /** Le bot affiché va être supprimé : l'écran ne doit plus proposer d'y revenir. Sans nom, la suppression a échoué. */
  deleting(name?: string): void;
}

/** Les mêmes états que dans l'app, pour l'écran et pour `octave bot`. */
export const BOT_STATES: Record<BotState, string> = { stopped: "stopped", starting: "starting", idle: "ready", working: "working", error: "needs attention" };
const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
/** Ce qu'un bot a à dire, le plus pressant d'abord. */
export function botNews({ waiting, unread }: Pick<BotSummary, "waiting" | "unread">): string[] {
  return [...(waiting ? [`${waiting} waiting for you`] : []), ...(unread ? [`${unread} unread`] : [])];
}

/** Attend que la personne envoie son code depuis sa messagerie. Rien si le code a expiré ou s'est éteint, ou si `signal` coupe l'attente. `before` : ce qui était relié quand le code a été demandé. */
export async function paired(read: () => Promise<BotDetail>, before: BotLink, { until }: BotInvite, signal?: AbortSignal): Promise<BotLink | undefined> {
  while (!signal?.aborted && Date.now() < Date.parse(until)) {
    const link = (await read()).links.find(item => item.id === before.id);
    if (!link?.pairing) return link?.linkedAt === before.linkedAt ? undefined : link;
    await sleep(PAIR_MS, undefined, { signal }).catch(() => { /* Coupée. */ });
  }
  return undefined;
}
/** Comment relier son compte, dans les mots de l'écran et de `octave bot connect`. */
export const inviteText = ({ label, account }: BotLink, { code, url }: BotInvite) => `${url ? `Open ${url}\nor send` : "Send"} ${code} to ${account} in ${label}.\nThe code works once, for 10 minutes. After that, only you can write to it there.`;
export const linkState = ({ person, pairing, state, problem, disabled }: BotLink) => disabled ? "Disabled" : state === "offline" ? problem ?? "Offline" : !person ? pairing ? "Waiting for your code" : "Not linked to you yet" : `${state === "online" ? "Online" : "Connecting"}, for ${person}`;

const NEW = "new", PAIR_MS = 1000;

/** La liste des bots, partagée avec l'app. Entrée ouvre la conversation, Tab gère, Échap ferme. Une action revient à la liste, relue. */
export async function browseBots(host: BotHost): Promise<void> {
  const { ui, theme: { symbols }, bots, current, open } = host;
  let { shown } = host;
  let selected: string | undefined;
  for (;;) {
    const { bots: rows } = await bots.ask({ action: "list" });
    shown ??= rows.find(row => row.sessionId === current)?.id;
    const sign: Record<BotState, string> = { stopped: symbols.closed, starting: symbols.closed, idle: symbols.done, working: [...symbols.running][0]!, error: symbols.failed };
    let managed: string | undefined;
    const picked = await ui.choose({ title: "Bots", current: shown, selected, enter: "open", items: [
      ...rows.map(row => ({ value: row.id, label: `${sign[row.state]} ${row.name}`, description: [BOT_STATES[row.state], ...botNews(row)].join(" · ") })),
      { value: NEW, label: "+ New bot", description: "Keeps its memory, and works on its own when you ask it to" },
    ], tab: { label: "manage", pick: value => { managed = value; } } });
    const row = rows.find(({ id }) => id === (managed ?? picked));
    selected = managed ?? picked;
    if (row && (managed || row.unreadable)) { if (await manage(host, row, row.id === shown)) return; }
    else if (row) return row.sessionId === current ? undefined : open(row);
    else if (picked === NEW || managed === NEW) {
      const name = await ui.promptText({ title: "Name the new bot", value: "" });
      if (name) return open((await bots.ask({ action: "create", settings: { name } })).bot);
    } else return;
  }
}

/** Les gestes sur un bot. Rend `true` si l'écran passe à sa conversation, montre un texte, ou perd la session affichée. */
async function manage(host: BotHost, { id, name, unreadable }: BotSummary, shown: boolean): Promise<boolean> {
  const { ui, bots, open, deleting } = host;
  for (;;) {
    // Des données illisibles ne laissent qu'un geste. Le service les relit à chaque demande : la personne a pu les restaurer.
    const read = bots.ask({ action: "get", bot: id }), { bot } = unreadable ? await read.catch(() => ({ bot: undefined })) : await read, waiting = bot ? asksOf(bot) : [];
    // Un objectif au point mort attend aussi : il se règle en parlant au bot.
    const talk = bot ? bot.waiting - waiting.length : 0;
    const action = await ui.choose({ title: bot ? `${bot.name} · ${BOT_STATES[bot.state]}` : name, ...(bot?.problem ? { about: bot.problem } : bot ? {} : { about: "Its data cannot be read. Restore its folder, or delete it." }), items: [
      ...(waiting.length ? [{ value: "decide", label: "Waiting for you", description: count(waiting.length, "request") }] : []),
      ...(bot && !shown ? [{ value: "open", label: "Open the conversation", ...(talk > 0 ? { description: `${count(talk, "goal")} to discuss` } : {}) }] : []),
      ...(bot ? [{ value: "notifications", label: "Notifications", description: bot.unread ? `${bot.unread} new` : "" },
        bot.state === "stopped" || bot.state === "error" ? { value: "start", label: "Start" } : { value: "stop", label: "Stop", description: "It keeps its memory and wakes up for nothing" },
        ...(bot.links ? [{ value: "links", label: "Channels", description: bot.links.map(({ label, state }) => state === "offline" ? `${label}, offline` : label).join(", ") || "Talk to it from a messaging app" }] : []), { value: "settings", label: "Settings", description: "Name, identity, model, folder, hours, webhooks" }] : []),
      { value: "remove", label: "Delete", description: "With its conversation, memory and goals" },
    ] });
    if (action === "open") { await open(bot!); return true; }
    if (action === "decide") { const answer = await decide(ui, waiting); if (answer) await bots.ask(answer); }
    else if (action === "notifications") {
      const items: BotNotification[] = [];
      // Page après page, tant qu'il reste du nouveau : sans l'app, rien d'autre ne le montrerait.
      for (let page = await bots.ask({ action: "notifications", bot: id }); ; page = await bots.ask({ action: "notifications", bot: id, before: page.items.at(-1)!.id })) {
        items.push(...page.items);
        if (!page.more || items.filter(item => !item.read).length >= bot!.unread) break;
      }
      if (items.length) await bots.ask({ action: "read", bot: id, ids: items.map(item => item.id) });
      ui.showView(`Notifications · ${bot!.name}`, items.map(item => `${item.read ? "" : "New · "}${item.title} · ${formatAgo(item.at)}\n${item.text}`).join("\n\n") || "Nothing yet.");
      return true;
    } else if (action === "start" || action === "stop") {
      ui.note(action === "start" ? `Starting ${bot!.name}` : `Saving and stopping ${bot!.name}`);
      const { bot: after } = await bots.ask({ action, bot: id });
      if (action === "start" && after.state === "error") throw new AgentRunError(after.problem ?? `${after.name} did not start.`);
      ui.note(`${after.name} is ${BOT_STATES[after.state]}.`);
      // Le moteur de cet écran annonce lui-même sa fermeture.
      return shown && action === "stop";
    } else if (action === "links") await connections(ui, bots, bot!);
    else if (action === "settings") await botSettings(host, id, shown);
    else if (action === "remove") {
      if (await ui.choose({ title: `Delete ${bot?.name ?? name}?`, about: "Its conversation, memory, goals and automations are erased. This cannot be undone.",
        items: [{ value: "keep", label: "Keep it" }, { value: "remove", label: "Delete it" }] }) !== "remove") continue;
      if (shown) deleting(bot?.name ?? name);
      try { await bots.ask({ action: "remove", bot: id }); }
      catch (error) { if (shown) deleting(); throw error; }
      ui.note(`${bot?.name ?? name} is deleted.`);
      return shown;
    } else return false;
  }
}

/** Les messageries d'un bot : en relier une, changer ce qui la relie, ou l'enlever. Tout vient de ce que chacune demande. */
async function connections(ui: ChatUI, bots: BotDesk, { id, name }: BotDetail): Promise<void> {
  const { connectors } = await bots.ask({ action: "connectors" }), { bot } = await bots.ask({ action: "get", bot: id });
  // Conserver le raccourci historique du terminal quand seule la connexion principale est utilisée.
  const primary = connectors.find(item => item.primary), simple = primary && bot.links.every(link => link.type === primary.type);
  const free = (simple ? [primary] : connectors).filter(({ type, qr }) => !qr && !bot.links.some(link => link.type === type));
  const picked = bot.links.length + free.length === 1 ? bot.links[0]?.id ?? free[0]!.type : await ui.choose({ title: `Channels · ${name}`, items: [
    ...bot.links.map(link => ({ value: link.id, label: link.label, description: linkState(link) })), ...free.map(({ type, label }) => ({ value: type, label: `+ ${label}`, description: `Talk to ${name} from there` }))] });
  const known = bot.links.find(link => link.id === picked);
  let type = picked;
  if (known) {
    const action = await ui.choose({ title: `${known.label} · ${known.account}`, about: linkState(known), items: [{ value: "code", label: known.person ? "Link another account" : "Get a code", description: known.person ? "It replaces yours once its code is received" : "To link your account" },
      { value: "keys", label: "Change its access", description: connectors.find(item => item.type === known.type)?.fields.map(field => field.label).join(", ") ?? "" }, { value: "remove", label: "Disconnect", description: `${name} stops answering there` }] });
    if (action === "remove") { await bots.ask({ action: "link-remove", bot: id, id: known.id }); ui.note(`${name} is disconnected from ${known.label}.`); return; }
    if (action === "code") return invited(ui, bots, id, name, known, (await bots.ask({ action: "link-invite", bot: id, id: known.id })).invite);
    type = action === "keys" ? known.type : undefined;
  }
  const connector = connectors.find(item => item.type === type);
  if (!connector) return;
  if (connector.qr) { ui.note("Open the bot's Settings > Channels in the Octave app to link a device by QR code."); return; }
  const credentials: Record<string, string> = {}, steps = connector.steps.map((step, index) => `${index + 1}. ${step}`).join("\n");
  for (const { name: field, label, help, secret } of connector.fields) {
    const value = secret ? await ui.promptSecret({ title: `Connect ${name} to ${connector.label}`, about: `${steps}\n\n${help}`, label }) : await ui.promptText({ title: label, value: "" });
    if (!value) return;
    credentials[field] = value;
  }
  ui.note(`Checking with ${connector.label}`);
  const { link, invite } = await bots.ask({ action: "link", bot: id, type: connector.type, credentials });
  if (invite) await invited(ui, bots, id, name, link, invite); else ui.note(`${name} is connected to ${link.account}, for ${link.person}.`);
}
/** Montre le code, et se ferme seul une fois qu'il est reçu. */
async function invited(ui: ChatUI, bots: BotDesk, bot: string, name: string, link: BotLink, invite: BotInvite): Promise<void> {
  const closed = new AbortController(), received = new AbortController();
  const waiting = paired(async () => (await bots.ask({ action: "get", bot })).bot, link, invite, closed.signal).then(found => { if (!closed.signal.aborted) ui.note(found ? `${name} now answers you in ${link.label}.` : `This code no longer works. Ask for a new one in Channels.`); }, () => { /* Le code reste bon : seul son suivi s'arrête. */ }).finally(() => received.abort());
  await ui.choose({ title: `Link your ${link.label} account`, about: inviteText(link, invite), items: [{ value: "close", label: "Close", description: "The code keeps working" }], signal: received.signal });
  closed.abort();
  await waiting;
}

/** Une demande à la fois, lue en entier avant de répondre. */
async function decide(ui: ChatUI, waiting: Ask[]): Promise<ReturnType<Ask["reply"]> | undefined> {
  const picked = waiting.length === 1 ? "0" : await ui.choose({ title: "Waiting for you", enter: "read",
    items: waiting.map(({ label, brief }, index) => ({ value: String(index), label, description: brief })) });
  if (picked === undefined) return undefined;
  const { title, about, yes, no, reply } = waiting[Number(picked)]!;
  // « Plus tard » d'abord : une touche Entrée de trop n'envoie rien.
  const answer = await ui.choose({ title, about, items: [{ value: "later", label: "Later" }, { value: "yes", label: yes }, { value: "no", label: no }] });
  return answer === "yes" || answer === "no" ? reply(answer === "yes") : undefined;
}
