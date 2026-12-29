// Résumé du banc court : node tools/bench-rapide/report.ts DOSSIER
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODELS, random, TASKS, TOOLS, type Tool, type Trial, type Verdict } from "./plan.ts";
import { costOf, type CallRow } from "./relay.ts";

export interface RunRow extends Trial { id: string; attempt: number; verdict: Verdict; reward: number | null; error: string | null; startedAt: string; agentSeconds: number | null; patchBytes: number | null;
  calls: number; refused: string[]; effortMismatches: number; unmetered: number; input: number; cacheRead: number; output: number; reasoning: number; usd: number; points: number }

const add = <T>(items: readonly T[], pick: (item: T) => number): number => items.reduce((total, item) => total + pick(item), 0);
const mean = (values: number[]): number => add(values, value => value) / values.length;
function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b), middle = sorted.length >> 1;
  return !sorted.length ? NaN : sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
const table = (head: string[], rows: (string | number)[][]): string => [head, head.map(() => "---"), ...rows].map(row => `| ${row.join(" | ")} |`).join("\n");
const dollars = (value: number): string => `${value.toFixed(2)} $`, minutes = (seconds: number): string => `${(seconds / 60).toFixed(1)} min`;

/** Mesures d'un essai tirées de ses appels, en secondes et en dollars au tarif API. */
function measure(row: RunRow, calls: readonly CallRow[]) {
  // Une tentative interrompue laisse des appels sous le même identifiant : seuls comptent ceux partis après le début de l'essai retenu.
  const own = calls.filter(call => call.run === row.id && call.kind === "call" && call.at >= row.startedAt).toSorted((a, b) => a.at.localeCompare(b.at));
  // Le forfait des appels sans compteurs protège le plafond de quota. Il n'a pas sa place dans le coût comparé.
  const usages = own.flatMap(call => call.usage ?? []);
  let end = NaN, gaps = 0;
  for (const call of own) {
    const start = Date.parse(call.at);
    gaps += Math.max(0, start - end) || 0;
    end = Math.max(Number.isNaN(end) ? 0 : end, start + call.ms);
  }
  return { ...row, seconds: row.agentSeconds ?? 0, usd: add(usages, usage => costOf(row.model, usage)),
    // L'abonnement ne signale pas les écritures de cache. Borne haute : chaque jeton neuf est aussi écrit.
    written: add(usages, usage => costOf(row.model, { ...usage, cacheWrite: usage.input - usage.cacheRead })),
    fresh: add(usages, usage => usage.input - usage.cacheRead), wait: add(own, call => call.ms) / 1000, gaps: gaps / 1000, between: Math.max(0, own.length - 1),
    first: usages[0]?.input ?? 0, peak: Math.max(0, ...usages.map(usage => usage.input)) };
}
type Measured = ReturnType<typeof measure>;

/** Moyenne géométrique des rapports par tâche. L'intervalle à 95 % retire les tâches au sort : il ignore la variation d'un essai à l'autre. */
function ratio(pairs: { task: string; own: number; other: number }[]): string {
  const tasks = [...new Set(pairs.map(pair => pair.task))].map(task => mean(pairs.filter(pair => pair.task === task).map(pair => Math.log(pair.own / pair.other))));
  const next = random(20261228), draws = Array.from({ length: 20_000 }, () => mean(tasks.map(() => tasks[Math.floor(next() * tasks.length)]!))).sort((a, b) => a - b);
  return `× ${Math.exp(mean(tasks)).toFixed(2)} (${Math.exp(draws[500]!).toFixed(2)} à ${Math.exp(draws[19_499]!).toFixed(2)})`;
}

