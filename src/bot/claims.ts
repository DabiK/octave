// Ce qu'un texte affirme et qui ne s'invente pas : nombres, dates, heures, versions, adresses, chemins.
// Une même valeur s'écrit de plusieurs façons (« 1 500 », « 1,500 » ; « 7 novembre », « 2026-11-07 »), et une écriture ambiguë a
// plusieurs lectures (« 12/03 », « 1.500 »). Une affirmation tient si une de ses lectures est dans la source.
import { amount, digits, digitsOf } from "./spelled.ts";

interface Day { year?: number; month: number; day?: number }
/** Une lecture : toutes ses clés doivent être dans la source. `n:` nombre, `t:` heure, `d:` suite de chiffres, `=` texte tel quel. */
interface Way { keys?: string[]; date?: Day }
export interface Claim { text: string; ways: Way[] }
/** Jours possibles d'une expression comme « lundi prochain » ou « dans deux mois », comptés depuis la date de sa source. */
interface Span { from: number; to: number; weekday?: number; day?: number }
interface Source { text: string; keys: Set<string>; dates: Day[]; spans: Span[]; years: Set<number>; /** Unités dites avec chaque nombre. */ units: Map<string, Set<string>> }

const DAY = 86_400_000, LANGUAGES = ["en", "fr", "es", "de", "it", "pt", "nl"];
const names = (options: Intl.DateTimeFormatOptions, count: number, at: (index: number) => number) => LANGUAGES.flatMap(language => Array.from({ length: count }, (_, index) =>
  [new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(at(index)).replace(/\.$/, "").toLowerCase(), index] as const));
