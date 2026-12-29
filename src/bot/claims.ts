// Ce qu'un texte affirme et qui ne s'invente pas : nombres, dates, heures, versions, adresses, chemins.
// Une même valeur s'écrit de plusieurs façons (« 1 500 », « 1,500 » ; « 7 novembre », « 2026-11-07 »), et une écriture ambiguë a
// plusieurs lectures (« 12/03 », « 1.500 »). Une affirmation tient si une de ses lectures est dans la source.

interface Day { year?: number; month: number; day?: number }
/** Une lecture : toutes ses clés doivent être dans la source. `n:` nombre, `t:` heure, `d:` suite de chiffres, `=` texte tel quel. */
interface Way { keys?: string[]; date?: Day }
export interface Claim { text: string; ways: Way[] }
interface Source { text: string; keys: Set<string>; dates: Day[] }

const DAY = 86_400_000, LANGUAGES = ["en", "fr", "es", "de", "it", "pt", "nl"];
const names = (options: Intl.DateTimeFormatOptions, count: number, at: (index: number) => number) => LANGUAGES.flatMap(language => Array.from({ length: count }, (_, index) =>
  [new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(at(index)).replace(/\.$/, "").toLowerCase(), index] as const));
const month = (_: unknown, index: number) => Date.UTC(2026, index, 15);
const MONTHS = new Map((["long", "short"] as const).flatMap(style => names({ month: style }, 12, index => month(0, index))).map(([name, index]) => [name, index + 1]));
/** Abréviations qui sont aussi des mots courants : « set 3 replicas » n'est pas le 3 septembre. */
const COMMON = new Set(["set", "gen", "may", "mar", "out", "ago", "mag", "march"]);
const WEEKDAYS = names({ weekday: "long" }, 7, index => Date.UTC(2026, 0, 4 + index)).map(([name]) => name);
/** Une date absolue peut se déduire de ces mots et de la date de l'échange. */
const RELATIVE = new RegExp(`(?<![\\p{L}])(?:hier|demain|aujourd['’]hui|avant-hier|après-demain|matin|soir|semaine|mois|prochaine?s?|derni(?:er|ère)s?|dans|il y a|depuis|yesterday|today|tomorrow|tonight|week|month|year|next|last|ago|since|${WEEKDAYS.join("|")})(?![\\p{L}])`, "iu");
const WORDS: Record<string, number> = { un: 1, une: 1, one: 1, deux: 2, two: 2, trois: 3, three: 3, quatre: 4, four: 4, cinq: 5, five: 5, six: 6, sept: 7, seven: 7, huit: 8, eight: 8, neuf: 9, nine: 9, dix: 10, ten: 10,
  onze: 11, eleven: 11, douze: 12, twelve: 12, quinze: 15, fifteen: 15, vingt: 20, twenty: 20, trente: 30, thirty: 30, cent: 100, hundred: 100, mille: 1000, thousand: 1000 };

const number = (text: string) => `n:${text.replace(",", ".").replace(/^0+(?=\d)/, "")}`;
const real = ({ year = 2028, month, day = 1 }: Day) => month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
const clock = (hour: string, minute = "00", half = "") => {
  const at = Number(hour) % (half ? 12 : 24) + (half.startsWith("p") ? 12 : 0);
  return Number(hour) < 25 && Number(minute) < 60 ? `t:${at}:${minute}` : undefined;
};
const BEFORE = "(?<![\\p{L}\\p{N}_/@:~-]|\\p{N}[.,])", AFTER = "(?![\\p{N}_/@~]|[.,:-]\\p{N}|-\\p{L})", SPACE = "[ \\u00a0\\u202f]";

