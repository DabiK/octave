import { AgentRunError } from "./agent-run.ts";
import type { ReplObserver } from "./repl-tool.ts";

export type TeamMember = { id: string; name: string; status: string; brief: string | null };
export type TeamMessage = { seq: number; from: string; to: string; text: string; receivedAt: string };
export type TeamNotice = { kind: "arrival" | "reminder" | "finish"; pending: number; oldestAt: string; latestAt: string };
type Unread = { ids: Set<number>; callsUntilReminder: number | null; finishing: boolean; announced: number };
export const DEFAULT_TEAM_REMINDER_EVERY = 5;
const MAX_MESSAGES_PER_SENDER = 16;
const MAX_MESSAGES_PER_READ = 16;

function boundedText(value: unknown, limit: number, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new AgentRunError(`${field}: expected 1 to ${limit} characters of text.`);
  }
  return value.trim();
}

export function teamBrief(value: unknown): string | undefined {
  return value === undefined ? undefined : boundedText(value, 512, "team_brief");
}

/** This mailbox's lifetime is a turn. Membership and caller identity come from AgentSession. */
export class TeamMailbox {
  private messages: TeamMessage[] = [];
  private progress = new Map<string, string>();
  private sent = new Map<string, number>();
  private unread = new Map<string, Unread>();
  private finishDeferred = new Set<string>();

  private readonly remindEvery: number;
  private readonly observe?: ReplObserver;

  constructor(remindEvery = DEFAULT_TEAM_REMINDER_EVERY, observe?: ReplObserver) {
    if (!Number.isSafeInteger(remindEvery) || remindEvery < 0) throw new AgentRunError("teamReminderEvery: expected a nonnegative integer.");
    this.remindEvery = remindEvery;
    this.observe = observe;
  }

  clear(): void {
    this.messages = [];
    this.progress.clear();
    this.sent.clear();
    this.unread.clear();
    this.finishDeferred.clear();
  }

  /** Messages et progressions du tour, en lecture seule, sans rien marquer comme lu. */
  overview(): { messages: TeamMessage[]; progress: Record<string, string> } {
    return { messages: this.messages.map(message => ({ ...message })), progress: Object.fromEntries(this.progress) };
  }

  notice(actor: string): TeamNotice | undefined {
    const batch = this.unread.get(actor);
    if (!batch || this.remindEvery === 0) return undefined;
    const remaining = batch.callsUntilReminder;
    if (remaining !== null && remaining > 1 && !batch.finishing) {
      batch.callsUntilReminder = remaining - 1;
      return undefined;
    }
    const kind = batch.finishing ? "finish" : remaining === null ? "arrival" : "reminder";
    batch.callsUntilReminder = this.remindEvery;
    batch.finishing = false;
    const ids = [...batch.ids];
    batch.announced = ids.at(-1)!;
    return { kind, pending: ids.length, oldestAt: this.messages[ids[0]! - 1]!.receivedAt,
      latestAt: this.messages[ids[ids.length - 1]! - 1]!.receivedAt };
  }

  /** Un message non lu est arrivé depuis le dernier avis : l'agent qui attend est rappelé, et son prochain appel l'annonce. */
  recall(actor: string): boolean {
    const batch = this.unread.get(actor);
    if (!batch || this.remindEvery === 0 || [...batch.ids].at(-1)! <= batch.announced) return false;
    batch.callsUntilReminder = null;
    return true;
  }

  deferFinish(actor: string): number {
    const batch = this.unread.get(actor);
    if (!batch || this.remindEvery === 0 || this.finishDeferred.has(actor)) return 0;
    this.finishDeferred.add(actor);
    batch.finishing = true;
    return batch.ids.size;
  }

  private trace(event: Parameters<ReplObserver>[0]): void {
    try { this.observe?.(event); } catch { /* L'observation ne change pas la remise des messages. */ }
  }

  handle(actor: string, peers: TeamMember[], canReport: boolean, data: Record<string, unknown>) {
    switch (data.type) {
      case "team.roster":
        return peers.map(peer => ({ ...peer, progress: this.progress.get(peer.id) ?? null }));
      case "team.report": {
        if (!canReport) throw new AgentRunError("No visible mission for this agent.");
        this.progress.set(actor, boundedText(data.text, 512, "Progress"));
        return null;
      }
      case "team.send": {
        if (Object.keys(data).some(key => !["type", "to", "text", "detached"].includes(key))) throw new AgentRunError("team.send accepts only to and text.");
        const peer = peers.find(member => member.id === data.to && member.status === "running");
        if (!peer) throw new AgentRunError("Recipient unavailable or outside the team.");
        const count = this.sent.get(actor) ?? 0;
        if (count >= MAX_MESSAGES_PER_SENDER) throw new AgentRunError("Per-agent message limit reached for this turn.");
        const text = boundedText(data.text, 1024, "Message");
        const message = { seq: this.messages.length + 1, from: actor, to: peer.id, text, receivedAt: new Date().toISOString() };
        this.messages.push(message);
        this.sent.set(actor, count + 1);
        const batch = this.unread.get(peer.id) ?? { ids: new Set<number>(), callsUntilReminder: null, finishing: false, announced: 0 };
        batch.ids.add(message.seq);
        this.unread.set(peer.id, batch);
        this.trace({ type: "team_message_sent", agentId: actor, seq: message.seq, from: actor, to: peer.id, message: text });
        return { seq: message.seq };
      }
      case "team.messages": {
        const after = data.after ?? 0;
        if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) throw new AgentRunError("Invalid message cursor.");
        if (data.unread !== undefined && typeof data.unread !== "boolean") throw new AgentRunError("unread must be a boolean.");
        if (data.peer !== undefined && data.peer !== null && !peers.some(member => member.id === data.peer)) throw new AgentRunError("Unknown agent or agent outside the team.");
        const batch = this.unread.get(actor);
        const page = this.messages.filter(message => {
          if (message.seq <= after || (data.unread === true && !batch?.ids.has(message.seq))) return false;
          const other = message.from === actor ? message.to : message.to === actor ? message.from : undefined;
          return other !== undefined && (data.peer == null || other === data.peer);
        }).slice(0, MAX_MESSAGES_PER_READ);
        if (batch) {
          for (const message of page) batch.ids.delete(message.seq);
          if (!batch.ids.size) this.unread.delete(actor);
        }
        for (const { seq } of page) this.trace({ type: "team_message_delivered", agentId: actor, seq, to: actor });
        return page.map(message => ({ ...message }));
      }
      default: throw new AgentRunError("Unknown team operation.");
    }
  }
}
