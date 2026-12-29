import { backgroundAnsi, foregroundAnsi, parseColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { MarkdownTheme, RgbColor, SelectListTheme } from "@earendil-works/pi-tui";

/** État d'un agent, d'une cellule ou d'un lot. L'écran le dit toujours par une forme et un mot, jamais par la seule couleur. */
export type Tone = "running" | "done" | "needs" | "failed" | "closed";
export type Scheme = "dark" | "light";
type Colors = Record<Tone | "muted" | "line", string> & { raised?: string; added?: string; removed?: string };

const PALETTES: Record<Scheme | "unknown", Colors> = {
  dark: { muted: "#A5A59D", line: "#66665F", running: "#A5A3FF", done: "#4CC38A", needs: "#EFB06C", failed: "#FF8A77", closed: "#A5A59D", raised: "#20201E", added: "#11241A", removed: "#2B1714" },
  light: { muted: "#6A6A66", line: "#A8A8A2", running: "#5B57D6", done: "#1F7A50", needs: "#A8420F", failed: "#B3372F", closed: "#6A6A66", raised: "#EFEFEB", added: "#E6F4EA", removed: "#FBE9E7" },
  // Fond inconnu : des teintes moyennes, lisibles sur clair comme sur sombre, et aucun fond posé.
  unknown: { muted: "#767676", line: "#767676", running: "#7C78E0", done: "#2E8F5E", needs: "#B26A1B", failed: "#D0503F", closed: "#767676" },
};
/** Seize couleurs : celles que la personne a réglées dans son terminal. */
const ANSI: Record<Tone | "muted" | "line", number> = { muted: 90, line: 90, running: 35, done: 32, needs: 33, failed: 31, closed: 90 };

const DOTS = { running: "⣷⣯⣟⡿⢿⣻⣽⣾", done: "⠶", needs: "⠿", failed: "⠭", closed: "⠤", rule: "⠒", bar: "⡇", full: "⣿", empty: "⣀", mark: "›", frame: "─│╭╮╰╯", brand: "⢎⡱ ", more: "…", up: "↑", down: "↓", left: "←", right: "→", dot: "·", secret: "•" };
/** Les mêmes signes pour une console sans Unicode. */
const PLAIN: typeof DOTS = { running: "|/-\\", done: "o", needs: "?", failed: "x", closed: "-", rule: "-", bar: ":", full: "#", empty: ".", mark: ">", frame: "-|++++", brand: "", more: "...", up: "Up", down: "Down", left: "Left", right: "Right", dot: "-", secret: "*" };

/** Signes de ponctuation et de cadre que l'écran, l'éditeur ou un tableau peuvent encore porter, un pour un pour ne pas décaler les colonnes. */
const FALLBACK: Record<string, string> = { "·": "-", "•": "*", "…": "~", "≈": "~", "–": "-", "—": "-", "“": '"', "”": '"', "‘": "'", "’": "'", "›": ">", "→": ">", "←": "<", "↑": "^", "↓": "v",
  "─": "-", "━": "-", "│": "|", "┃": "|" };

type Level = "none" | "16" | "256" | "truecolor";
type Env = Record<string, string | undefined>;

function colorLevel(env: Env): Level {
  const term = env.TERM ?? "";
  // https://no-color.org : une valeur vide ne compte pas.
  if (env.NO_COLOR || term === "dumb") return "none";
  if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? "") || /-direct$/.test(term)) return "truecolor";
  return /256color|kitty|ghostty|alacritty|wezterm/.test(term) ? "256" : "16";
}
function unicode(env: Env): boolean {
  if (env.OCTAVE_ASCII && env.OCTAVE_ASCII !== "0") return false;
  if (env.TERM === "linux") return false;
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  // Sans réglage du tout, le terminal décide : seul un codage annoncé et différent d'UTF-8 fait changer les signes.
  return !locale || /utf-?8/i.test(locale) || (process.platform === "darwin" && !/iso|ascii/i.test(locale));
}

/** Couleurs, signes et cadence de l'écran, selon ce que le terminal sait montrer. */
export class ChatTheme {
  private readonly level: Level;
  /** Réglage de la personne ; `auto` suit le fond du terminal. */
  choice: "auto" | Scheme = "auto";
  private detected?: Scheme;
  symbols: typeof DOTS;
  motion: boolean;
  /** Par SSH, chaque image est un aller : une par seconde suffit à montrer que le tour vit. */
  readonly remote: boolean;

  constructor(env: Env = process.env) {
    this.level = colorLevel(env);
    this.symbols = unicode(env) ? DOTS : PLAIN;
    this.remote = !!(env.SSH_CONNECTION || env.SSH_TTY);
    this.motion = true;
    if (env.OCTAVE_THEME === "dark" || env.OCTAVE_THEME === "light") this.choice = env.OCTAVE_THEME;
    // « 15;0 » : texte clair sur fond noir. La réponse du terminal, si elle vient, l'emporte.
    const background = /;(\d{1,2})$/.exec(env.COLORFGBG ?? "")?.[1];
    if (background !== undefined) this.detected = [7, 15].includes(Number(background)) ? "light" : "dark";
  }
  get scheme(): Scheme | undefined { return this.choice === "auto" ? this.detected : this.choice; }
  get ascii(): boolean { return this.symbols === PLAIN; }
  set ascii(value: boolean) { this.symbols = value ? PLAIN : DOTS; }
  /** Dernier passage avant l'écran. Les lettres accentuées restent : seuls les signes que la console ne dessine pas changent. */
  plain(text: string): string { return this.ascii ? text.replace(/[·•…≈–—“”‘’›→←↑↓\u2500-\u257f]/g, sign => FALLBACK[sign] ?? "+") : text; }
  /** Intervalle entre deux images d'un tour en cours. */
  get tick(): number { return this.motion && !this.remote ? 200 : 1000; }
  /** Vrai si connaître le fond du terminal change l'affichage : avec seize couleurs, la personne a déjà réglé les siennes. */
  get asksBackground(): boolean { return this.level === "256" || this.level === "truecolor"; }
  setBackground({ r, g, b }: RgbColor): void { this.detected = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? "dark" : "light"; }

