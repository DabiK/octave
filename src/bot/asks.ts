import type { BotDetail, BotRequest } from "../../gui/bot-contract.ts";
import type { BotAsk } from "../connectors/commands.ts";

/** Preuves montrées avant de confirmer un objectif, les plus récentes. */
const EVIDENCE = 10;
const OUTSIDE = "Written during a turn that read text from outside. Check it before you accept.";
/** Une demande du bot, et la réponse à donner au service. `brief` : son texte sur une ligne, sans l'avertissement. */
export interface Ask extends BotAsk { brief: string; reply(yes: boolean): Extract<BotRequest, { action: "decide" | "fact" | "goal-status" }> }

/** Tout ce qui attend un oui ou un non, dans les mêmes mots pour le terminal et pour les messageries. */
export function asksOf({ id: bot, outbox, proposals, goals }: Pick<BotDetail, "id" | "outbox" | "proposals" | "goals">): Ask[] {
  const about = (text: string, outside?: boolean) => ({ about: outside ? `${OUTSIDE}\n\n${text}` : text, brief: text.replace(/\s+/g, " ").slice(0, 120) });
  return [
    ...outbox.map((item): Ask => ({ id: item.id, label: `Send to ${item.channel}`, title: `Send this to ${item.channel}?`, ...about(item.text, item.fromOutside), yes: "Send", no: "Reject",
      reply: approve => ({ action: "decide", bot, id: item.id, approve }) })),
    ...proposals.map((fact): Ask => ({ id: fact.id, label: "Always remember", title: "Keep this in every conversation?", ...about(fact.text, fact.trust === "external"), yes: "Keep", no: "Decline",
      reply: accept => ({ action: "fact", bot, id: fact.id, do: accept ? "accept" : "decline" }) })),
    ...goals.filter(goal => goal.status === "proposed" || goal.status === "claimed").map((goal): Ask => {
      const proposed = goal.status === "proposed", proofs = proposed ? [] : goal.log.filter(item => item.kind === "evidence").map(item => `Evidence${item.fromOutside ? ", from outside" : ""}: ${item.text}${item.source ? ` (${item.source})` : ""}`),
        evidence = proofs.length > EVIDENCE ? [...proofs.slice(0, EVIDENCE), `${proofs.length - EVIDENCE} earlier pieces of evidence are not shown here.`] : proofs;
      return { id: goal.id, stage: goal.status, label: proposed ? "New goal" : "Goal finished", title: proposed ? "Start this goal?" : "Is this goal finished?", yes: proposed ? "Start it" : "It is finished", no: proposed ? "Decline" : "Not yet",
        ...about([goal.title, ...(goal.why ? [`Why: ${goal.why}`] : []), `Done when: ${goal.doneWhen}`, ...(goal.deadline ? [`Deadline: ${goal.deadline}`] : []), ...(goal.limits ? [`Limits: ${goal.limits}`] : []), `Review: ${goal.review}, up to ${goal.budget} paid turn${goal.budget === 1 ? "" : "s"} in between`, ...evidence].join("\n"), goal.fromOutside),
        reply: accept => ({ action: "goal-status", bot, id: goal.id, do: accept ? "accept" : "decline" }) };
    }),
  ];
}