const month = (_: unknown, index: number) => Date.UTC(2026, index, 15);
const MONTHS = new Map((["long", "short"] as const).flatMap(style => names({ month: style }, 12, index => month(0, index))).map(([name, index]) => [name, index + 1]));
/** Abréviations qui sont aussi des mots courants : « set 3 replicas » n'est pas le 3 septembre. */
const COMMON = new Set(["set", "gen", "may", "mar", "out", "ago", "mag", "march"]);
const WEEKDAYS = new Map(names({ weekday: "long" }, 7, index => Date.UTC(2026, 0, 4 + index)));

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
  [new RegExp(`${BEFORE}((?:19|20)\\d\\d)([/.])(\\d\\d)\\2(\\d\\d)${AFTER}`, "gu"), (_, year, _mark, month, day) => [{ date: { year: Number(year), month: Number(month), day: Number(day) } }]],
  // 07/11/2026 ou 11/07/2026 : les deux lectures restent possibles.
  [new RegExp(`${BEFORE}(\\d{1,2})([/.-])(\\d{1,2})\\2((?:19|20)\\d\\d)${AFTER}`, "gu"), (_, first, _mark, second, year) =>
    [[first, second], [second, first]].map(([day, month]) => ({ date: { year: Number(year), month: Number(month), day: Number(day) } }))],
  // 12/03 : le 12 mars, le 3 décembre, ou deux nombres.
  [new RegExp(`${BEFORE}(\\d{1,2})/(\\d{1,2})${AFTER.replace("/@", "/@%")}`, "gu"), (_, first, second) => [...[[first, second], [second, first]].map(([day, month]) => ({ date: { month: Number(month), day: Number(day) } })), { keys: [number(first!), number(second!)] }]],
  [new RegExp(`${BEFORE}(\\d{1,2})(?:er|st|nd|rd|th|\\.|º)?${SPACE}+(?:de${SPACE}+|of${SPACE}+)?(\\p{L}+)\\.?(?:,?${SPACE}+(?:de${SPACE}+)?((?:19|20)\\d\\d)(?!\\d))?(?!\\p{L})`, "gu"), (_, day, name, year) => named(name!, day, year)],
  [new RegExp(`(?<!\\p{L})(\\p{L}+)\\.?${SPACE}+(\\d{1,2})(?:st|nd|rd|th)?(?:,?${SPACE}+((?:19|20)\\d\\d))?(?![\\p{L}\\p{N}:%]|[.,]\\p{N})`, "gu"), (_, name, day, year) => named(name!, day, year)],
  [new RegExp(`(?<!\\p{L})(\\p{L}+)\\.?${SPACE}+(?:de${SPACE}+)?((?:19|20)\\d\\d)${AFTER}`, "gu"), (_, name, year) => named(name!, undefined, year)],
  // 14h30, 14 h 30, 9h, 18 heures, 14:30, 2:30 pm, 9 am. « 9 h » peut aussi être une durée.
  [new RegExp(`${BEFORE}(\\d{1,2})(?:${SPACE}?h(?:eures?)?${SPACE}?(\\d\\d)?|:(\\d\\d)(?::\\d\\d(?:\\.\\d+)?)?)${SPACE}?([ap]\\.?m)?(?!\\p{N}|\\p{L}{2})`, "gu"), (_, hour, after, minute, half) => {
    const at = clock(hour!, after ?? minute, half);
    return [...(at ? [{ keys: [at] }] : []), ...(after ?? minute ? after ? [{ keys: [number(hour!), number(after)] }] : [] : [{ keys: [number(hour!)] }])];
  }],
  [new RegExp(`${BEFORE}(\\d{1,2})${SPACE}?([ap]\\.?m)(?!\\p{L})`, "gu"), (_, hour, half) => [{ keys: [clock(hour!, "00", half)!] }]],
  // Numéro de téléphone ou de compte : au moins quatre groupes.
  [new RegExp(`${BEFORE}\\+?\\d{1,4}(?:[ .\\u00a0\\u202f-]\\d{2,4}){3,}${AFTER}`, "gu"), text => [{ keys: [`d:${text!.replace(/\D/gu, "")}`] }, { keys: text!.match(/\d+/gu)!.map(number) }]],
  // « ports 80 443 » : une liste. Ailleurs, « 250 000 € » ne dit ni 250 ni 0.
  [new RegExp(`(?<=(?<!\\p{L})(?:ports?|codes?|pages?|lignes?|lines?|issues?|tickets?|numéros?|numbers?|n[°o]s?|ids?)${SPACE}?:?${SPACE}?)\\d{1,3}(?:(?:,|${SPACE})\\d{3})+(?!\\p{N}|[.,]\\p{N})`, "gu"), text => [{ keys: text!.match(/\d+/gu)!.map(number) }, { keys: [number(text!.replace(/\D/gu, ""))] }]],
  // 1 500, 1,500, 1.500, 1 250,50.
  [new RegExp(`${BEFORE}(\\d{1,3})(?:([ \\u00a0\\u202f.,'’])\\d{3})(?:\\2\\d{3})*(?:[.,]\\d+)?(?!\\p{N}|[.,]\\p{N})`, "gu"), (text, _first, mark) => {
    const decimals = /[.,]\d+$/u.exec(text!)?.[0] ?? "", grouped = text!.split(mark!).length > 2 || !decimals.startsWith(mark!), whole = grouped && decimals && !decimals.startsWith(mark!) ? text!.slice(0, -decimals.length) : text!;
    const joined = whole.replace(/\D/gu, "") + (whole === text ? "" : decimals);
    return [{ keys: [number(joined)] }, ...(mark === "," || mark === "." ? grouped ? [] : [{ keys: [number(text!)] }] : [])];
  }],
  [new RegExp(`${BEFORE}(\\d+[.,]\\d+)(?!\\p{N}|[.,]\\p{N}|[_/@~-])\\p{L}{0,4}(?![\\p{L}\\p{N}_])`, "gu"), (_, value) => [{ keys: [number(value!)] }]],
  [/[\p{L}\p{N}_~./:@%+-]*\p{N}[\p{L}\p{N}_~./:@%+-]*/gu, word],
];

