import { useState } from "preact/hooks";
import { Refusal, Say } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import { folderName, plural } from "../../lib/format.ts";
import { brief, moment } from "../../lib/when.ts";
import type { BotSession } from "../../protocol/bots.ts";
import type { Desk } from "./desk.ts";

const STATUS: Record<BotSession["status"], string> = { starting: "Starting", working: "Working", asking: "Asks a question", done: "Finished", failed: "Not finished", stopped: "Stopped" };
const busy = ({ status }: BotSession) => status === "starting" || status === "working" || status === "asking";
/** Ce qu'il y a de plus utile à lire sur sa ligne : ce qu'elle attend, ce qui l'a arrêtée, ou sa réponse. */
const says = ({ question, problem, reply }: BotSession) => question ?? problem ?? reply;

/** Sessions que le bot a lancées. Elles s'ouvrent comme les autres : la personne peut y lire, y parler et les arrêter. */
export function Sessions({ desk }: { desk: Desk }) {
  const { bot, bots, zone, now, openSession } = desk, { sessions } = bot, open = sessions.filter(busy).length;
  const act = useBotAct(bots, `${bot.id}/sessions`), [opening, setOpening] = useState<string>();
  const show = async (id: string) => { setOpening(id); try { await openSession(id); } finally { setOpening(undefined); } };
  return (
    <div class="bot-page single">
      <Say first={open ? `${plural(open, "session")} at work.` : "No session at work."} second={`${bot.name} is told when one finishes or asks something.`} />
      <Refusal act={act} />
      {!sessions.length ? <p class="bot-none">{bot.settings.sessions ? `${bot.name} opens a session for work that takes long. You will find it here and in your list of sessions.` : `You turned this off in Settings. ${bot.name} does the work itself.`}</p>
        : <ul class="lines" aria-label="Sessions">{sessions.map(item => (
          <li key={item.id} class="session-row">
            <div>
              {item.sessionId ? <button type="button" class="session-title" aria-label={`Open: ${item.title}`} onClick={() => void show(item.sessionId!)}>{opening === item.sessionId ? "Opening…" : item.title}</button> : <b>{item.title}</b>}
              <span class="sub" title={item.folder}>{folderName(item.folder)}{item.fromOutside && ". Written after an outside event"}</span>
              {says(item) && <div class="muted said">{says(item)}</div>}
            </div>
            {busy(item) ? <button type="button" class="link" aria-label={`Stop: ${item.title}`} disabled={act.busy !== undefined} onClick={() => void act.run("stop", { action: "session-stop", bot: bot.id, id: item.id })}>Stop</button> : <span />}
            <span><span class={item.status === "failed" ? "bad-text" : item.status === "asking" ? "warn-text" : ""}>{STATUS[item.status]}</span><time dateTime={item.changedAt} title={moment(item.changedAt, now, zone)}>{brief(item.changedAt, now, zone)}</time></span>
          </li>
        ))}</ul>}
    </div>
  );
}
