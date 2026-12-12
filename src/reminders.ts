import { randomUUID } from "node:crypto";
import { AgentRunError } from "./agent-run.ts";

type Trigger =
  | { kind: "finish" }
  | { kind: "calls"; at: number }
  | { kind: "minutes"; at: number; interval: number; remaining: number }
  | { kind: "change"; space: string; lot?: string; version: number };
type RecordEntry = { id: string; message: string; trigger: Trigger };
type Revision = (space: string, lot?: string) => number | undefined;
const fail = (message: string): never => { throw new AgentRunError(message); };
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

/** Une file par agent et par demande. Aucun minuteur, aucune exécution Python. */
export class Reminders {
  private entries = new Map<string, RecordEntry>();
  private calls = 0;
  private finishing = false;
  private reviewing = false;
  private readonly now: () => number;
  private readonly revision: Revision;

  constructor(revision: Revision, now = Date.now) {
    this.revision = revision;
    this.now = now;
  }

  clear() {
    this.entries.clear();
    this.calls = 0;
    this.finishing = false;
    this.reviewing = false;
  }

  handle(data: Record<string, unknown>, cell?: string) {
    if (!cell || data.cell !== cell) return fail("Rappel réservé à la cellule active.");
    if (data.type === "reminder.list") return Array.from(this.entries.values(), entry => {
      const t = entry.trigger;
      const due = t.kind === "minutes" ? { minutes: Math.max(0, t.at - this.now()) / 60000, remaining: t.remaining }
        : t.kind === "calls" ? { calls: t.at - this.calls } : t.kind === "change" ? { space: t.space, lot: t.lot } : {};
      return { id: entry.id, message: entry.message, kind: t.kind, ...due };
    });
    if (data.type === "reminder.cancel") return typeof data.id === "string" && this.entries.delete(data.id);
    if (this.entries.size >= 16) return fail("Au plus 16 rappels en attente par agent.");
    if (typeof data.message !== "string" || !data.message.trim() || data.message.length > 512)
      return fail("Rappel de 1 à 512 caractères requis.");
    const trigger = this.trigger(data);
    const id = randomUUID();
    this.entries.set(id, { id, message: data.message.trim(), trigger });
    return id;
  }

  private trigger(data: Record<string, unknown>): Trigger {
    const { type, minutes, calls, space, lot } = data;
    if (type === "reminder.before") {
      if (data.event !== "finish" || this.finishing) return fail("Seule la première remise du tour peut être différée.");
      return { kind: "finish" };
    }
    if (type === "reminder.on_change") {
      if (typeof space !== "string" || (lot != null && typeof lot !== "string")) return fail("Espace ou lot invalide.");
      const version = this.revision(space, lot ?? undefined);
      if (version === undefined) return fail("Espace ou lot indisponible. Vérifier les droits et le nom du lot.");
      return { kind: "change", space, lot: lot ?? undefined, version };
    }
    if (type !== "reminder.after" && type !== "reminder.every") return fail("Opération de rappel inconnue.");
    if (calls != null) {
      if (type !== "reminder.after" || minutes != null || !positive(calls) || !Number.isSafeInteger(this.calls + calls))
        return fail("Choisir un nombre entier positif d’appels ou un délai en minutes.");
      return { kind: "calls", at: this.calls + calls };
    }
    const remaining = type === "reminder.every" ? data.count : 1;
    const interval = typeof minutes === "number" ? Math.round(minutes * 60000) : 0;
    const now = this.now();
    if (!positive(remaining) || !positive(interval) || !Number.isSafeInteger(now + interval * remaining))
      return fail("Délai positif en minutes (au moins 1 ms) et nombre entier positif requis.");
    return { kind: "minutes", at: now + interval, interval, remaining };
  }

  get reviewPending() { return this.reviewing; }
  get reviewRequested() { return this.finishing; }

  /** La boîte et les rappels personnels partagent un seul report. */
  deferFinish(team: boolean): boolean {
    if (this.finishing) return this.reviewing;
    const personal = [...this.entries.values()].some(entry => entry.trigger.kind === "finish");
    if (team || personal) this.finishing = this.reviewing = true;
    return personal;
  }

  /** Uniquement aux frontières d’inférence de cet agent, jamais pour une synthèse. */
  notice() {
    this.reviewing = false;
    this.calls++;
    const now = this.now();
    const due: { kind: Trigger["kind"]; message: string; occurrences: number }[] = [];
    for (const { id, message, trigger: t } of this.entries.values()) {
      if (t.kind === "finish" && !this.finishing || t.kind === "calls" && t.at > this.calls) continue;
      if (t.kind === "change") {
        const version = this.revision(t.space, t.lot);
        if (version === undefined) { this.entries.delete(id); continue; }
        if (version === t.version) continue;
      }
      let occurrences = 1;
      if (t.kind === "minutes") {
        if (t.at > now) continue;
        occurrences = Math.min(t.remaining, 1 + Math.floor((now - t.at) / t.interval));
        t.at += occurrences * t.interval;
        t.remaining -= occurrences;
      }
      due.push({ kind: t.kind, message, occurrences });
      if (t.kind !== "minutes" || !t.remaining) this.entries.delete(id);
    }
    if (due.length) return {
      text: "[Rappels personnels du tour, à confronter à la consigne actuelle] " + JSON.stringify(due),
      kinds: due.map(r => r.kind),
    };
  }
}

export const REMINDER_API = `Rappels facultatifs pour toi seul, effacés en fin de demande. id = await reminder.after(calls=3, message='…') ou minutes=10. await reminder.every(minutes=15,count=4,message='…'). await reminder.on_change('espace',message='…',lot=None). Avis passifs au prochain appel, sans réveil. await reminder.before('finish',message='…') demande explicitement un seul report de remise (texte ou task.finish) si le budget le permet. await reminder.list() et await reminder.cancel(id).`;