/** Écritures d'une même unité. « 30 min » ne dit pas « 30 h », « 80 % » ne dit pas « 80 € ». */
const MEASURES = new Map(Object.entries({ "%": "%", "€": "€ eur euro euros", $: "$ usd dollar dollars", "£": "£ gbp pound pounds", CHF: "chf", "¥": "¥ jpy yen yens", CAD: "cad", t: "t tonne tonnes", mg: "mg", l: "l litre litres liter liters",
  mm: "mm", cm: "cm", m: "m mètre mètres meter meters metre metres", W: "w watt watts", kW: "kw", kWh: "kwh", Hz: "hz", kHz: "khz", MHz: "mhz", GHz: "ghz", kbps: "kbps", Mbps: "mbps", Gbps: "gbps", "°": "° °c", km: "km kilomètre kilomètres kilometer kilometers kilometre kilometres", mile: "mile miles", kg: "kg kilo kilos", g: "g gramme grammes gram grams",
  Ko: "ko kb kio kib", Mo: "mo mb mio mib", Go: "go gb gio gib", To: "to tb tio tib", Po: "po pb pio pib", ms: "ms", s: "s sec secs seconde secondes second seconds", min: "min mn minute minutes", h: "h heure heures hour hours",
  day: "jour jours day days", week: "semaine semaines week weeks", month: "mois month months", year: "an ans année années year years" }).flatMap(([unit, words]) => words.split(" ").map(word => [word, unit] as const)));
const MEASURED = new RegExp(`(?<![\\p{L}\\p{N}_/@:~.,-])(\\d+(?:[.,\\u00a0\\u202f ]\\d{1,3}){0,5})${SPACE}?([\\p{L}%€$£¥°]+)(?![\\p{N}'’])`, "gu"), PRICED = new RegExp(`([€$£¥]|(?<!\\p{L})(?:eur|usd|gbp|chf|jpy|cad))${SPACE}?(\\d+(?:[.,\\u00a0\\u202f ]\\d{1,3}){0,5})`, "giu");
function measures(text: string): { text: string; count: string; unit: string }[] {
  // « 3 to 5 » n'est pas en téraoctets. Une capitale seule (100 M, 5 G) compte autre chose.
  const unit = (word: string) => /^(?:to|[MGTSH])$/u.test(word) ? undefined : MEASURES.get(word.toLowerCase());
  return [...[...text.matchAll(MEASURED)].map(([whole, count, word]) => ({ text: whole, count: digits(amount(count!)), unit: unit(word!) })),
    ...[...text.matchAll(PRICED)].map(([whole, word, count]) => ({ text: whole, count: digits(amount(count!)), unit: unit(word!) }))].filter((item): item is { text: string; count: string; unit: string } => !!item.unit && !!item.count);
}

function named(name: string, day: string | undefined, year: string | undefined): Way[] {
  const month = MONTHS.get(name);
  if (!month) return [];
  const date = { month, ...(day ? { day: Number(day) } : {}), ...(year ? { year: Number(year) } : {}) };
  if (!real(date)) return [];
  return [{ date }, ...(COMMON.has(name) && !(day && year) ? [{ keys: [day, year].flatMap(value => value ? [number(value)] : []) }] : [])];
}
const RANK_END = /^(?:er|re|e|ère|ème|eme|nd|nde|st|rd|th|º|x|k|j|p|pp|px|pt|pts|rpm|fps|ch|cv)$/u;
/** Nombre seul, nombre avec son unité ou son rang (« 10km », « 3e », « v24 »), ou identifiant gardé tel quel. */
function word(found?: string): Way[] {
  const text = found!.replace(/^[^\p{L}\p{N}~/]+|[^\p{L}\p{N}~]+$/gu, "");
  if (!/\p{N}/u.test(text)) return [];
  if (/^\d+$/u.test(text)) return [{ keys: [number(text)] }, ...(text.length >= 8 ? [{ keys: [`d:${text}`] }] : [])];
  const literal = { keys: [`=${text}`] }, value = /^v(\d+(?:\.\d+)?)$|^(\d+(?:\.\d+)?)(\p{L}{1,4}|%)$/u.exec(text);
  // « 12A » est un nom entier, pas un 12.
  if (value && (value[1] || MEASURES.has(value[3]!) || RANK_END.test(value[3]!))) return [literal, { keys: [number((value[1] ?? value[2])!)] }];
  // « localhost:5433 », « 10-20 » : chaque partie suffit, si toutes y sont.
  const parts = text.split(/[/:@~+-]+/u).filter(Boolean);
  return [literal, ...(parts.length > 1 ? [{ keys: parts.map(part => /^\d+(?:\.\d+)?$/u.test(part) ? number(part) : `=${part}`) }] : [])];
}