/** Formes reconnues, de la plus précise à la plus vague. Un texte lu par l'une n'est pas relu par les suivantes. */
const FORMS: [RegExp, (...groups: (string | undefined)[]) => Way[]][] = [
  [/https?:\/\/[^\s)\]»"']+/gu, text => [{ keys: [`=${text!.replace(/[.,:;/]+$/u, "")}`] }]],
  // 2026-11-07, 2026-11 et le début de 2026-11-07T10:00.
  [new RegExp(`${BEFORE}((?:19|20)\\d\\d)-(\\d\\d)(?:-(\\d\\d))?(?:t(?=\\d\\d:)|(?![\\p{L}\\p{N}_/@~-]))`, "gu"), (_, year, month, day) => [{ date: { year: Number(year), month: Number(month), ...(day ? { day: Number(day) } : {}) } }]],
  // 07/11/2026 ou 11/07/2026 : les deux lectures restent possibles.
  [new RegExp(`${BEFORE}(\\d{1,2})([/.-])(\\d{1,2})\\2((?:19|20)\\d\\d)${AFTER}`, "gu"), (_, first, _mark, second, year) =>
    [[first, second], [second, first]].map(([day, month]) => ({ date: { year: Number(year), month: Number(month), day: Number(day) } }))],
  [new RegExp(`${BEFORE}(\\d{1,2})(?:er|st|nd|rd|th|\\.|º)?${SPACE}+(?:de${SPACE}+|of${SPACE}+)?(\\p{L}+)\\.?(?:,?${SPACE}+(?:de${SPACE}+)?((?:19|20)\\d\\d)(?!\\d))?(?!\\p{L})`, "gu"), (_, day, name, year) => named(name!, day, year)],
  [new RegExp(`(?<!\\p{L})(\\p{L}+)\\.?${SPACE}+(\\d{1,2})(?:st|nd|rd|th)?(?:,?${SPACE}+((?:19|20)\\d\\d))?(?![\\p{L}\\p{N}:%]|[.,]\\p{N})`, "gu"), (_, name, day, year) => named(name!, day, year)],
  [new RegExp(`(?<!\\p{L})(\\p{L}+)\\.?${SPACE}+(?:de${SPACE}+)?((?:19|20)\\d\\d)${AFTER}`, "gu"), (_, name, year) => named(name!, undefined, year)],
  // 14h30, 14 h 30, 9h, 14:30, 2:30 pm, 9 am. « 9 h » peut aussi être une durée.
  [new RegExp(`${BEFORE}(\\d{1,2})(?:${SPACE}?h${SPACE}?(\\d\\d)?|:(\\d\\d)(?::\\d\\d(?:\\.\\d+)?)?)${SPACE}?([ap]\\.?m)?(?!\\p{N}|\\p{L}{2})`, "gu"), (_, hour, after, minute, half) => {
    const at = clock(hour!, after ?? minute, half);
    return [...(at ? [{ keys: [at] }] : []), ...(after ?? minute ? after ? [{ keys: [number(hour!), number(after)] }] : [] : [{ keys: [number(hour!)] }])];
  }],
  [new RegExp(`${BEFORE}(\\d{1,2})${SPACE}?([ap]\\.?m)(?!\\p{L})`, "gu"), (_, hour, half) => [{ keys: [clock(hour!, "00", half)!] }]],
  // Numéro de téléphone ou de compte : au moins quatre groupes.
  [new RegExp(`${BEFORE}\\+?\\d{1,4}(?:[ .\\u00a0\\u202f-]\\d{2,4}){3,}${AFTER}`, "gu"), text => [{ keys: [`d:${text!.replace(/\D/gu, "")}`] }, { keys: text!.match(/\d+/gu)!.map(number) }]],
  // 1 500, 1,500, 1.500, 1 250,50.
  [new RegExp(`${BEFORE}(\\d{1,3})(?:([ \\u00a0\\u202f.,'’])\\d{3})(?:\\2\\d{3})*(?:[.,]\\d+)?(?!\\p{N}|[.,]\\p{N})`, "gu"), (text, _first, mark) => {
    const decimals = /[.,]\d+$/u.exec(text!)?.[0] ?? "", grouped = text!.split(mark!).length > 2 || !decimals.startsWith(mark!), whole = grouped && decimals && !decimals.startsWith(mark!) ? text!.slice(0, -decimals.length) : text!;
    const joined = whole.replace(/\D/gu, "") + (whole === text ? "" : decimals);
    return [{ keys: [number(joined)] }, ...(mark === "," || mark === "." ? grouped ? [] : [{ keys: [number(text!)] }] : []), ...(mark === "." ? [] : [{ keys: text!.match(/\d+/gu)!.map(number) }])];
  }],
  [new RegExp(`${BEFORE}(\\d+[.,]\\d+)(?!\\p{N}|[.,]\\p{N}|[_/@~-])\\p{L}{0,4}(?![\\p{L}\\p{N}_])`, "gu"), (_, value) => [{ keys: [number(value!)] }]],
  [/[\p{L}\p{N}_~./:@%+-]*\p{N}[\p{L}\p{N}_~./:@%+-]*/gu, word],
];

