// Plan d'affichage d'un fil : les cellules se rangent sous l'étape que le modèle a nommée, et les étapes se replient en groupes.
// Fonctions pures : la vue ne fait que dessiner ce plan, sans modifier le fil du store.
import { stepTitle } from "../../../src/step-title.ts";
import { elapsed } from "../lib/format.ts";
import type { Cell, ThreadItem } from "./state.ts";

export type Thought = Extract<ThreadItem, { kind: "thinking" }>;
/** Un titre et les cellules sans titre qui le suivent. Sans titre, chaque cellule est une étape, avec la réflexion qui la précède. */
export interface Step { key: string; title?: string; thoughts: Thought[]; cells: Cell[] }
export interface Facts { cells: number; agents: number; failed: number; /** Cellules encore en cours, en arrière-plan. */ running: number; ms?: number }
export type Entry =
  | { kind: "item"; key: string; item: ThreadItem }
  | { kind: "step"; key: string; step: Step }
  /** `earlier` : étapes plus anciennes du travail en cours. `worked` : bloc de travail terminé. */
  | { kind: "fold"; key: string; label: "worked" | "earlier"; entries: Entry[]; facts: Facts };

/** Lignes ouvertes ou fermées par la personne, par clé d'étape, de cellule, de réflexion ou de groupe. */
export type Opened = Readonly<Record<string, boolean | undefined>>;

/** Étapes qui restent visibles pendant un tour : celle en cours et les quatre précédentes. */
const TRAIL = 5;

type Role = "work" | "quiet" | "landmark" | "boundary";
/**
 * `work` : cellules et réflexions. `quiet` : avis rangés avec le travail qui les entoure. `landmark` : repères visibles pendant
 * le tour, repliés ensuite avec le travail. `boundary` : ce qui ne se replie jamais et sépare deux blocs.
 */
function role(item: ThreadItem): Role {
  switch (item.kind) {
    case "cell": case "thinking": return "work";
    case "note": return item.quiet ? "quiet" : "boundary";
    case "assistant": case "delegation": case "handoff": return "landmark";
    case "compaction": return item.trigger === "user" ? "boundary" : "landmark";
    default: return "boundary";
  }
}

const asItem = (item: ThreadItem): Entry => ({ kind: "item", key: item.key, item });
const isStep = (entry: Entry) => entry.kind === "step";

/** Range les cellules et les réflexions d'une suite en étapes ; les avis gardent leur place entre elles. */
function stepsOf(items: ThreadItem[], cells: Record<string, Cell>): Entry[] {
  const entries: Entry[] = [];
  let last: Step | undefined;
  const open = (step: Step) => { entries.push({ kind: "step", key: step.key, step }); last = step; };
  for (const item of items) {
    if (item.kind === "thinking") {
      // Un nouvel essai du modèle répète son titre : c'est la même étape.
      if (item.title && last?.title === item.title) last.thoughts.push(item);
      else open({ key: item.key, ...(item.title ? { title: item.title } : {}), thoughts: [item], cells: [] });
    } else if (item.kind === "cell") {
      const cell = cells[item.cell];
      if (!cell) continue;
      if (last && (last.title || !last.cells.length)) last.cells.push(cell);
      else open({ key: item.key, thoughts: [], cells: [cell] });
    } else entries.push(asItem(item));
  }
  return entries;
}

function factsOf(entries: Entry[]): Facts {
  const cells: Cell[] = [], agents = new Set<string>();
  const read = (entry: Entry): void => {
    if (entry.kind === "fold") entry.entries.forEach(read);
    else if (entry.kind === "step") cells.push(...entry.step.cells);
    else if (entry.item.kind === "delegation" || entry.item.kind === "handoff") agents.add(entry.item.agentId);
  };
  entries.forEach(read);
  const end = cells.findLast(cell => cell.endedAt)?.endedAt;
  return { cells: cells.length, agents: agents.size, failed: cells.filter(cell => cell.status === "error").length,
    running: cells.filter(cell => cell.status === "running").length, ms: cells[0] && elapsed(cells[0].startedAt, end) };
}

const foldable = (entries: Entry[]) => entries.filter(isStep).length > 1;
/** La clé suit la première étape : un groupe garde son ouverture quand il grandit, puis quand son tour se termine. */
const group = (label: "worked" | "earlier", entries: Entry[]): Entry =>
  ({ kind: "fold", key: `fold:${entries.find(isStep)!.key}`, label, entries, facts: factsOf(entries) });
/** Un groupe n'existe que s'il replie au moins deux étapes : une seule se montre telle quelle. */
const fold = (label: "worked" | "earlier", entries: Entry[]): Entry[] => foldable(entries) ? [group(label, entries)] : entries;

/** Une réflexion qui dit autre chose que ses titres. */
export const hasProse = (thought: Thought): boolean => thought.text.split("\n").some(line => line.trim() && !stepTitle(line));