/** `least` : plus petit nombre en lettres à lire comme une valeur. */
export function claims(text: string, least = 10): Claim[] {
  let rest = digitsOf(text.normalize("NFC"), least).toLowerCase();
  const found: Claim[] = [];
  for (const [form, read] of FORMS) rest = rest.replace(form, (whole: string, ...groups: unknown[]) => {
    const ways = read(whole, ...groups.map(group => typeof group === "string" ? group : undefined)).filter(way => !way.date || real(way.date));
    if (!ways.length) return whole;
    found.push({ text: whole.trim().replace(/[.,;:!?]+$/u, ""), ways });
    return " ".repeat(whole.length);
  });
  return found;
}

const UNIT = "(jours?|days?|semaines?|weeks?|mois|months?|ans?|années?|years?)(?!\\p{L})", COUNT = "(\\d{1,3}|an?)", LEFT = "(?<!\\p{L})";
/** Avant ou après la date de la source, avec la durée : « il y a 2 mois », « 3 days ago », « dans 2 semaines », « in a month ». */
const SHIFTS: [RegExp, -1 | 1][] = [
  [new RegExp(`${LEFT}(?:il y a|depuis|pendant|since|for)${SPACE}${COUNT}${SPACE}${UNIT}`, "gu"), -1],
  [new RegExp(`${LEFT}${COUNT}${SPACE}${UNIT}${SPACE}(?:ago|earlier|plus tôt|auparavant)`, "gu"), -1],
  [new RegExp(`${LEFT}(?:dans|sous|d['’]ici(?:${SPACE}à)?|in|within)${SPACE}(?:les${SPACE}|the${SPACE}next${SPACE})?${COUNT}${SPACE}(?:prochaine?s?${SPACE})?${UNIT}`, "gu"), 1],
  [new RegExp(`${LEFT}${COUNT}${SPACE}${UNIT}${SPACE}(?:from now|later|plus tard)`, "gu"), 1],
];
/** Semaine, mois ou année d'avant, en cours, d'après. */
const PERIODS: [RegExp, "week" | "month" | "year", -1 | 0 | 1][] = ([
  ["semaine prochaine|next week|coming week", "week", 1], ["semaine dernière|semaine passée|last week|past week", "week", -1], ["cette semaine|this week|fin de (?:la )?semaine|end of (?:the |this )?week", "week", 0],
  ["mois prochain|next month", "month", 1], ["mois dernier|mois passé|last month|past month", "month", -1], ["ce mois(?:-ci)?|this month|fin (?:du|de) mois|end of (?:the |this )?month", "month", 0],
  ["(?:an|année) prochaine?|next year", "year", 1], ["(?:an dernier|an passé|année dernière|année passée)|last year|past year", "year", -1], ["cette année|this year", "year", 0],
] as const).map(([words, unit, step]) => [new RegExp(`${LEFT}(?:${words})(?!\\p{L})`, "u"), unit, step]);
const ABOUT = new RegExp(`${LEFT}(fin|late|end of|début|early|beginning of|mi|mid)[ -](?:de${SPACE}|d['’])?(\\p{L}+)`, "gu");
const RANK = new RegExp(`${LEFT}(?:le|du|au|the|am|den|el|il)${SPACE}(\\d{1,2})(?:er|st|nd|rd|th)?(?![\\p{L}\\p{N}%]|[.,:/-]\\p{N})(?:${SPACE}(\\p{L}+))?`, "gu");
/** Jours qui partagent un mois : « du 14 au 28 février », « les 3, 4 et 5 mars », « February 14 to 28 ». */
const TIE = `(?:${SPACE}?[,–&-]${SPACE}?(?:(?:et|ou|and|or)${SPACE})?|${SPACE}(?:et|ou|au|à|and|or|to|through|until|al|y|e|bis|und)${SPACE})(?:(?:le|les|the)${SPACE})?`, NTH = "\\d{1,2}(?:er|st|nd|rd|th)?";
const SHARED = [new RegExp(`${BEFORE}(?<days>(?:${NTH}${TIE}){1,6})${NTH}${SPACE}(?:(?:de|of)${SPACE})?(?<name>\\p{L}+)(?:\\.?,?${SPACE}(?<year>(?:19|20)\\d\\d)(?!\\d))?`, "gu"),
  new RegExp(`(?<!\\p{L})(?<name>\\p{L}+)\\.?${SPACE}(?<days>${NTH}(?:${TIE}${NTH}){1,6})(?![\\p{L}\\p{N}:%]|[.,]\\p{N})(?:,?${SPACE}(?<year>(?:19|20)\\d\\d)(?!\\d))?`, "gu")];

