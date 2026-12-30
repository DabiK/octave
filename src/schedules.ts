import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Cron } from "croner";
import { AgentRunError } from "./agent-run.ts";
import { parsePolicy } from "./event-inbox.ts";
import type { EventPolicy, InboxEvent } from "./event-inbox.ts";
import { publish } from "./execution-store.ts";
import { privateEntry } from "./private-entry.ts";

export const SCHEDULE_TEXT_CHARS = 4096;
export const MAX_SCHEDULES = 64;
/** Au-delà, le compte des occurrences manquées s'arrête : un an de `* * * * *` bloquerait le moteur plusieurs secondes. */
export const MISSED_LIMIT = 1000;
/** Retard en dessous duquel une occurrence isolée passe pour ponctuelle. */
const LATE_MS = 60_000;
/** Source réservée aux échéances du moteur. */
export const SCHEDULE_SOURCE = "schedule";

export type Schedule = EventPolicy & {
  id: string; text: string; createdAt: string;
  /** Prochaine échéance, en UTC. Passée, elle attend d'être traitée. */
  next: string;
} & ({ at: string } | { cron: string; tz: string });

const fail = (message: string): never => { throw new AgentRunError(message); };
const iso = (time: number | Date) => new Date(time).toISOString();
/** Début commun aux identifiants des occurrences d'une échéance. */
const occurrencePrefix = (id: string) => `${id}:`;
/** Tiré de la première occurrence non traitée : il ne change pas tant que l'échéance n'a pas avancé. */
export const occurrenceId = (schedule: Schedule) => occurrencePrefix(schedule.id) + schedule.next;
/** Vrai si l'événement est une occurrence de cette échéance. */
export const occurrenceOf = (event: InboxEvent, id: string) => event.source === SCHEDULE_SOURCE && event.id.startsWith(occurrencePrefix(id));

/** Cinq champs, sans raccourci ni date : `croner` accepterait aussi les deux. */
export function cron(expression: unknown, tz: unknown): Cron {
  if (typeof expression !== "string" || expression.length > 128 || expression.trim().split(/\s+/).length !== 5)
    return fail("cron must have five fields: minute hour day month weekday, for example '0 9 * * 1-5'.");
  const zone = typeof tz === "string" && tz.length <= 64 ? tz : "";
  try { if (!zone) throw new Error(); new Intl.DateTimeFormat("en", { timeZone: zone }); }
  catch { return fail(`tz must be an IANA time zone such as 'Europe/Paris'. This machine uses '${Intl.DateTimeFormat().resolvedOptions().timeZone}'.`); }
  try {
    // « no-wildcard » : une heure ou une liste d'heures ne se répète pas quand l'horloge recule, comme dans Vixie cron.
    return new Cron(expression.trim(), { timezone: zone, mode: "5-part", fixedTimeRule: "no-wildcard", paused: true });
  } catch (error) { return fail(`Invalid cron expression. ${error instanceof Error ? error.message.replace(/^CronPattern: /, "") : ""}`.trim()); }
}

function parseSchedule(value: unknown): Schedule {
  const row = value as Record<string, unknown> | null;
  const date = (field: unknown) => typeof field === "string" && Number.isFinite(Date.parse(field)) ? iso(Date.parse(field)) : fail("Invalid schedule date.");
  if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id || typeof row.text !== "string") return fail("Invalid schedule.");
  const base = { id: row.id, text: row.text, createdAt: date(row.createdAt), next: date(row.next), ...parsePolicy(row.ifActive, row.ifIdle) };
  if (row.cron === undefined) return { ...base, at: date(row.at) };
  cron(row.cron, row.tz);
  return { ...base, cron: row.cron as string, tz: row.tz as string };
}

/** Dit à l'agent qu'une occurrence est en retard, ou combien elle en remplace. Vide si elle est ponctuelle. */
export function lateNote(planned: string, now: number, pattern?: Cron): string {
  let count = 1, last = planned;
  for (let run = pattern?.nextRun(last); run && run.getTime() <= now && count < MISSED_LIMIT; run = pattern!.nextRun(run)) { count++; last = iso(run); }
  return count > 1 ? `[${count >= MISSED_LIMIT ? "At least " : ""}${count} planned occurrences were missed, from ${planned} to ${last}. This single event replaces them.]\n`
    : now - Date.parse(planned) > LATE_MS ? `[This occurrence is late. It was planned for ${planned}.]\n` : "";
}

