import { AgentRunError } from "./agent-run.ts";
import { addCommand } from "./plugins/paste.ts";
import { pluginQuestion, type PluginProposal } from "./plugins/proposal.ts";

/** `plugin` : l'agent propose ce serveur. Un client qui ne le connaît pas montre le texte et les options comme une question ordinaire. */
type Question = { type: "question"; id: string; text: string; options: string[]; plugin?: PluginProposal };
export type UserEvent = Question | { type: "notification"; text: string } | { type: "answered" | "expired"; id: string };

/** Un terminal n'ajoute pas un plugin lui-même : il donne la commande que la personne lance à côté. */
export const questionText = ({ text, plugin }: Question) => plugin ? `${text}\nTo connect it, run this in another terminal:\n${addCommand(plugin.server)}` : text;

export function renderUserEvent(event: UserEvent): string {
  switch (event.type) {
    case "notification": return "Main agent · " + event.text;
    case "question": return [`Question ${event.id} · ${questionText(event)}`,
      ...event.options.map((option, index) => `${index + 1}. ${option}`),
      `/answer ${event.id} ${event.options.length ? "<number or text>" : "<text>"}`].join("\n");
    case "answered": return `Answer sent · ${event.id}`;
    case "expired": return `Question expired · ${event.id}`;
  }
}

export function parseAnswer(command: string) {
  const parts = /^\/answer\s+(q\d+)\s+([\s\S]+)$/.exec(command.trim());
  if (!parts) throw new AgentRunError("Usage: /answer q1 text or option number");
  return { question: parts[1]!, text: parts[2]! };
}

/** Longueur maximale d'une question, d'une réponse ou d'une notification. */
export const ANSWER_CHARS = 4096;
function text(value: unknown, max = ANSWER_CHARS): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new AgentRunError(`Expected nonempty text of up to ${max} characters.`);
  return value.trim();
}

interface Entry {
  question: Question;
  answer?: string;
  waiters: Set<(answer?: string) => void>;
}

/** Canal éphémère du principal. Seuls les identifiants transitent dans les avis modèle. */
export class UserChannel {
  private next = 0;
  private readonly entries = new Map<string, Entry>();
  private emit?: (event: UserEvent) => void;
  private interactive = false;
  private readonly unread = new Set<string>();
  private readonly onUnread?: () => void;
  constructor(onUnread?: () => void) { this.onUnread = onUnread; }

  get mode(): "interactive" | "notify" | undefined { return !this.emit ? undefined : this.interactive ? "interactive" : "notify"; }

  get hasUnread() { return this.unread.size > 0; }

  connect(emit: (event: UserEvent) => void, interactive: boolean) {
    this.emit = emit;
    this.interactive = interactive;
  }

  pending(): Question[] {
    return [...this.entries.values()].filter(entry => entry.answer === undefined).map(entry => entry.question);
  }

  notice(): string | undefined {
    if (!this.hasUnread) return;
    const ids = [...this.unread].join(", ");
    this.unread.clear();
    return `[User answer available · ${ids} · check q.answer on the corresponding handle]`;
  }

  private get(id: unknown) {
    const entry = typeof id === "string" && this.entries.get(id);
    if (!entry) throw new AgentRunError("Unknown or expired question.");
    return entry;
  }

  answer(id: string, value: string) {
    const entry = this.get(id);
    if (entry.answer !== undefined) throw new AgentRunError("This question has already been answered.");
    const input = text(value);
    const option = /^[1-9]\d*$/.test(input) ? entry.question.options[Number(input) - 1] : undefined;
    entry.answer = option ?? input;
    if (!entry.waiters.size) this.unread.add(id);
    for (const finish of entry.waiters) finish(entry.answer);
    this.emit?.({ type: "answered", id });
    if (this.hasUnread) this.onUnread?.();
  }

  clear() {
    for (const { question, answer, waiters } of this.entries.values()) {
      for (const finish of waiters) finish();
      if (answer === undefined) this.emit?.({ type: "expired", id: question.id });
    }
    this.entries.clear();
    this.unread.clear();
  }

  private open(asked: Omit<Question, "type" | "id">): string {
    const question: Question = { type: "question", ...asked, id: "q" + ++this.next };
    this.entries.set(question.id, { question, waiters: new Set() });
    this.emit!(question);
    return question.id;
  }

  /** Une question dont la réponse vient de la page, une fois le serveur ajouté par la personne. */
  propose(server: unknown, reason: unknown): string {
    if (!this.emit || !this.interactive) throw new AgentRunError("No one can answer here. Tell the person what to add in Plugins.");
    return this.open(pluginQuestion(server, reason));
  }

  handle(data: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.emit) throw new AgentRunError("No user interface connected.");
    if (data.type === "user.notify") {
      this.emit({ type: "notification", text: text(data.text) });
      return true;
    }
    if (!this.interactive) throw new AgentRunError("user.ask requires an interactive interface.");
    if (data.type === "user.ask") {
      if (!Array.isArray(data.options) || data.options.length > 12) throw new AgentRunError("Expected a list of up to 12 options.");
      const options = data.options.map(option => text(option, 512));
      return this.open({ text: text(data.text), options });
    }
    const entry = this.get(data.id);
    if (data.type === "user.read" || data.type === "user.wait") this.unread.delete(entry.question.id);
    if (data.type === "user.read") return entry.answer ?? null;
    if (data.type !== "user.wait") throw new AgentRunError("Unknown user operation.");
    if (entry.answer !== undefined) return entry.answer;
    return new Promise<string>((resolve, reject) => {
      const abort = () => finish();
      const finish = (value?: string) => {
        signal.removeEventListener("abort", abort);
        entry.waiters.delete(finish);
        if (value === undefined) reject(new AgentRunError("Wait for user interrupted."));
        else resolve(value);
      };
      entry.waiters.add(finish);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}