/** Ce qu'une source dit d'une date sans l'écrire, depuis son propre jour `at`. */
function relative(text: string, at: string, { dates, spans, years, keys }: Source): void {
  const today = Math.floor(Date.parse(at) / DAY), then = new Date(today * DAY), year = then.getUTCFullYear(), month = then.getUTCMonth();
  if (!Number.isFinite(today)) return;
  const day = (year: number, month: number, day: number) => Date.UTC(year, month, day) / DAY, span = (from: number, to = from, slack = 1, only: Partial<Span> = {}) => { spans.push({ from: from - slack, to: to + slack, ...only }); };
  const inYear = (value: number) => { years.add(value); keys.add(`n:${value}`); };
  span(today);
  keys.add(`n:${year}`);
  if (/(?<!\p{L})(?:avant-hier|day before yesterday)(?!\p{L})/u.test(text)) span(today - 2);
  if (/(?<!\p{L})(?:après-demain|day after tomorrow)(?!\p{L})/u.test(text)) span(today + 2);
  for (const [form, way] of SHIFTS) for (const [, count, unit] of text.matchAll(form)) {
    const shift = way * (/^an?$/u.test(count!) ? 1 : Number(count));
    if (/^(?:jour|day)/u.test(unit!)) span(today + shift);
    else if (/^(?:semaine|week)/u.test(unit!)) span(today + 7 * shift, undefined, 3);
    else if (/^mo/u.test(unit!)) span(day(year, month + shift, then.getUTCDate()), undefined, 7);
    else { span(day(year + shift, month, then.getUTCDate()), undefined, 31); inYear(year + shift); }
  }
  const monday = today - (then.getUTCDay() + 6) % 7;
  for (const [form, unit, step] of PERIODS) if (form.test(text)) {
    if (unit === "week") span(monday + 7 * step, monday + 7 * step + 6);
    else if (unit === "month") span(day(year, month + step, 1), day(year, month + step + 1, 0), 0);
    else inYear(year + step);
  }
  if (/(?<!\p{L})(?:fin (?:de l['’]|d['’])?année|end of (?:the |this )?year|year[- ]end)(?!\p{L})/u.test(text)) dates.push({ year, month: 12, day: 31 });
  // « Lundi » : celui d'avant ou l'un des deux suivants.
  for (const name of text.match(/\p{L}+/gu) ?? []) if (WEEKDAYS.has(name)) span(today - 7, today + 14, 0, { weekday: WEEKDAYS.get(name)! });
  if (/(?<!\p{L})week-?end(?!\p{L})/u.test(text)) for (const weekday of [6, 0]) span(today - 7, today + 14, 0, { weekday });
  for (const [, rank, next] of text.matchAll(RANK)) if (!next || !MONTHS.has(next)) span(today - 31, today + 45, 0, { day: Number(rank) });
}

