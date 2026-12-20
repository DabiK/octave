import { AgentRunError } from "./agent-run.ts";

type Question = { type: "question"; id: string; text: string; options: string[] };
export type UserEvent = Question | { type: "notification"; text: string } | { type: "answered" | "expired"; id: string };

export function renderUserEvent(event: UserEvent): string {
  switch (event.type) {
    case "notification": return "Principal · " + event.text;
    case "question": return [`Question ${event.id} · ${event.text}`,
      ...event.options.map((option, index) => `${index + 1}. ${option}`),
      `/answer ${event.id} ${event.options.length ? "<numéro ou texte>" : "<texte>"}`].join("\n");
    case "answered": return `Réponse transmise · ${event.id}`;
    case "expired": return `Question expirée · ${event.id}`;
  }
}

export function parseAnswer(command: string) {
  const parts = /^\/answer\s+(q\d+)\s+([\s\S]+)$/.exec(command.trim());
  if (!parts) throw new AgentRunError("Usage : /answer q1 texte ou numéro de l’option");
  return { question: parts[1]!, text: parts[2]! };
}

function text(value: unknown, max = 4096): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new AgentRunError(`Texte non vide de ${max} caractères maximum requis.`);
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
    return `[Réponse utilisateur disponible · ${ids} · consulter q.answer sur la poignée correspondante]`;
  }

  private get(id: unknown) {
    const entry = typeof id === "string" && this.entries.get(id);
    if (!entry) throw new AgentRunError("Question inconnue ou expirée.");
    return entry;
  }

  answer(id: string, value: string) {
    const entry = this.get(id);
    if (entry.answer !== undefined) throw new AgentRunError("Cette question a déjà reçu une réponse.");
    const input = text(value);
    const option = /^[1-9]\d*$/.test(input) ? entry.question.options[Number(input) - 1] : undefined;
    entry.answer = option ?? input;
    if (!entry.waiters.size) this.unread.add(id);
    for (const finish of entry.waiters) finish(entry.answer);
    this.emit?.({ type: "answered", id });
  }

  clear() {
    for (const { question, answer, waiters } of this.entries.values()) {
      for (const finish of waiters) finish();
      if (answer === undefined) this.emit?.({ type: "expired", id: question.id });
    }
    this.entries.clear();
    this.unread.clear();
  }

  handle(data: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.emit) throw new AgentRunError("Aucune interface utilisateur connectée.");
    if (data.type === "user.notify") {
      this.emit({ type: "notification", text: text(data.text) });
      return true;
    }
    if (!this.interactive) throw new AgentRunError("user.ask nécessite une interface interactive.");
    if (data.type === "user.ask") {
      if (!Array.isArray(data.options) || data.options.length > 12) throw new AgentRunError("Liste de 12 options maximum requise.");
      const options = data.options.map(option => text(option, 512));
      const question: Question = { type: "question", text: text(data.text), options, id: "q" + ++this.next };
      this.entries.set(question.id, { question, waiters: new Set() });
      this.emit(question);
      return question.id;
    }
    const entry = this.get(data.id);
    if (data.type === "user.read" || data.type === "user.wait") this.unread.delete(entry.question.id);
    if (data.type === "user.read") return entry.answer ?? null;
    if (data.type !== "user.wait") throw new AgentRunError("Opération utilisateur inconnue.");
    if (entry.answer !== undefined) return entry.answer;
    return new Promise<string>((resolve, reject) => {
      const abort = () => finish();
      const finish = (value?: string) => {
        signal.removeEventListener("abort", abort);
        entry.waiters.delete(finish);
        if (value === undefined) reject(new AgentRunError("Attente utilisateur interrompue."));
        else resolve(value);
      };
      entry.waiters.add(finish);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}