/** Clés de toutes les lignes d'une étape ou d'un groupe que la personne peut ouvrir. */
export function keysOf(entry: Entry): string[] {
  if (entry.kind === "item") return [];
  if (entry.kind === "fold") return [entry.key, ...entry.entries.flatMap(keysOf)];
  return [entry.key, ...entry.step.thoughts.map(thought => thought.key), ...entry.step.cells.map(cell => cell.key)];
}
/** Vrai si la personne a ouvert cette ligne ou une ligne qu'elle contient. */
export const holdsOpened = (entry: Entry, opened: Opened): boolean => keysOf(entry).some(key => opened[key]);

/** Travail en cours : les dernières étapes, précédées du groupe des plus anciennes. Une étape ouverte par la personne reste hors du groupe fermé. */
function trail(entries: Entry[], opened: Opened): Entry[] {
  const steps = entries.flatMap((entry, index) => isStep(entry) ? [index] : []);
  let from = steps.at(-TRAIL) ?? 0;
  const older = fold("earlier", entries.slice(0, from))[0];
  if (older?.kind === "fold" && !opened[older.key]) {
    const kept = entries.findIndex(entry => holdsOpened(entry, opened));
    if (kept >= 0) from = Math.min(from, kept);
  }
  return [...fold("earlier", entries.slice(0, from)), ...entries.slice(from)];
}

/** Suites d'étapes et repères d'un bloc, dans l'ordre. Un avis au bord d'une suite n'est entouré d'aucun travail : il reste à part. */
function partsOf(items: ThreadItem[], cells: Record<string, Cell>): Entry[][] {
  const parts: Entry[][] = [];
  let run: ThreadItem[] = [];
  const flush = () => {
    const first = run.findIndex(item => role(item) === "work"), last = run.findLastIndex(item => role(item) === "work");
    if (first < 0) parts.push(...run.map(item => [asItem(item)]));
    else parts.push(...run.slice(0, first).map(item => [asItem(item)]), stepsOf(run.slice(first, last + 1), cells), ...run.slice(last + 1).map(item => [asItem(item)]));
    run = [];
  };
  items.forEach((item, index) => {
    if (role(item) !== "landmark") { run.push(item); return; }
    // Un message peut nommer son étape, écrire un texte puis lancer sa cellule : le nom suit la cellule, après le texte.
    const name = run.at(-1), follows = item.kind === "assistant" && items[index + 1]?.kind === "cell" && name?.kind === "thinking" && !!name.title;
    if (follows) run.pop();
    flush();
    parts.push([asItem(item)]);
    if (follows) run.push(name);
  });
  flush();
  return parts.filter(part => part.length);
}

/** Bloc terminé : un seul groupe, sauf la réponse qui le suit. Ses suites d'étapes se replient à leur tour quand des repères les séparent. */
function finished(parts: Entry[][]): Entry[] {
  const lastWork = parts.findLastIndex(part => part.some(isStep));
  const answer = parts.findLastIndex(([entry]) => entry?.kind === "item" && entry.item.kind === "assistant");
  const lastLandmark = parts.findLastIndex(([entry]) => entry?.kind === "item" && role(entry.item) === "landmark");
  const end = answer > lastWork ? answer : Math.max(lastWork, lastLandmark) + 1;
  const work = parts.slice(0, end), flat = work.flat(), rest = parts.slice(end).flat();
  const block = fold("worked", flat)[0];
  if (block?.kind !== "fold" || work.filter(foldable).length < 2) return [...fold("worked", flat), ...rest];
  return [{ ...block, key: `block:${block.key}`, entries: work.flatMap(part => fold("worked", part)) }, ...rest];
}

/**
 * Plan d'un fil. `live` : son agent travaille, et son tour en cours garde ses repères visibles. `opened` : lignes déjà ouvertes
 * par la personne, que le repli ne doit pas lui retirer.
 */
export function threadPlan(items: readonly ThreadItem[], cells: Record<string, Cell>, { live = false, opened = {} }: { live?: boolean; opened?: Opened } = {}): Entry[] {
  const current = live ? items.findLastIndex(item => item.kind === "wake" || (item.kind === "user" && !item.steer)) : items.length;
  const plan: Entry[] = [];
  let block: ThreadItem[] = [];
  const flush = (index: number) => {
    const parts = partsOf(block, cells);
    block = [];
    if (index <= current || !live) plan.push(...finished(parts));
    else parts.forEach((part, at) => plan.push(...index === items.length && at === parts.length - 1 && part.some(isStep) ? trail(part, opened) : fold("worked", part)));
  };
  items.forEach((item, index) => {
    if (role(item) !== "boundary") { block.push(item); return; }
    flush(index);
    plan.push(asItem(item));
  });
  flush(items.length);
  return plan;
}
