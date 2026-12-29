import { Text, visibleWidth } from "@earendil-works/pi-tui";
import { terminalText } from "./chat-cells.ts";
import type { Branch, ChatSource } from "./chat-source.ts";
import type { ContextPartId } from "./context-breakdown.ts";
import { formatCount, formatElapsed } from "./chat-theme.ts";
import type { ChatTheme, Tone } from "./chat-theme.ts";
import type { QuotaWindow } from "./provider-usage.ts";

/** Une ligne d'écran ; `action` au clic, `anchor` pour garder sa place quand le fil grandit. */
export interface Row { text: string; action?: () => void; zone?: "thread" | "panel"; anchor?: string }

const plain = (text: string): Row => ({ text });
export const wrap = (text: string, width: number): string[] => new Text(terminalText(text), 0, 0).render(Math.max(1, width)) as string[];
/** Texte où un nom et son explication se suivent en deux colonnes : la suite d'une ligne longue reste sous l'explication. */
export function wrapTable(text: string, width: number, name: (text: string) => string): string[] {
  return terminalText(text).split("\n").flatMap(line => {
    const lead = /^\S.{0,14}?\s{2,}(?=\S)/.exec(line)?.[0];
    if (!line.trim()) return "";
    if (!lead || width < lead.length + 12) return wrap(line, width);
    return wrap(line.slice(lead.length), width - lead.length).map((part, i) => (i ? " ".repeat(lead.length) : name(lead)) + part);
  });
}
const plural = (count: number, one: string) => `${formatCount(count)} ${one}${count === 1 ? "" : "s"}`;

/** Portions regroupées comme une personne les reconnaît : ce qu'elle a écrit, ce que Python a rendu, ce que l'hôte ajoute. */
const PARTS: { label: string; ids: ContextPartId[] }[] = [
  { label: "Cells", ids: ["tool_calls", "tool_results"] }, { label: "Messages", ids: ["user", "assistant"] }, { label: "Reasoning", ids: ["thinking"] },
  { label: "Instructions", ids: ["system"] }, { label: "Tool description", ids: ["tools"] }, { label: "Summary", ids: ["summary"] },
];

function quota(window: QuotaWindow, now: number): { percent?: number; text: string } | undefined {
  const { limit, remaining, usedPercent } = window, resets = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
  const reset = !Number.isFinite(resets) ? "" : resets <= now ? ", reset due" : `, resets in ${formatElapsed(resets - now).replace(/ \d\d s$/, "")}`;
  if (usedPercent !== undefined) return { percent: usedPercent, text: `${Math.round(usedPercent)}%${reset}` };
  if (limit && remaining !== undefined) return { percent: 100 - remaining / limit * 100, text: `${formatCount(remaining)} left${reset}` };
  return remaining === undefined ? undefined : { text: `${formatCount(remaining)} left${reset}` };
}

export function contextRows({ context, usage }: Awaited<ReturnType<ChatSource["context"]>>, spent: string | undefined, width: number, theme: ChatTheme, now = Date.now()): Row[] {
  const { muted, bold } = theme, rows: Row[] = [];
  rows.push(plain(theme.split(`${bold(`${context.percent}%`)} ${muted(`${formatCount(context.tokens)} of ${formatCount(context.window)} tokens`)}`, "", width)));
  rows.push(plain(theme.gauge(context.percent, width)));
  const { compactAt } = context.compaction;
  if (compactAt && context.window) rows.push(plain(muted(`Compacts by itself at ${Math.round(compactAt / context.window * 100)}%`)));
  const total = context.parts.reduce((sum, part) => sum + part.tokens, 0), bar = width >= 52 ? 10 : 0;
  // Le total vient du fournisseur, le détail est estimé : ramener les portions au total évite deux comptes contradictoires.
  const scale = context.source === "usage" && total > 0 ? context.tokens / total : 1;
  const parts = PARTS.map(({ label, ids }) => ({ label, tokens: Math.round(scale * context.parts.filter(part => ids.includes(part.id)).reduce((sum, part) => sum + part.tokens, 0)) }))
    .filter(part => part.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  if (parts.length) rows.push(plain(""));
  for (const part of parts) rows.push(plain(theme.split(part.label.padEnd(18) + (bar ? theme.gauge(part.tokens / Math.max(1, context.tokens) * 100, bar) : ""), muted(`≈ ${formatCount(part.tokens)}`), width)));
  for (const provider of usage?.providers ?? []) {
    const windows = [...(provider.limits?.windows ?? []), ...(provider.quota?.windows ?? [])].flatMap(window => { const read = quota(window, now); return read ? [{ label: window.label, ...read }] : []; });
    if (!windows.length && !provider.quota?.reason) continue;
    rows.push(plain(""), plain(bold(`Limits · ${provider.id}`)));
    for (const { label, percent, text } of windows) rows.push(plain(theme.split(terminalText(label).slice(0, 26).padEnd(18) + (bar && percent !== undefined ? theme.gauge(percent, bar) : ""), muted(text), width)));
    if (!windows.length) rows.push(...wrap(provider.quota!.reason!, width).map(text => plain(muted(text))));
  }
  if (spent) rows.push(plain(""), plain(bold("Used so far")), ...wrap(spent, width).map(text => plain(muted(text))));
  return rows;
}

const time = (iso: string) => { const at = new Date(iso); return Number.isFinite(at.getTime()) ? at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : ""; };

export function lotRows({ coordination, events }: Awaited<ReturnType<ChatSource["lots"]>>, nameOf: (id: string) => string, width: number, theme: ChatTheme): Row[] {
  const { muted, bold } = theme, rows: Row[] = [];
  const section = (title: string) => { if (rows.length) rows.push(plain("")); rows.push(plain(bold(title))); };
  for (const { name, lots } of coordination.lots) {
    if (!lots.length) continue;
    section(`Lots in ${name}`);
    for (const lot of lots) rows.push(plain(theme.split(`${theme.mark(lot.owner === null ? "closed" : "running")} ${terminalText(lot.title ?? lot.id)}`, muted(lot.owner === null ? "available" : nameOf(lot.owner)), width)));
  }
  const progress = Object.entries(coordination.progress);
  if (progress.length) { section("Progress"); for (const [id, text] of progress) rows.push(...wrap(`${nameOf(id)}: ${text}`, width).map(plain)); }
  // Les derniers échanges suffisent à comprendre où en est l'équipe ; les agents gardent la liste entière.
  const recent = coordination.messages.slice(-5);
  if (recent.length) section(coordination.messages.length > recent.length ? `Last ${recent.length} of ${coordination.messages.length} messages` : "Messages");
  for (const { from, to, text, receivedAt } of recent) rows.push(plain(theme.split(`${nameOf(from)} ${muted(`to ${nameOf(to)}`)}`, muted(time(receivedAt)), width)), ...wrap(text, width - 2).map(line => plain(`  ${line}`)));
  const reminders = Object.entries(coordination.reminders).flatMap(([id, list]) => list.map(item => ({ id, message: item.message })));
  if (reminders.length) { section("Reminders"); for (const { id, message } of reminders) rows.push(...wrap(`${nameOf(id)}: ${message}`, width).map(plain)); }
  if (events?.schedules.length) {
    section("Scheduled");
    for (const schedule of events.schedules) rows.push(plain(theme.split(terminalText(schedule.text).replace(/\s+/g, " "), muted(new Date(schedule.next).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })), width)));
  }
  if (events?.eventCount) section(plural(events.eventCount, "event") + " waiting");
  return rows.length ? rows : wrap("Nothing shared yet. Lots, team messages, reminders and schedules appear here when agents use them.", width).map(text => plain(muted(text)));
}

