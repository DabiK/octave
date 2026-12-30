// Dates des bots, lues dans leur fuseau. La page parle anglais ; l'heure reste sur 24 heures, comme dans les réglages.
const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${zone}${JSON.stringify(options)}`;
  let found = formats.get(key);
  if (!found) {
    // Un fuseau inconnu du navigateur ne doit pas vider l'écran : la date se lit alors dans celui de la machine.
    try { found = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: zone }); } catch { found = new Intl.DateTimeFormat("en-GB", options); }
    formats.set(key, found);
  }
  return found;
}
const WALL = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;

/** Date et heure murales d'un instant : `2026-12-29` et `16:00`. */
export function wall(at: string | number | Date, zone?: string): { date: string; time: string } {
  const parts = Object.fromEntries(format(zone, WALL).formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** L'instant d'une date et d'une heure murales. Une heure sautée au changement d'heure tombe juste après. */
export function instant(date: string, time: string, zone?: string): string | undefined {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wanted)) return undefined;
  const shift = (at: number) => { const seen = wall(at, zone); return Date.parse(`${seen.date}T${seen.time}:00Z`) - at; };
  const first = wanted - shift(wanted);
  return new Date(wanted - shift(first)).toISOString();
}

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
/** Nombre de jours entre aujourd'hui et cette date : -1 pour hier. */
export const daysAway = (at: string, now: number, zone?: string) => dayNumber(wall(at, zone).date) - dayNumber(wall(now, zone).date);

/** « Today », « Yesterday », « 12 January », avec l'année si ce n'est pas celle-ci. */
export function day(at: string, now: number, zone?: string): string {
  const away = daysAway(at, now, zone);
  if (away === 0) return "Today";
  if (away === 1) return "Tomorrow";
  if (away === -1) return "Yesterday";
  const other = wall(at, zone).date.slice(0, 4) !== wall(now, zone).date.slice(0, 4);
  return format(zone, { day: "numeric", month: "long", ...(other ? { year: "numeric" } : {}) }).format(new Date(at));
}
export const time = (at: string, zone?: string) => wall(at, zone).time;
/** « Tomorrow, 08:00 ». */
export const moment = (at: string, now: number, zone?: string) => `${day(at, now, zone)}, ${time(at, zone)}`;
/** Pour une liste serrée : l'heure le jour même, le jour ensuite. */
export const brief = (at: string, now: number, zone?: string) => daysAway(at, now, zone) === 0 ? time(at, zone)
  : daysAway(at, now, zone) === -1 ? "Yesterday" : format(zone, { day: "numeric", month: "short" }).format(new Date(at));
/** Date seule d'un objectif, `2027-03-31` ou un instant. */
export const deadline = (at: string) => format("UTC", { day: "numeric", month: "long", year: "numeric" }).format(new Date(at.length === 10 ? `${at}T00:00:00Z` : at));
/** Au milieu d'une phrase : « today, 08:00 », mais « 12 January » garde sa majuscule. */
export const inline = (text: string) => text.replace(/^(Today|Tomorrow|Yesterday)/, word => word.toLowerCase());

let zones: string[] | undefined;
export const timeZones = () => zones ??= [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])];
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