  private get colors(): Colors { return PALETTES[this.scheme ?? "unknown"]; }
  private paint(name: Tone | "muted" | "line", text: string): string {
    if (this.level === "none" || !text) return text;
    const open = this.level === "16" ? `\x1b[${ANSI[name]}m` : foregroundAnsi(parseColor(this.colors[name]), this.level === "truecolor" ? "truecolor" : "256color");
    // La fermeture ne touche que la couleur du texte : un fond posé autour reste en place.
    return `${open}${text.replaceAll("\x1b[39m", open)}\x1b[39m`;
  }
  readonly muted = (text: string): string => this.paint("muted", text);
  readonly line = (text: string): string => this.paint("line", text);
  readonly bold = (text: string): string => `\x1b[1m${text}\x1b[22m`;
  tone(tone: Tone, text: string): string { return this.paint(tone, text); }
  /** Ligne sur fond relevé. Sans couleur ou sans fond connu, le signe et le gras portent seuls la sélection. */
  raise(text: string, width: number, kind: "raised" | "added" | "removed" = "raised"): string {
    const row = truncateToWidth(text, width, "", true), color = this.colors[kind];
    if (!color || this.level === "none" || this.level === "16") return row;
    const open = backgroundAnsi(parseColor(color), this.level === "truecolor" ? "truecolor" : "256color");
    return `${open}${row.replaceAll("\x1b[0m", `\x1b[0m${open}`)}\x1b[49m`;
  }
  /** Le signe d'un état. Celui d'un tour en cours tourne, sauf si les animations sont coupées. */
  mark(tone: Tone): string {
    const frames = [...this.symbols[tone]];
    return this.tone(tone, tone === "running" && this.motion ? frames[Math.floor(Date.now() / this.tick) % frames.length]! : frames[0]!);
  }
  rule(width: number): string { return this.line(this.symbols.rule.repeat(Math.max(0, width))); }
  gauge(percent: number, width: number): string {
    // Une part non nulle se voit : elle prend au moins un cran.
    const full = Math.min(width, Math.max(percent > 0 ? 1 : 0, Math.round(width * percent / 100)));
    return this.symbols.full.repeat(full) + this.line(this.symbols.empty.repeat(width - full));
  }
  /** Bord haut ou bas d'un cadre, avec un texte à gauche et un à droite s'il y a la place. */
  edge(side: "top" | "bottom", width: number, left = "", right = "", color = this.line): string {
    const [h, , tl, tr, bl, br] = [...this.symbols.frame] as [string, string, string, string, string, string];
    let room = width - 2, start = "", end = "";
    if (right && visibleWidth(right) + 6 <= room) { end = ` ${right} ` + color(h); room -= visibleWidth(right) + 3; }
    if (left && visibleWidth(left) + 4 <= room) { start = color(h) + ` ${left} `; room -= visibleWidth(left) + 3; }
    return color(side === "top" ? tl : bl) + start + color(h.repeat(Math.max(0, room))) + end + color(side === "top" ? tr : br);
  }
  framed(text: string, width: number, color = this.line): string {
    const side = color([...this.symbols.frame][1]!);
    return side + truncateToWidth(text, Math.max(0, width - 2), "", true) + side;
  }
  /** Texte à gauche, repère à droite. Le repère cède la place quand elle manque, pas le texte. */
  split(left: string, right: string, width: number): string {
    const free = width - visibleWidth(right), { more } = this.symbols;
    if (!right || free < Math.min(24, visibleWidth(left) + 1)) return truncateToWidth(left, width, more, true);
    return truncateToWidth(left, free - 1, more, true) + " " + right;
  }

  get markdown(): MarkdownTheme {
    const { muted, bold } = this;
    return { heading: bold, link: bold, linkUrl: muted, code: bold, codeBlock: s => s, codeBlockBorder: muted, quote: muted, quoteBorder: muted, hr: muted, listBullet: muted, bold,
      italic: s => `\x1b[3m${s}\x1b[23m`, strikethrough: s => `\x1b[9m${s}\x1b[29m`, underline: s => `\x1b[4m${s}\x1b[24m` };
  }
  get list(): SelectListTheme {
    const { muted, bold } = this;
    return { selectedPrefix: bold, selectedText: bold, description: muted, scrollInfo: muted, noMatch: () => muted("No match") };
  }
}

/** Durée lisible : « 0.3 s », « 18 s », « 2 min 14 s », « 3 h 05 min ». */
export function formatDuration(ms: number): string {
  if (ms < 9950) return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
  return formatElapsed(ms);
}
/** Temps qui court : à la seconde, pour ne pas faire trembler l'écran. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${String(minutes % 60).padStart(2, "0")} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}
/** Il y a combien de temps, au plus court. */
export function formatAgo(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} d ago`;
}
export const formatCount = (value: number): string => value.toLocaleString("en-US");