const branchTone = (branch: Branch): Tone => branch.running ? "running" : ["error", "failed", "blocked"].includes(branch.status) ? "failed" : ["cancelled", "canceled"].includes(branch.status) ? "closed" : "done";

export function branchRows(branches: readonly Branch[], selected: number, width: number, theme: ChatTheme, open: (index: number) => void): Row[] {
  if (!branches.length) return wrap("No isolated branch. When a worker edits its own copy of the project, its changes wait here for you to merge or discard.", width).map(text => plain(theme.muted(text)));
  return branches.map((branch, i) => {
    const text = theme.split(`${i === selected ? theme.symbols.mark : " "} ${theme.mark(branchTone(branch))} ${i === selected ? theme.bold(terminalText(branch.name)) : terminalText(branch.name)}`, theme.muted(branch.running ? "running" : branch.status), width);
    return { text: i === selected ? theme.raise(text, width) : text, action: () => open(i) };
  });
}

/** Diff unifié : le signe + ou − reste en tête de ligne, la couleur ne fait que l'appuyer. */
export function diffRows(patch: string, truncated: boolean, width: number, theme: ChatTheme): Row[] {
  if (!patch.trim()) return [plain(theme.muted("No change in this branch."))];
  const rows: Row[] = [];
  // Hors de l'en-tête d'un fichier, « --- » et « +++ » sont des lignes changées : les cacher tromperait la relecture.
  let heading = true;
  for (const line of terminalText(patch).trimEnd().split("\n")) {
    const file = /^diff --git a\/.* b\/(.*)$/.exec(line)?.[1];
    if (file) { heading = true; if (rows.length) rows.push(plain("")); rows.push(plain(theme.bold(file))); continue; }
    if (line.startsWith("@@")) heading = false;
    if (heading) { if (!/^(index |--- |\+\+\+ )/.test(line)) rows.push(...wrap(line, width).map(part => plain(theme.muted(part)))); continue; }
    const kind = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined;
    for (const part of wrap(line.replaceAll("\t", "    ") || " ", width)) {
      rows.push(plain(kind ? theme.raise(theme.tone(kind === "added" ? "done" : "failed", part), width, kind) : line.startsWith("@@") ? theme.muted(part) : part));
    }
  }
  if (truncated) rows.push(plain(""), plain(theme.muted("The end of this diff is cut. Ask the agent for the rest.")));
  return rows;
}

/** Aide des touches en bas d'écran : les dernières s'effacent quand la place manque, sauf la toute dernière. */
export function hintLine(hints: readonly (readonly [key: string, label: string])[], width: number, theme: ChatTheme): string {
  const shown = [...hints];
  const size = () => shown.reduce((sum, [key, label]) => sum + visibleWidth(key) + visibleWidth(label) + 1, 0) + 3 * (shown.length - 1);
  while (shown.length > 1 && size() > width) shown.splice(-2, 1);
  return shown.map(([key, label]) => `${theme.bold(key)} ${theme.muted(label)}`).join("   ");
}