/** « Deux ans et demi », « 8 heures et demie », « une demi-heure », « 8 h du soir ». */
function halves(text: string, { keys }: Source, measured: (count: string, unit: string) => void): void {
  for (const [, count, word] of [...text.matchAll(/(?<![\p{N}.,])(\d{1,4}) (\p{L}+) et demie?(?!\p{L})/gu), ...text.matchAll(/(?<![\p{N}.,])(\d{1,4}) and a half (\p{L}+)/gu)]) {
    const unit = MEASURES.get(word!);
    if (!unit) continue;
    keys.add(`n:${count}.5`);
    measured(`${count}.5`, unit);
    if (unit === "h" && Number(count) < 24) keys.add(`t:${count}:30`);
  }
  for (const [form, minutes] of [[/(?<!\p{L})(?:demi-heure|half[- ](?:an[- ])?hour)(?!\p{L})/u, "30"], [/(?<!\p{L})(?:quart d['’]heure|quarter of an hour)(?!\p{L})/u, "15"]] as const) if (form.test(text)) { keys.add(`n:${minutes}`); measured(minutes, "min"); }
  for (const [, hour, minute] of text.matchAll(/(?<![\p{N}.,])(\d{1,2}) ?h(?:eures?)? ?(\d\d)? (?:du soir|de l['’]après-midi)(?!\p{L})/gu)) if (Number(hour) < 12) keys.add(`t:${Number(hour) + 12}:${minute ?? "00"}`);
}

/** `near` : date de chaque source, dans le même ordre. */
function source(texts: readonly string[], near: readonly string[] = []): Source {
  const found: Source = { text: "", keys: new Set(), dates: [], spans: [], years: new Set(), units: new Map() }, { keys, dates } = found;
  const measured = (count: string, unit: string) => { found.units.set(count, (found.units.get(count) ?? new Set()).add(unit)); };
  for (const [index, raw] of texts.entries()) {
    const cased = digitsOf(raw.normalize("NFC")), text = cased.toLowerCase();
    // L'original aussi : une adresse ou un nom s'y lit tel quel.
    found.text += `${text}\n${raw.normalize("NFC").toLowerCase()}\n`;
    for (const { count, unit } of measures(cased)) measured(count, unit);
    halves(text, found, measured);
    for (const { ways } of claims(raw, 0)) for (const way of ways) {
      for (const key of way.keys ?? []) {
        keys.add(key);
        // Dans « localhost:5433 », le port est dit aussi ; dans « 3.14.2 », la version 3.14.
        if (key.startsWith("=")) for (const part of key.slice(1).split(/[^\p{L}\p{N}.]+/u)) {
          if (/^v?\d+(?:\.\d+)?$/u.test(part)) keys.add(number(part.replace("v", "")));
          const [, major, minor] = /^v?(\d+)\.(\d+)\.\d+$/u.exec(part) ?? [];
          if (major) { keys.add(number(major)); keys.add(number(`${major}.${minor}`)); }
        }
        if (key.startsWith("t:")) for (const part of key.slice(2).split(":")) keys.add(number(part));
      }
      if (!way.date) continue;
      dates.push(way.date);
      for (const part of [way.date.year, way.date.day]) if (part !== undefined) keys.add(`n:${part}`);
    }
    for (const name of text.match(/\p{L}+/gu) ?? []) {
      const month = MONTHS.get(name);
      if (month && !COMMON.has(name)) dates.push({ month });
    }
    for (const form of SHARED) for (const { groups } of text.matchAll(form)) {
      const month = MONTHS.get(groups!.name!);
      if (month && !COMMON.has(groups!.name!)) dates.push(...groups!.days!.match(/\d+/gu)!.map(day => ({ month, day: Number(day), ...(groups!.year ? { year: Number(groups!.year) } : {}) })).filter(real));
    }
    for (const [, part, name] of text.matchAll(ABOUT)) {
      const month = MONTHS.get(name!);
      if (month) dates.push(...(/^(?:fin|late|end)/u.test(part!) ? month === 2 ? [28, 29] : [new Date(Date.UTC(2028, month, 0)).getUTCDate()] : [/^mi/u.test(part!) ? 15 : 1]).map(day => ({ month, day })));
    }
    if (/(?<!\p{L})(?:noël|christmas|xmas)(?!\p{L})/u.test(text)) dates.push({ month: 12, day: 25 });
    if (/(?<!\p{L})(?:nouvel an|jour de l['’]an|new year['’]s day)(?!\p{L})/u.test(text)) dates.push({ month: 1, day: 1 });
    if (/(?<![\p{L}-])(?:midi|noon)(?!\p{L})/u.test(text)) keys.add("t:12:00");
    if (/(?<!\p{L})(?:minuit|midnight)(?!\p{L})/u.test(text)) keys.add("t:0:00");
    if (near[index] !== undefined) relative(text, near[index], found);
  }
  return found;
}

const distance = (date: Day, near: string) => Math.abs(Date.UTC(date.year!, date.month - 1, date.day ?? 15) - Date.parse(near)) / DAY;
/** `near` : dates des sources. Une année tue, ou un « lundi prochain », s'y complète. */
function dated(date: Day, { dates, spans, years }: Source, near: readonly string[]): boolean {
  if (dates.some(known => known.month === date.month && (date.day === undefined || known.day === date.day)
    && (date.year === undefined || known.year === date.year || known.year === undefined && (years.has(date.year) || near.some(at => distance(date, at) <= 366))))) return true;
  const possible = date.year === undefined ? near.flatMap(at => [-1, 0, 1].map(shift => Number(at.slice(0, 4)) + shift)) : [date.year];
  return possible.some(year => {
    const first = Date.UTC(year, date.month - 1, date.day ?? 1) / DAY, last = date.day === undefined ? Date.UTC(year, date.month, 0) / DAY : first;
    return spans.some(({ from, to, weekday, day }) => last >= from && first <= to
      && (date.day === undefined || (weekday === undefined || new Date(first * DAY).getUTCDay() === weekday) && (day === undefined || day === date.day)));
  });
}
function said(claim: Claim, from: Source, near: readonly string[]): boolean {
  const literal = (key: string) => new RegExp(`(?<![\\p{L}\\p{N}]|\\p{N}[.,])${key.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|[.,]\\p{N})`, "u").test(from.text);
  return claim.ways.some(way => way.date ? dated(way.date, from, near) : way.keys!.every(key => from.keys.has(key) || key.startsWith("=") && literal(key)));
}

const NEUF = /(?<![\p{L}\p{N}-]|(?:vingt|trente|quarante|cinquante|soixante|cent) )neuf(?![\p{L}-])(?=(?:[ \u00a0\u202f](\p{L}+))?)/giu;
/** « -10 % » et « 10 % » se contredisent, sauf quand la phrase dit la baisse en mots : « remise de 10 % ». */
const SIGNED = new RegExp(`(?<![\\p{L}\\p{N}_/@:~.,)-]|\\p{N}${SPACE})([-−]?)${SPACE}?(\\d+(?:[.,]\\d+)?)${SPACE}?([%°€$£])`, "gu");
const FALLING = /(?<!\p{L})(?:moins|minus|négati\p{L}+|negative|sous|below|baiss\p{L}+|remise|rabais|réduction|réduit\p{L}*|perte|perd\p{L}*|recul\p{L}*|chut\p{L}+|discount|off|drop\p{L}*|down|decrease\p{L}*|loss|lost|fell|cut)(?!\p{L})/iu;
function signs(text: string): Map<string, { text: string; signs: Set<string> }> {
  const found = new Map<string, { text: string; signs: Set<string> }>();
  for (const [whole, sign, count, unit] of text.matchAll(SIGNED)) {
    const key = `${digits(amount(count!))}${unit}`, item = found.get(key) ?? { text: whole.trim(), signs: new Set() };
    found.set(key, { ...item, signs: item.signs.add(sign ? "-" : "+") });
  }
  return found;
}

/** Première valeur de `text` qu'aucune source ne dit. `near` : dates de ces sources. */
export function invented(text: string, sources: readonly string[], near: readonly string[] = []): string | undefined {
  const from = source(sources, near);
  // « Un serveur neuf » n'en compte pas neuf : le mot n'est un nombre que devant une unité.
  const judged = text.normalize("NFC").replace(NEUF, (word, next: string | undefined) => next && MEASURES.has(next.toLowerCase()) ? word : "nouveau");
  const known = FALLING.test(text) || sources.some(source => FALLING.test(source)) ? new Map() as ReturnType<typeof signs> : signs(sources.join("\n"));
  return claims(judged, 3).find(claim => !said(claim, from, near))?.text
    ?? [...signs(text)].find(([key, item]) => known.has(key) && ![...item.signs].some(sign => known.get(key)!.signs.has(sign)))?.[1].text
    // Un nombre dit avec une autre unité n'est pas la même valeur. Dit sans unité, il passe : « ports 80 et 443 », « 3 réplicas ».
    // « Deux », lui, ne se vérifie que devant une unité : « les deux serveurs » se dit aussi de deux serveurs nommés.
    ?? measures(digitsOf(judged, 2)).find(({ count, unit }) => from.units.has(count) ? !from.units.get(count)!.has(unit) : count === "2" && !from.keys.has("n:2"))?.text;
}
/** Première valeur des sources que `text` ne dit plus. */
export function lost(text: string, sources: readonly string[]): string | undefined {
  const from = source([text]);
  return sources.flatMap(text => claims(text)).find(claim => !said(claim, from, []))?.text;
}
