import type { BotDetail, BotNotification, BotState, BotSummary } from "../gui/bot-contract.ts";
import { AgentRunError } from "./agent-run.ts";
import { formatAgo } from "./chat-theme.ts";
import type { ChatTheme } from "./chat-theme.ts";
import type { ChatUI } from "./chat-ui.ts";
import type { BotDesk } from "./engine/sessions.ts";

/** L'écran qui ouvre la liste : la session qu'il montre, et comment passer à la conversation d'un bot. */
export interface BotHost {
  ui: ChatUI; theme: ChatTheme; bots: BotDesk; /** Session montrée. */ current: string;
  open(bot: { id: string; name: string }): Promise<void>;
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

/** Preuves montrées avant de confirmer un objectif, les plus récentes. */
const EVIDENCE = 10;
const NEW = "new", OUTSIDE = "Written during a turn that read text from outside. Check it before you accept.";
/** Une demande du bot : ce qu'elle dit en entier, et les deux réponses. */
interface Decision { label: string; title: string; about: string; yes: string; no: string; answer(accept: boolean): Promise<unknown> }

function decisions({ id: bot, outbox, proposals, goals }: BotDetail, { ask }: BotDesk): Decision[] {
  const outside = (text: string, flag?: boolean) => flag ? `${OUTSIDE}\n\n${text}` : text;
  return [
    ...outbox.map((item): Decision => ({ label: `Send to ${item.channel}`, title: `Send this to ${item.channel}?`, about: outside(item.text, item.fromOutside), yes: "Send", no: "Reject",
      answer: approve => ask({ action: "decide", bot, id: item.id, approve }) })),
    ...proposals.map((fact): Decision => ({ label: "Always remember", title: "Keep this in every conversation?", about: outside(fact.text, fact.trust === "external"), yes: "Keep", no: "Decline",
      answer: accept => ask({ action: "fact", bot, id: fact.id, do: accept ? "accept" : "decline" }) })),
    ...goals.filter(goal => goal.status === "proposed" || goal.status === "claimed").map((goal): Decision => {
      const proposed = goal.status === "proposed", proofs = proposed ? [] : goal.log.filter(item => item.kind === "evidence").map(item => `Evidence${item.fromOutside ? ", from outside" : ""}: ${item.text}${item.source ? ` (${item.source})` : ""}`),
        evidence = proofs.length > EVIDENCE ? [...proofs.slice(0, EVIDENCE), `${proofs.length - EVIDENCE} earlier pieces of evidence are not shown here.`] : proofs;
      return { label: proposed ? "New goal" : "Goal finished", title: proposed ? "Start this goal?" : "Is this goal finished?", yes: proposed ? "Start it" : "It is finished", no: proposed ? "Decline" : "Not yet",
        about: outside([goal.title, ...(goal.why ? [`Why: ${goal.why}`] : []), `Done when: ${goal.doneWhen}`, ...(goal.deadline ? [`Deadline: ${goal.deadline}`] : []), ...(goal.limits ? [`Limits: ${goal.limits}`] : []), `Review: ${goal.review}, up to ${count(goal.budget, "paid turn")} in between`, ...evidence].join("\n"), goal.fromOutside),
        answer: accept => ask({ action: "goal-status", bot, id: goal.id, do: accept ? "accept" : "decline" }) };
    }),
  ];
}

/** La liste des bots, partagée avec l'app. Entrée ouvre la conversation, Tab gère, Échap ferme. Une action revient à la liste, relue. */
export async function browseBots(host: BotHost): Promise<void> {
  const { ui, theme: { symbols }, bots, current, open } = host;
  let selected: string | undefined;
  for (;;) {
    const { bots: rows } = await bots.ask({ action: "list" });
    const sign: Record<BotState, string> = { stopped: symbols.closed, starting: symbols.closed, idle: symbols.done, working: [...symbols.running][0]!, error: symbols.failed };
    let managed: string | undefined;
    const picked = await ui.choose({ title: "Bots", current: rows.find(row => row.sessionId === current)?.id, selected, enter: "open", items: [
      ...rows.map(row => ({ value: row.id, label: `${sign[row.state]} ${row.name}`, description: [BOT_STATES[row.state], ...botNews(row)].join(" · ") })),
      { value: NEW, label: "+ New bot", description: "Keeps its memory, and works on its own when you ask it to" },
    ], tab: { label: "manage", pick: value => { managed = value; } } });
    const row = rows.find(({ id }) => id === (managed ?? picked));
    selected = managed ?? picked;
    if (row && (managed || row.unreadable)) { if (await manage(host, row)) return; }
    else if (row) return row.sessionId === current ? undefined : open(row);
    else if (picked === NEW || managed === NEW) {
      const name = await ui.promptText({ title: "Name the new bot", value: "" });
      if (name) return open((await bots.ask({ action: "create", settings: { name } })).bot);
    } else return;
  }
}

/** Les gestes sur un bot. Rend `true` si l'écran passe à sa conversation, montre un texte, ou perd la session affichée. */
async function manage({ ui, bots, current, open, deleting }: BotHost, { id, name, unreadable }: BotSummary): Promise<boolean> {
  for (;;) {
    // Des données illisibles ne laissent qu'un geste. Le service les relit à chaque demande : la personne a pu les restaurer.
    const read = bots.ask({ action: "get", bot: id }), { bot } = unreadable ? await read.catch(() => ({ bot: undefined })) : await read, shown = !!bot && bot.sessionId === current, waiting = bot ? decisions(bot, bots) : [];
    // Un objectif au point mort attend aussi : il se règle en parlant au bot.
    const talk = bot ? bot.waiting - waiting.length : 0;
    const action = await ui.choose({ title: bot ? `${bot.name} · ${BOT_STATES[bot.state]}` : name, ...(bot?.problem ? { about: bot.problem } : bot ? {} : { about: "Its data cannot be read. Restore its folder, or delete it." }), items: [
      ...(waiting.length ? [{ value: "decide", label: "Waiting for you", description: count(waiting.length, "request") }] : []),
      ...(bot && !shown ? [{ value: "open", label: "Open the conversation", ...(talk > 0 ? { description: `${count(talk, "goal")} to discuss` } : {}) }] : []),
      ...(bot ? [{ value: "notifications", label: "Notifications", description: bot.unread ? `${bot.unread} new` : "" },
        bot.state === "stopped" || bot.state === "error" ? { value: "start", label: "Start" } : { value: "stop", label: "Stop", description: "It keeps its memory and wakes up for nothing" },
        { value: "rename", label: "Rename" }] : []),
      { value: "remove", label: "Delete", description: "With its conversation, memory and goals" },
    ] });
    if (action === "open") { await open(bot!); return true; }
    if (action === "decide") await decide(ui, waiting);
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
    } else if (action === "rename") {
      const next = await ui.promptText({ title: "Rename the bot", value: bot!.name });
      if (next) { await bots.ask({ action: "update", bot: id, change: { name: next } }); if (shown) ui.setTitle(next); }
    } else if (action === "remove") {
      if (await ui.choose({ title: `Delete ${bot?.name ?? name}?`, about: "Its conversation, memory, goals and automations are erased. This cannot be undone.",
        items: [{ value: "keep", label: "Keep it" }, { value: "remove", label: "Delete it" }] }) !== "remove") continue;
      if (shown) deleting(bot.name);
      try { await bots.ask({ action: "remove", bot: id }); }
      catch (error) { if (shown) deleting(); throw error; }
      ui.note(`${bot?.name ?? name} is deleted.`);
      return shown;
    } else return false;
  }
}

/** Une demande à la fois, lue en entier avant de répondre. */
async function decide(ui: ChatUI, waiting: Decision[]): Promise<void> {
  const picked = waiting.length === 1 ? "0" : await ui.choose({ title: "Waiting for you", enter: "read",
    items: waiting.map(({ label, about }, index) => ({ value: String(index), label, description: about.replace(`${OUTSIDE}\n\n`, "").replace(/\s+/g, " ").slice(0, 120) })) });
  if (picked === undefined) return;
  const { title, about, yes, no, answer } = waiting[Number(picked)]!;
  // « Plus tard » d'abord : une touche Entrée de trop n'envoie rien.
  const reply = await ui.choose({ title, about, items: [{ value: "later", label: "Later" }, { value: "yes", label: yes }, { value: "no", label: no }] });
  if (reply === "yes" || reply === "no") await answer(reply === "yes");
}