function named(name: string, day: string | undefined, year: string | undefined): Way[] {
  const month = MONTHS.get(name);
  if (!month) return [];
  const date = { month, ...(day ? { day: Number(day) } : {}), ...(year ? { year: Number(year) } : {}) };
  if (!real(date)) return [];
  return [{ date }, ...(COMMON.has(name) && !(day && year) ? [{ keys: [day, year].flatMap(value => value ? [number(value)] : []) }] : [])];
}
/** Nombre seul, nombre avec son unité ou son rang (« 10km », « 3e », « v24 »), ou identifiant gardé tel quel. */
function word(found?: string): Way[] {
  const text = found!.replace(/^[^\p{L}\p{N}~/]+|[^\p{L}\p{N}~]+$/gu, "");
  if (!/\p{N}/u.test(text)) return [];
  if (/^\d+$/u.test(text)) return [{ keys: [number(text)] }, ...(text.length >= 8 ? [{ keys: [`d:${text}`] }] : [])];
  const literal = { keys: [`=${text}`] }, value = /^v(\d+(?:\.\d+)?)$|^(\d+(?:\.\d+)?)(?:\p{L}{1,4}|%)$/u.exec(text);
  if (value) return [literal, { keys: [number((value[1] ?? value[2])!)] }];
  // « localhost:5433 », « 10-20 » : chaque partie suffit, si toutes y sont.
  const parts = text.split(/[/:@~+-]+/u).filter(Boolean);
  return [literal, ...(parts.length > 1 ? [{ keys: parts.map(part => /^\d+(?:\.\d+)?$/u.test(part) ? number(part) : `=${part}`) }] : [])];
}

export function claims(text: string): Claim[] {
  let rest = text.normalize("NFC").toLowerCase();
  const found: Claim[] = [];
  for (const [form, read] of FORMS) rest = rest.replace(form, (whole: string, ...groups: unknown[]) => {
    const ways = read(whole, ...groups.map(group => typeof group === "string" ? group : undefined)).filter(way => !way.date || real(way.date));
    if (!ways.length) return whole;
    found.push({ text: whole.trim().replace(/[.,;:!?]+$/u, ""), ways });
    return " ".repeat(whole.length);
  });
  return found;
}

function source(texts: readonly string[]): Source {
  const text = texts.join("\n").normalize("NFC").toLowerCase(), keys = new Set<string>(), dates: Day[] = [];
  for (const { ways } of claims(text)) for (const way of ways) {
    for (const key of way.keys ?? []) {
      keys.add(key);
      // Dans « localhost:5433 », le port est dit aussi.
      if (key.startsWith("=")) for (const part of key.slice(1).split(/[^\p{L}\p{N}.]+/u)) if (/^v?\d+(?:\.\d+)?$/u.test(part)) keys.add(number(part.replace("v", "")));
      if (key.startsWith("t:")) for (const part of key.slice(2).split(":")) keys.add(number(part));
    }
    if (!way.date) continue;
    dates.push(way.date);
    for (const part of [way.date.year, way.date.day]) if (part !== undefined) keys.add(`n:${part}`);
  }
  for (const name of text.match(/\p{L}+/gu) ?? []) {
    if (Object.hasOwn(WORDS, name)) keys.add(`n:${WORDS[name]}`);
    const month = MONTHS.get(name);
    if (month && !COMMON.has(name)) dates.push({ month });
  }
  return { text, keys, dates };
}

const distance = (date: Day, near: string) => Math.abs(Date.UTC(date.year!, date.month - 1, date.day ?? 15) - Date.parse(near)) / DAY;
/** `near` : dates des sources. Une année tue, ou un « hier », s'y complète. */
function dated(date: Day, { text, dates }: Source, near: readonly string[]): boolean {
  if (dates.some(known => known.month === date.month && (date.day === undefined || known.day === date.day)
    && (date.year === undefined || known.year === date.year || known.year === undefined && near.some(at => distance(date, at) <= 366)))) return true;
  const reach = RELATIVE.test(text) ? date.year === undefined ? 45 : 366 : 1;
  return near.some(at => (date.year === undefined ? [-1, 0, 1].map(shift => Number(at.slice(0, 4)) + shift) : [date.year]).some(year => distance({ ...date, year }, at) <= reach));
}
function said(claim: Claim, from: Source, near: readonly string[]): boolean {
  const literal = (key: string) => new RegExp(`(?<![\\p{L}\\p{N}]|\\p{N}[.,])${key.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|[.,]\\p{N})`, "u").test(from.text);
  return claim.ways.some(way => way.date ? dated(way.date, from, near) : way.keys!.every(key => from.keys.has(key) || key.startsWith("=") && literal(key)));
}

/** Première valeur de `text` qu'aucune source ne dit. `near` : dates de ces sources. */
export function invented(text: string, sources: readonly string[], near: readonly string[] = []): string | undefined {
  const from = source(sources);
  return claims(text).find(claim => !said(claim, from, near))?.text;
}
/** Première valeur des sources que `text` ne dit plus. */
export function lost(text: string, sources: readonly string[]): string | undefined {
  const from = source([text]);
  return sources.flatMap(claims).find(claim => !said(claim, from, []))?.text;
}
