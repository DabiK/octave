// Remet en chiffres les nombres d'un texte avant de comparer deux valeurs : « quatre-vingt-dix », « two dozen », « 1,5 million », « 5 M€ ».
// En français et en anglais. Une adresse ou un identifiant (« two-items.json ») reste tel quel.

/** Rangs. « Third-party » et « le premier » n'affirment pas un nombre. */
const RANKS: Record<string, number> = { premier: 1, première: 1, first: 1, deuxième: 2, troisième: 3, third: 3, quatrième: 4, fourth: 4, cinquième: 5, fifth: 5, sixième: 6, sixth: 6, septième: 7, seventh: 7, huitième: 8, eighth: 8, neuvième: 9, ninth: 9, dixième: 10, tenth: 10 };
const SMALL: Record<string, number> = { zéro: 0, zero: 0, un: 1, une: 1, one: 1, deux: 2, two: 2, trois: 3, three: 3, quatre: 4, four: 4, cinq: 5, five: 5, six: 6, sept: 7, seven: 7, huit: 8, eight: 8, neuf: 9, nine: 9,
  dix: 10, ten: 10, onze: 11, eleven: 11, douze: 12, twelve: 12, treize: 13, thirteen: 13, quatorze: 14, fourteen: 14, quinze: 15, fifteen: 15, seize: 16, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  vingt: 20, vingts: 20, twenty: 20, trente: 30, thirty: 30, quarante: 40, forty: 40, cinquante: 50, fifty: 50, soixante: 60, sixty: 60, septante: 70, seventy: 70, eighty: 80, huitante: 80, octante: 80, nonante: 90, ninety: 90,
  ...RANKS };
const TIMES: Record<string, number> = { cent: 100, cents: 100, hundred: 100, douzaine: 12, douzaines: 12, dozen: 12 };
const SCALES: Record<string, number> = { mille: 1e3, thousand: 1e3, million: 1e6, millions: 1e6, milliard: 1e9, milliards: 1e9, billion: 1e9, billions: 1e9 };
/** Au pluriel, ils ne comptent qu'après un nombre : « des millions d'euros » n'est pas une valeur. */
const PLURAL = new Set(["cents", "douzaines", "millions", "milliards", "billions"]);
const known = (word: string) => Object.hasOwn(SMALL, word) || Object.hasOwn(TIMES, word) || Object.hasOwn(SCALES, word);

const SPACE = "[ \\u00a0\\u202f]", EDGE = "(?<![\\p{L}\\p{N}_/@:~.-])", END = "(?![\\p{L}\\p{N}_/@:~]|[.-]\\p{L})";
const NAMES = [SMALL, TIMES, SCALES].flatMap(Object.keys).sort((a, b) => b.length - a.length).join("|");
const RUN = new RegExp(`${EDGE}(?:${NAMES})(?:(?:${SPACE}|-)(?:(?:et|and)(?:${SPACE}|-))?(?:${NAMES}))*${END}`, "giu");
const AMOUNT = `(\\d+(?:[.,\\u00a0\\u202f ]\\d{1,3}){0,5})`, MONEY = "(?:€|\\$|£|eur|euros?|usd|dollars?|chf)(?![\\p{L}\\p{N}])";
const TENS: Record<string, number> = { diz: 10, quinz: 15, vingt: 20, trent: 30, quarant: 40, cinquant: 50, soixant: 60, cent: 100 };
const LETTERS: Record<string, number> = { k: 1e3, m: 1e6, md: 1e9, mds: 1e9, mrd: 1e9, bn: 1e9, b: 1e9 };

/** Valeurs d'une suite de mots : « dix-sept » en fait une, « trois quatre » deux. */
function values(run: string): number[] {
  const found: number[] = [];
  let total = 0, part = 0, open = false;
  const close = () => { if (open) found.push(total + part); total = part = 0; open = false; };
  for (const word of run.toLowerCase().split(/[\s-]+/u)) {
    if (word === "et" || word === "and" || !known(word)) continue;
    if (Object.hasOwn(SCALES, word)) { if (!open && PLURAL.has(word)) return []; total += (part || 1) * SCALES[word]!; part = 0; open = true; continue; }
    if (Object.hasOwn(TIMES, word)) { if (!open && PLURAL.has(word)) return []; if (part % 100 === 0 && part) close(); part = part - part % 100 + (part % 100 || 1) * TIMES[word]!; open = true; continue; }
    const value = SMALL[word]!, rest = part % 100;
    // Quatre-vingts, soixante-dix, quatre-vingt-onze, vingt et un, dix-sept.
    if (rest === 4 && (word === "vingt" || word === "vingts")) part += 76;
    else if (!open || rest === 0 || rest >= 20 && rest % 10 === 0 && value < 10 && value > 0 || (rest === 60 || rest === 80) && value >= 10 && value < 20 || rest === 10 && value >= 7 && value < 10) part += value;
    else { close(); part = value; }
    open = true;
  }
  close();
  return found;
}