export function report(runs: readonly RunRow[], calls: readonly CallRow[]): string {
  const kept = runs.filter(row => row.verdict === "valid" || row.verdict === "ungraded").map(row => measure(row, calls)), text: string[] = [], shared: Measured[] = [];
  const models = MODELS.filter(model => kept.some(row => row.model === model));
  for (const model of models) {
    const rows = kept.filter(row => row.model === model), find = (task: string, tool: Tool) => rows.find(row => row.task === task && row.tool === tool);
    // Les moyennes ne comparent que les tâches finies par les trois outils.
    const tasks = TASKS.filter(task => TOOLS.every(tool => find(task, tool)));
    text.push(`### ${model} (${tasks.length} tâches communes)`);
    if (tasks.length) text.push(table(["", "Réussites", "Temps médian", "Coût API total", "Coût par réussite", "Appels médians", "Entrée", "Dont cache", "Sortie", "Sans commit"], TOOLS.map(tool => {
      const own = tasks.map(task => find(task, tool)!), passed = own.filter(row => row.reward === 1).length, usd = add(own, row => row.usd);
      shared.push(...own);
      return [tool, `${passed}/${own.length}`, minutes(median(own.map(row => row.seconds))), dollars(usd), passed ? dollars(usd / passed) : "–", median(own.map(row => row.calls)), `${(add(own, row => row.input) / 1e6).toFixed(1)} M`,
        `${(100 * add(own, row => row.cacheRead) / add(own, row => row.input)).toFixed(0)} %`, `${(add(own, row => row.output) / 1e3).toFixed(0)} k`, own.filter(row => !row.patchBytes).length];
    })));
    text.push(table(["Tâche", ...TOOLS], TASKS.map(task => [task, ...TOOLS.map(tool => {
      const row = find(task, tool);
      return !row ? "–" : `${row.reward === 1 ? "✅" : row.reward === 0 ? "❌" : "⚠️"} ${(row.seconds / 60).toFixed(0)} min, ${dollars(row.usd)}`;
    })])));
  }
  if (shared.length) {
    const of = (tool: Tool, model?: string) => shared.filter(row => row.tool === tool && (!model || row.model === model));
    text.push("### Ensemble des tâches communes", table(["", "Réussites", "Appels", "Coût API", "Coût si tout jeton neuf est écrit en cache", "Jetons lus", "Jetons neufs"], TOOLS.map(tool =>
      [tool, `${of(tool).filter(row => row.reward === 1).length}/${of(tool).length}`, add(of(tool), row => row.calls), dollars(add(of(tool), row => row.usd)), dollars(add(of(tool), row => row.written)), `${(add(of(tool), row => row.input) / 1e6).toFixed(1)} M`, `${(add(of(tool), row => row.fresh) / 1e6).toFixed(2)} M`])));
    text.push(table(["Rapport par tâche", "Coût", "Temps", "Jetons lus", "Coût plus bas"], TOOLS.filter(tool => tool !== "octave").map(tool => {
      const pairs = of("octave").map(own => ({ own, other: shared.find(row => row.tool === tool && row.model === own.model && row.task === own.task)! }));
      const compare = (pick: (row: Measured) => number) => ratio(pairs.map(({ own, other }) => ({ task: own.task, own: pick(own), other: pick(other) })));
      return [`octave / ${tool}`, compare(row => row.usd), compare(row => row.seconds), compare(row => row.input), `${pairs.filter(({ own, other }) => own.usd < other.usd).length}/${pairs.length}`];
    })));
    const begin = (row: Measured) => Date.parse(row.startedAt) / 1000;
    text.push(table(["Temps cumulé", "Attente du modèle", "Reste", "Entre deux appels", "Avec un autre essai", "Premier de son bloc"], TOOLS.map(tool => {
      const own = of(tool), wait = add(own, row => row.wait);
      const overlap = own.map(row => add(kept.filter(other => other.id !== row.id), other => Math.max(0, Math.min(begin(row) + row.seconds, begin(other) + other.seconds) - Math.max(begin(row), begin(other)))) / row.seconds);
      const first = own.filter(row => shared.every(other => other.model !== row.model || other.task !== row.task || other.startedAt >= row.startedAt)).length;
      return [tool, minutes(wait), minutes(add(own, row => row.seconds) - wait), `${(add(own, row => row.gaps) / Math.max(1, add(own, row => row.between))).toFixed(1)} s`, `${(100 * mean(overlap)).toFixed(0)} %`, `${first}/${own.length}`];
    })));
    const thousands = (values: number[]) => `${(median(values) / 1e3).toFixed(1)} k`;
    // Le premier appel d'OpenCode sert au titre de la session : il ne dit rien de son contexte de départ.
    text.push(table(["Contexte médian", "", "Premier appel", "Au plus haut"], models.flatMap(model => TOOLS.filter(tool => of(tool, model).length).map(tool =>
      [model, tool, thousands(of(tool, model).map(row => row.first)), thousands(of(tool, model).map(row => row.peak))]))));
    text.push(`Plus grand contexte : ${Math.max(...shared.map(row => row.peak))} jetons.`);
  }
  text.push([`Essais écartés : ${runs.length - kept.length}. Points estimés : ${add(calls, call => call.points ?? 0).toFixed(1)}.`,
    ...kept.filter(row => row.error || row.refused.length || row.unmetered || row.effortMismatches).map(row =>
      `- ${row.model} ${row.task} ${row.tool} : erreur=${row.error ?? "aucune"} refus=${row.refused.join(",") || "aucun"} sans compteurs=${row.unmetered} autre effort=${row.effortMismatches}`)].join("\n"));
  return text.join("\n\n") + "\n";
}

if (import.meta.main) {
  const out = process.argv[2];
  if (!out) throw new Error("Usage: report.ts DIR");
  const read = <T>(name: string): T[] => existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as T) : [];
  process.stdout.write(report(read<RunRow>("runs.jsonl"), read<CallRow>("calls.jsonl")));
}
