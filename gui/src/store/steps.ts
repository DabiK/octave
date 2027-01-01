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

/** Étapes qui restent visibles pendant un tour : celle en cours et les quatre précédentes, à travers ses textes et ses délégations. */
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
/** Une étape nommée ou qui a une cellule. Une réflexion seule appartient encore au message qui suit : elle ne compte pas comme du travail. */
const counts = (entry: Entry) => entry.kind === "step" && (!!entry.step.title || entry.step.cells.length > 0);
/** Clé d'une étape, distincte de celle de sa première ligne : ouvrir l'une n'ouvre pas l'autre. */
const stepKey = (item: ThreadItem) => `step:${item.key}`;

/** Range les cellules et les réflexions d'une suite en étapes ; les avis gardent leur place entre elles. */
function stepsOf(items: ThreadItem[], cells: Record<string, Cell>): Entry[] {
  const entries: Entry[] = [];
  let last: Step | undefined;
  const open = (step: Step) => { entries.push({ kind: "step", key: step.key, step }); last = step; };
  for (const item of items) {
    if (item.kind === "thinking") {
      // Un nouvel essai du modèle répète son titre : c'est la même étape.
      if (item.title && last?.title === item.title) last.thoughts.push(item);
      else open({ key: stepKey(item), ...(item.title ? { title: item.title } : {}), thoughts: [item], cells: [] });
    } else if (item.kind === "cell") {
      const cell = cells[item.cell];
      if (!cell) continue;
      if (last && (last.title || !last.cells.length)) last.cells.push(cell);
      else open({ key: stepKey(item), thoughts: [], cells: [cell] });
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
  // Une cellule passée en arrière-plan peut finir après les suivantes.
  const end = cells.flatMap(cell => cell.endedAt ?? []).sort().at(-1);
  return { cells: cells.length, agents: agents.size, failed: cells.filter(cell => cell.status === "error").length,
    running: cells.filter(cell => cell.status === "running").length, ms: cells[0] && elapsed(cells[0].startedAt, end) };
}

const foldable = (entries: Entry[]) => entries.filter(counts).length > 1;
const foldKey = (first: Entry) => `fold:${first.key}`;
/** La clé suit la première étape : un groupe garde son ouverture quand il grandit, puis quand son tour se termine. */
const group = (label: "worked" | "earlier", entries: Entry[]): Entry =>
  ({ kind: "fold", key: foldKey(entries.find(isStep)!), label, entries, facts: factsOf(entries) });
/** Un groupe n'existe que s'il replie au moins deux étapes : une seule se montre telle quelle. */
const fold = (label: "worked" | "earlier", entries: Entry[]): Entry[] => foldable(entries) ? [group(label, entries)] : entries;

/** Une réflexion qui dit autre chose que ses titres. */
export const hasProse = (thought: Thought): boolean => thought.text.split("\n").some(line => line.trim() && !stepTitle(line));

/**
 * Clés de toutes les lignes d'une étape, d'une délégation ou d'un groupe que la personne peut ouvrir. Un groupe change de clé quand
 * son début change : il connaît aussi les groupes qui pouvaient commencer à chacune de ses étapes.
 */
export function keysOf(entry: Entry): string[] {
  if (entry.kind === "item") return entry.item.kind === "delegation" ? [entry.key] : [];
  if (entry.kind === "fold") return [entry.key, ...entry.entries.flatMap(inner => inner.kind === "step" ? [foldKey(inner), ...keysOf(inner)] : keysOf(inner))];
  return [entry.key, ...entry.step.thoughts.map(thought => thought.key), ...entry.step.cells.map(cell => cell.key)];
}
/** Vrai si la personne a ouvert cette ligne ou une ligne qu'elle contient. */
export const holdsOpened = (entry: Entry, opened: Opened): boolean => keysOf(entry).some(key => opened[key]);

/** Étapes plus anciennes du travail en cours, repliées. Celles que la personne lit restent hors du groupe, qui se coupe autour d'elles. */
function earlier(entries: Entry[], opened: Opened): Entry[] {
  const whole = fold("earlier", entries);
  if (whole[0]?.kind !== "fold" || opened[whole[0].key]) return whole;
  const plan: Entry[] = [];
  let run: Entry[] = [];
  const flush = () => { plan.push(...fold("earlier", run)); run = []; };
  for (const entry of entries) {
    if (holdsOpened(entry, opened)) { flush(); plan.push(entry); }
    else run.push(entry);
  }
  flush();
  return plan;
}

/**
 * Travail en cours : ses `shown` dernières étapes restent visibles. Chaque nouvelle étape n'en replie qu'une, pour que le fil ne saute pas,
 * et la cellule en cours, toujours dans la dernière, ne se replie jamais.
 */
function ongoing(parts: Entry[][], shown: number, opened: Opened): Entry[] {
  let left = shown;
  return parts.toReversed().map(part => {
    const steps = part.flatMap((entry, index) => counts(entry) ? [index] : []);
    const kept = Math.min(left, steps.length);
    left -= kept;
    if (!steps.length || kept === steps.length) return part;
    if (!kept) return fold("worked", part);
    const from = steps.at(-kept)!;
    return [...earlier(part.slice(0, from), opened), ...part.slice(from)];
  }).reverse().flat();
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
  const lastCell = parts.findLastIndex(part => part.some(entry => entry.kind === "step" && entry.step.cells.length > 0));
  const answer = parts.findLastIndex(([entry]) => entry?.kind === "item" && entry.item.kind === "assistant");
  const lastLandmark = parts.findLastIndex(([entry]) => entry?.kind === "item" && role(entry.item) === "landmark");
  // Une réflexion arrêtée après la réponse ne fait pas de celle-ci un texte intermédiaire.
  const end = answer > lastCell ? answer : Math.max(lastWork, lastLandmark) + 1;
  const work = parts.slice(0, end), flat = work.flat(), rest = parts.slice(end).flat();
  const block = fold("worked", flat)[0];
  if (block?.kind !== "fold" || work.filter(foldable).length < 2) return [...fold("worked", flat), ...rest];
  return [{ ...block, key: `block:${block.key}`, entries: work.flatMap(part => fold("worked", part)) }, ...rest];
}

/**
 * Plan d'un fil. `live` : son agent travaille, et son tour en cours garde ses repères et ses dernières étapes visibles. `waiting` : une ligne
 * d'attente suit le fil et prend la place d'une étape. `opened` : lignes déjà ouvertes par la personne, que le repli ne doit pas lui retirer.
 */
export function threadPlan(items: readonly ThreadItem[], cells: Record<string, Cell>,
  { live = false, waiting = false, opened = {} }: { live?: boolean; waiting?: boolean; opened?: Opened } = {}): Entry[] {
  const current = live ? items.findLastIndex(item => item.kind === "wake" || (item.kind === "user" && !item.steer)) : items.length;
  const plan: Entry[] = [], turn: Entry[][] = [];
  let block: ThreadItem[] = [];
  const flush = (past: boolean) => {
    const parts = partsOf(block, cells);
    block = [];
    if (past) plan.push(...finished(parts));
    else turn.push(...parts);
  };
  items.forEach((item, index) => {
    if (role(item) !== "boundary") { block.push(item); return; }
    flush(index <= current);
    if (index <= current) plan.push(asItem(item));
    else turn.push([asItem(item)]);
  });
  flush(!live);
  return [...plan, ...ongoing(turn, waiting ? TRAIL - 1 : TRAIL, opened)];
}