/** « 1 500 », « 1,5 », « 1.500 » : un séparateur suivi de trois chiffres groupe, sinon c'est une décimale. */
export function amount(text: string): number {
  const plain = text.replace(/[ \u00a0\u202f'’]/g, "");
  return Number(/^\d{1,3}(?:[.,]\d{3})+$/.test(plain) ? plain.replace(/[.,]/g, "") : plain.replace(",", "."));
}
export const digits = (value: number) => Number.isFinite(value) ? String(Math.round(value * 1e4) / 1e4) : "";
const scaled = (whole: string, count: string, factor: number) => digits(amount(count) * factor) || whole;

/**
 * `least` : plus petit nombre en lettres à remplacer. Une affirmation ne se juge pas sur un « deux » : « les deux serveurs » se dit
 * aussi de deux serveurs que la source nomme.
 */
export function digitsOf(text: string, least = 0): string {
  return text
    .replace(/(?:pour|per)[ -]?cent(?!\p{L})/giu, "%")
    // « Une vingtaine » : vingt, comme « environ 20 ».
    .replace(/(?<!\p{L})(?:une )?(diz|quinz|vingt|trent|quarant|cinquant|soixant|cent)aine(?!\p{L})/giu, (_, stem: string) => String(TENS[stem.toLowerCase()]))
    .replace(new RegExp(`(?<![\\p{L}\\p{N}_/@:~.,-])${AMOUNT}${SPACE}?(mille|thousand|millions?|milliards?|billions?)(?!\\p{L})`, "giu"), (whole, count: string, scale: string) => scaled(whole, count, SCALES[scale.toLowerCase()]!))
    .replace(new RegExp(`(?<![\\p{L}\\p{N}_/@:~.,-])${AMOUNT}${SPACE}?(k|mds?|mrd|m|bn|b)(?=${SPACE}?${MONEY})`, "giu"), (whole, count: string, letter: string) => `${scaled(whole, count, LETTERS[letter.toLowerCase()]!)} `)
    .replace(new RegExp(`(?<=[$€£]${SPACE}?)${AMOUNT}${SPACE}?(k|m|bn|b)(?![\\p{L}\\p{N}])`, "giu"), (whole, count: string, letter: string) => scaled(whole, count, LETTERS[letter.toLowerCase()]!))
    .replace(new RegExp(`(?<![\\p{L}\\p{N}_/@:~.,-])(\\d+(?:[.,]\\d+)?)k(?![\\p{L}\\p{N}_/@:~-])`, "giu"), (whole, count: string) => scaled(whole, count, 1e3))
    // 100M : en capitale et collé, des millions. « 100 m » reste une longueur.
    .replace(new RegExp(`(?<![\\p{L}\\p{N}_/@:~.,-])(\\d+(?:[.,]\\d+)?)M(?![\\p{L}\\p{N}_/@:~-])`, "gu"), (whole, count: string) => scaled(whole, count, 1e6))
    .replace(RUN, (run: string, at: number, whole: string) => {
      const found = values(run), name = run.toLowerCase();
      if (least > 0 && Object.hasOwn(RANKS, name) && RANKS[name]! < 10) return run;
      // « 12 sept 2026 », « sept. » : le mois, pas le nombre.
      if (/^sept$/iu.test(run) && (/\d[ \u00a0]$/u.test(whole.slice(0, at)) || /^(?:\.|[ \u00a0]\d)/u.test(whole.slice(at + run.length)))) return run;
      return found.length && (found.length > 1 ? least === 0 : found[0]! >= least) ? found.map(digits).join(", ") : run;
    });
}
