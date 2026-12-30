import { useState } from "preact/hooks";
import { Heading, Pending, Refusal, Say } from "../../components/bots/parts.tsx";
import { useBotAct, useBotData } from "../../hooks/use-bots.ts";
import { plural } from "../../lib/format.ts";
import { brief, moment } from "../../lib/when.ts";
import type { BotActivity, BotNotification } from "../../protocol/bots.ts";
import { Decisions } from "./Decisions.tsx";
import type { Desk } from "./desk.ts";

const IN: Record<Extract<BotActivity, { type: "in" }>["status"], string> = { waiting: "In line", working: "Working on it", answered: "Answered", failed: "Not answered" };
const OUT: Record<Extract<BotActivity, { type: "out" }>["status"], string> = { waiting: "Waiting for you", sending: "Sending", sent: "Sent", rejected: "Rejected", failed: "Not sent", unknown: "Not sure it left" };
const status = (item: BotActivity) => item.type === "in" ? IN[item.status] : item.status === "waiting" && item.decidedAt ? "Leaving soon" : OUT[item.status];
const tone = (item: BotActivity) => item.status === "failed" || item.status === "unknown" ? "bad-text" : item.type === "out" && item.status === "waiting" && !item.decidedAt ? "warn-text" : "";

export function Activity({ desk }: { desk: Desk }) {
  const { bot, bots, go, talk, zone, now } = desk;
  const act = useBotAct(bots, `${bot.id}/activity`);
  const [notes, setNotes] = useState(1);
  const [flows, setFlows] = useState(1);
  /** Relit autant de pages que la vue en montre : une ligne qui change d'état change sur place. */
  const read = async <T extends { id: string }>(pages: number, load: (before?: string) => Promise<{ items: T[]; more: boolean }>) => {
    const items: T[] = [];
    let more = true;
    for (let page = 0; page < pages && more; page++) { const reply = await load(items.at(-1)?.id); items.push(...reply.items); more = reply.more && reply.items.length > 0; }
    return { items, more };
  };
  const notices = useBotData(bots, `${bot.id}/${notes}`, () => read(notes, before => bots.call({ action: "notifications", bot: bot.id, ...(before ? { before } : {}) })));
  const flow = useBotData(bots, `${bot.id}/${flows}`, () => read(flows, before => bots.call({ action: "activity", bot: bot.id, ...(before ? { before } : {}) })));
  const waiting = bot.outbox.length, ask = bot.settings.outbox === "ask";
  const open = async ({ id, read: seen, target }: BotNotification) => {
    if (!seen) await act.run("read", { action: "read", bot: bot.id, ids: [id] });
    if (!target) return;
    if (target.view === "conversation") talk();
    else if (target.view !== "activity") go({ view: target.view, ...(target.id ? { item: target.id } : {}) });
  };
  return (
    <div class="bot-page single">
      <Say first={waiting ? `${plural(waiting, "message")} to approve.` : "Nothing to approve."} second={ask ? "Nothing leaves without your word." : "Messages leave on their own."}><Decisions desk={desk} only="activity" /></Say>
      <Heading title="Notifications">{bot.unread > 0 && <><span class="sub">{bot.unread} unread</span><button type="button" class="link" disabled={act.busy !== undefined} onClick={() => void act.run("read", { action: "read", bot: bot.id })}>Mark all as read</button></>}</Heading>
      <Refusal act={act} />
      {!notices.data ? <Pending error={notices.error} onRetry={notices.again} /> : !notices.data.items.length ? <p class="bot-none">{bot.name} has nothing to tell you yet.</p>
        : <ul class="lines" aria-label="Notifications">{notices.data.items.map(item => (
          <li key={item.id} class={`notice-row ${item.read ? "" : "new"}`}>
            <i aria-hidden="true" />
            <div><b>{item.title}</b>{!item.read && <span class="sr-only"> Unread.</span>}{item.text && <div class="muted">{item.text}</div>}</div>
            {item.target && item.target.view !== "activity" ? <button type="button" class="link" aria-label={`Open: ${item.title}`} onClick={() => void open(item)}>Open</button>
              : !item.read ? <button type="button" class="link" aria-label={`Mark as read: ${item.title}`} onClick={() => void open(item)}>Mark as read</button> : <span />}
            <time class="sub at" dateTime={item.at} title={moment(item.at, now, zone)}>{brief(item.at, now, zone)}</time>
          </li>
        ))}</ul>}
      {notices.data?.more && <button type="button" class="btn bot-more" disabled={notices.stale} onClick={() => setNotes(notes + 1)}>Older notifications</button>}
      <Heading title="In and out" />
      {!flow.data ? <Pending error={flow.error} onRetry={flow.again} /> : !flow.data.items.length ? <p class="bot-none">What wakes it and what it sends shows here.</p>
        : <ul class="lines" aria-label="In and out">{flow.data.items.map(item => (
          <li key={`${item.type}${item.id}`} class="flow">
            <span role="img" aria-label={item.type === "in" ? "Received" : "To send"}>{item.type === "in" ? "→" : "←"}</span>
            <div>{item.text}<span class="sub">{item.type === "in" ? `From ${item.source}` : `To ${item.channel}`}{item.type === "out" && item.error ? `. ${item.error}` : ""}</span></div>
            <span><span class={tone(item)}>{status(item)}</span><time dateTime={item.at} title={moment(item.at, now, zone)}>{brief(item.at, now, zone)}</time></span>
          </li>
        ))}</ul>}
      {flow.data?.more && <button type="button" class="btn bot-more" disabled={flow.stale} onClick={() => setFlows(flows + 1)}>Older activity</button>}
    </div>
  );
}
