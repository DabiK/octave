import { AgentRunError } from "./agent-run.ts";

export type TeamMember = { id: string; name: string; status: string; brief: string | null };
export type TeamMessage = { seq: number; from: string; to: string; text: string };
const MAX_MESSAGES_PER_SENDER = 16;
const MAX_MESSAGES_PER_READ = 16;

function boundedText(value: unknown, limit: number, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new AgentRunError(`${field} : texte de 1 à ${limit} caractères requis.`);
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

  clear(): void {
    this.messages = [];
    this.progress.clear();
    this.sent.clear();
  }

  handle(actor: string, peers: TeamMember[], canReport: boolean, data: Record<string, unknown>) {
    switch (data.type) {
      case "team.roster":
        return peers.map(peer => ({ ...peer, progress: this.progress.get(peer.id) ?? null }));
      case "team.report": {
        if (!canReport) throw new AgentRunError("Aucune mission visible pour cet agent.");
        this.progress.set(actor, boundedText(data.text, 512, "Progression"));
        return null;
      }
      case "team.send": {
        if (Object.keys(data).some(key => !["type", "to", "text"].includes(key))) throw new AgentRunError("team.send : seuls to et text sont acceptés.");
        const peer = peers.find(member => member.id === data.to && member.status === "running");
        if (!peer) throw new AgentRunError("Destinataire indisponible ou hors équipe.");
        const count = this.sent.get(actor) ?? 0;
        if (count >= MAX_MESSAGES_PER_SENDER) throw new AgentRunError("Limite de messages par agent atteinte pour ce tour.");
        const text = boundedText(data.text, 1024, "Message");
        const message = { seq: this.messages.length + 1, from: actor, to: peer.id, text };
        this.messages.push(message);
        this.sent.set(actor, count + 1);
        return { seq: message.seq };
      }
      case "team.messages": {
        const after = data.after ?? 0;
        if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) throw new AgentRunError("Curseur de messages invalide.");
        if (data.peer !== undefined && data.peer !== null && !peers.some(member => member.id === data.peer)) throw new AgentRunError("Agent inconnu ou hors équipe.");
        return this.messages.filter(message => {
          if (message.seq <= after) return false;
          const other = message.from === actor ? message.to : message.to === actor ? message.from : undefined;
          return other !== undefined && (data.peer == null || other === data.peer);
        }).slice(0, MAX_MESSAGES_PER_READ).map(message => ({ ...message }));
      }
      default: throw new AgentRunError("Opération team inconnue.");
    }
  }
}
