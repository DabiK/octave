import { useState } from "preact/hooks";
import { Refusal } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import type { BotAct } from "../../hooks/use-bots.ts";
import { plural } from "../../lib/format.ts";
import type { Bot, BotGoal } from "../../protocol/bots.ts";
import { memoryMap } from "../../particles/memory.ts";
import { particles } from "../../particles/particles.ts";
import type { Desk } from "./desk.ts";

export type DecisionKind = "activity" | "memory" | "goals";
interface Decision { id: string; tab: DecisionKind; kind: string; text: string; /** Ce qu'il faut savoir avant de répondre. */ note?: string; yes: string; no: string; done: [string, string]; run(act: BotAct, yes: boolean): Promise<unknown> }

/** Un texte venu de l'extérieur a pu dicter cette proposition. */
export const OUTSIDE = "Proposed after the bot read an outside message. Check it before you accept.";
const WRITTEN = "Written after the bot read an outside message. Check it before you agree.";

/** Un objectif arrêté faute de preuve attend la personne : le service ne lui prévoit plus de revue. */
export const stuck = (goal: BotGoal) => goal.status === "waiting" && !goal.nextReviewAt;

/** Tout ce qui attend la personne, dans l'ordre où cela presse. Le service en donne le nombre dans `waiting`. */
export function decisionsOf(bot: Bot): Decision[] {
  const goal = (item: BotGoal, kind: string, yes: string, no: string, done: [string, string], actions: ["accept" | "resume", "decline" | "drop"]): Decision =>
    ({ id: item.id, tab: "goals", kind, text: item.title, yes, no, done, run: (act, agreed) => act.run(item.id, { action: "goal-status", bot: bot.id, id: item.id, do: actions[agreed ? 0 : 1] }) });
  return [
    ...bot.outbox.map((item): Decision => ({ id: item.id, tab: "activity", kind: `Message to send, to ${item.channel}`, text: item.text, ...(item.fromOutside ? { note: WRITTEN } : {}), yes: "Send", no: "Reject",
      done: [`Sending it to ${item.channel}.`, "Rejected. Nothing left."], run: (act, approve) => act.run(item.id, { action: "decide", bot: bot.id, id: item.id, approve }) })),
    ...bot.proposals.map((fact): Decision => ({ id: fact.id, tab: "memory", kind: "To keep always in mind", text: fact.text, ...(fact.trust === "external" ? { note: OUTSIDE } : {}), yes: "Keep", no: "No",
      done: ["Always in mind from now on.", "Left as an ordinary memory."], run: (act, agreed) => act.run(fact.id, { action: "fact", bot: bot.id, id: fact.id, do: agreed ? "accept" : "decline" }) })),
    ...bot.goals.flatMap(item => item.status === "claimed" ? [goal(item, "Goal it says is done", "Confirm", "Not yet", ["Confirmed. The goal is closed.", "Back to work. It will look for more evidence."], ["accept", "decline"])].map(row => item.fromOutside ? { ...row, note: WRITTEN } : row)
      : item.status === "proposed" ? [goal(item, "Goal it proposes", "Accept", "Decline", ["Accepted. It starts from here.", "Declined."], ["accept", "decline"])].map(row => item.fromOutside ? { ...row, note: OUTSIDE } : row)
      : stuck(item) ? [goal(item, "Goal that is stuck", "Keep going", "Drop", ["It tries again.", "Dropped."], ["resume", "drop"])] : []),
  ];
}

export function Decisions({ desk, only, limit = 3 }: { desk: Desk; only?: DecisionKind; limit?: number }) {
  const { bot } = desk;
  const act = useBotAct(desk.bots, `${desk.bot.id}/decisions`);
  const [settled, setSettled] = useState<string>();
  const [whole, setWhole] = useState(false);
  const all = decisionsOf(bot).filter(item => !only || item.tab === only);
  const shown = whole ? all : all.slice(0, limit);
  const settle = async (item: Decision, yes: boolean, button: Element) => {
    const from = button.getBoundingClientRect(), dot = item.tab === "memory" && yes ? memoryMap.at(item.id) : undefined;
    if (dot) particles.carry(from, { x: dot.x - 6, y: dot.y - 6, width: 12, height: 12 }, 26);
    if (await item.run(act, yes) === undefined) return;
    setSettled(item.done[yes ? 0 : 1]);
    if (item.tab === "memory") memoryMap.ring(item.id);
  };
  if (!all.length && !settled) return null;
  return (
    <section class="asks" aria-label="Waiting for you">
      {settled && <p class="settled" role="status">{settled}</p>}
      <Refusal act={act} />
      {all.length > 0 && <ul>
        {shown.map(item => (
          <li class="ask" key={item.id} data-dot={item.tab === "memory" ? item.id : undefined}
            onPointerEnter={() => { if (item.tab === "memory") memoryMap.hover(item.id); }} onPointerLeave={() => memoryMap.hover()}>
            <div><div class="ask-kind">{item.kind}</div><div class="ask-text">{item.text}</div>{item.note && <div class="sub">{item.note}</div>}</div>
            <div class="ask-actions" role="group" aria-label={item.text}>
              <button type="button" class="btn yes" disabled={act.busy !== undefined} onClick={event => void settle(item, true, event.currentTarget)}>{item.yes}</button>
              <button type="button" class="btn" disabled={act.busy !== undefined} onClick={event => void settle(item, false, event.currentTarget)}>{item.no}</button>
            </div>
          </li>
        ))}
      </ul>}
      {all.length > shown.length && <button type="button" class="link asks-more" onClick={() => setWhole(true)}>{plural(all.length - shown.length, "more decision")}</button>}
    </section>
  );
}