/** Échéances d'une lignée, dans `schedules.json`. Seul le moteur propriétaire écrit ce fichier. */
export class ScheduleBook {
  private readonly path: string;
  private readonly guard: () => void;
  private readonly rows: Schedule[];

  constructor(root: string, guard: () => void, now: number) {
    this.path = join(root, "schedules.json");
    this.guard = guard;
    this.rows = [];
    if (!privateEntry(this.path, false, true)) return;
    let file: { schemaVersion?: unknown; schedules?: unknown } | null;
    // Illisible, le fichier reste intact : ses échéances peuvent encore se réparer à la main.
    try { file = JSON.parse(readFileSync(this.path, "utf8")); } catch { return fail("schedules.json is unreadable."); }
    if (file?.schemaVersion !== 1 || !Array.isArray(file.schedules)) return fail("schedules.json has an unknown version.");
    this.rows = file.schedules.map(parseSchedule);
    this.rebase(now);
  }

  list(): readonly Schedule[] { return this.rows; }

  /** `when` : `{ at }`, une date ISO avec décalage, ou `{ cron, tz }`. */
  add(when: { at?: unknown; cron?: unknown; tz?: unknown }, text: unknown, policy: EventPolicy, now: number): Schedule {
    if (this.rows.length >= MAX_SCHEDULES) return fail(`A session can have up to ${MAX_SCHEDULES} schedules. Cancel one first.`);
    if (typeof text !== "string" || !text.trim() || text.length > SCHEDULE_TEXT_CHARS) return fail(`message must be 1 to ${SCHEDULE_TEXT_CHARS} characters long.`);
    const base = { id: randomUUID(), text: text.trim(), createdAt: iso(now), ...policy };
    let row: Schedule;
    if (when.cron !== undefined) {
      const next = cron(when.cron, when.tz).nextRun(iso(now)) ?? fail("This cron expression never matches a date.");
      row = { ...base, cron: (when.cron as string).trim(), tz: when.tz as string, next: iso(next) };
    } else {
      const at = typeof when.at === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(when.at) ? Date.parse(when.at) : NaN;
      if (!Number.isFinite(at)) return fail("at must be an ISO 8601 date with a UTC offset.");
      if (at <= now) return fail(`at must be in the future. It is now ${iso(now)}.`);
      row = { ...base, at: iso(at), next: iso(at) };
    }
    this.write([...this.rows, row]);
    return row;
  }

  cancel(id: string): boolean {
    const kept = this.rows.filter(row => row.id !== id);
    if (kept.length === this.rows.length) return false;
    this.write(kept);
    return true;
  }

  due(now: number): Schedule[] { return this.rows.filter(row => Date.parse(row.next) <= now); }

  /** L'occurrence due est déposée : passe à la suivante, ou retire une échéance unique. */
  advance(id: string, now: number): void {
    this.write(this.rows.flatMap((row): Schedule[] => {
      if (row.id !== id || Date.parse(row.next) > now) return [row];
      const next = "cron" in row ? cron(row.cron, row.tz).nextRun(iso(now)) : null;
      return next ? [{ ...row, next: iso(next) }] : [];
    }));
  }

  /**
   * L'horloge a reculé : une prochaine échéance calculée dans le futur la ferait dormir trop longtemps. Une occurrence
   * déjà traitée peut redevenir due ; son identifiant, inchangé, l'empêche de compter deux fois.
   */
  rebase(now: number): void {
    const rows = this.rows.map(row => {
      const next = "cron" in row ? cron(row.cron, row.tz).nextRun(iso(now)) : null;
      return next && next.getTime() < Date.parse(row.next) && Date.parse(row.next) > now ? { ...row, next: iso(next) } : row;
    });
    if (rows.some((row, index) => row !== this.rows[index])) this.write(rows);
  }

  /** Un seul événement pour une échéance due, quel que soit le nombre d'occurrences manquées. */
  occurrence(schedule: Schedule, now: number): InboxEvent {
    return { schemaVersion: 1, id: occurrenceId(schedule), source: SCHEDULE_SOURCE, at: schedule.next,
      text: lateNote(schedule.next, now, "cron" in schedule ? cron(schedule.cron, schedule.tz) : undefined) + schedule.text, ifActive: schedule.ifActive, ifIdle: schedule.ifIdle };
  }

  /** Le fichier d'abord : si l'écriture échoue, la mémoire garde l'état du disque. */
  private write(rows: Schedule[]): void {
    this.guard();
    publish(this.path, { schemaVersion: 1, schedules: rows });
    this.rows.splice(0, Infinity, ...rows);
  }
}
