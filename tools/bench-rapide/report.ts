// Résumé du banc court : node tools/bench-rapide/report.ts DOSSIER
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODELS, TASKS, TOOLS } from "./plan.ts";

const out = process.argv[2];
if (!out) throw new Error("Usage: report.ts DIR");
interface Row { id: string; task: string; model: string; tool: string; verdict: string; reward: number | null; error: string | null; agentSeconds: number | null; patchBytes: number | null; calls: number; refused: string[];
  effortMismatches: number; unmetered: number; input: number; cacheRead: number; output: number; reasoning: number; usd: number; points: number }
const read = (name: string): Row[] => existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Row) : [];
interface Call { run: string; usd?: number; points?: number; usage?: object; end?: string }
const calls = read("calls.jsonl") as unknown as Call[];
// Le forfait des appels sans compteurs protège le plafond de quota. Il n'a pas sa place dans le coût comparé.
const all = read("runs.jsonl").map(row => ({ ...row, usd: calls.filter(call => call.run === row.id && call.usage).reduce((total, call) => total + (call.usd ?? 0), 0) })), kept = all.filter(row => row.verdict === "valid" || row.verdict === "ungraded");
const median = (values: number[]) => { const sorted = values.toSorted((a, b) => a - b), middle = sorted.length >> 1; return !sorted.length ? NaN : sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2; };
const cell = (row: Row | undefined) => !row ? "–" : `${row.reward === 1 ? "✅" : row.reward === 0 ? "❌" : "⚠️"} ${((row.agentSeconds ?? 0) / 60).toFixed(0)} min, ${row.usd.toFixed(2)} $`;
const write = (text: string) => process.stdout.write(text + "\n");

for (const model of MODELS) {
  const rows = kept.filter(row => row.model === model);
  if (!rows.length) continue;
  // Les moyennes ne comparent que les tâches finies par les trois outils.
  const tasks = TASKS.filter(task => TOOLS.every(tool => rows.some(row => row.task === task && row.tool === tool)));
  write(`\n### ${model} (${tasks.length} tâches communes)\n\n| | Réussites | Temps médian | Coût API total | Coût par réussite | Appels médians | Entrée | Dont cache | Sortie | Sans commit |\n|---|---|---|---|---|---|---|---|---|---|`);
  for (const tool of TOOLS) {
    const own = rows.filter(row => row.tool === tool && tasks.includes(row.task as never)), sum = (pick: (row: Row) => number) => own.reduce((total, row) => total + pick(row), 0), passed = own.filter(row => row.reward === 1).length;
    write(`| ${tool} | ${passed}/${own.length} | ${(median(own.map(row => row.agentSeconds ?? 0)) / 60).toFixed(1)} min | ${sum(row => row.usd).toFixed(2)} $ | ${passed ? (sum(row => row.usd) / passed).toFixed(2) + " $" : "–"} | ${median(own.map(row => row.calls))} | ${(sum(row => row.input) / 1e6).toFixed(1)} M | ${(100 * sum(row => row.cacheRead) / sum(row => row.input)).toFixed(0)} % | ${(sum(row => row.output) / 1e3).toFixed(0)} k | ${own.filter(row => !row.patchBytes).length} |`);
  }
  write(`\n| Tâche | ${TOOLS.join(" | ")} |\n|---|---|---|---|`);
  for (const task of TASKS) write(`| ${task} | ${TOOLS.map(tool => cell(rows.find(row => row.task === task && row.tool === tool))).join(" | ")} |`);
}
write(`\nEssais écartés : ${all.length - kept.length}. Points estimés : ${calls.reduce((total, call) => total + (call.points ?? 0), 0).toFixed(1)}.`);
for (const row of kept) if (row.error || row.refused.length || row.unmetered || row.effortMismatches || calls.findLast(call => call.run === row.id)?.end === "relay_failure") write(`- ${row.model} ${row.task} ${row.tool} : erreur=${row.error ?? "aucune"} refus=${row.refused.join(",") || "aucun"} sans compteurs=${row.unmetered} autre effort=${row.effortMismatches}${calls.findLast(call => call.run === row.id)?.end === "relay_failure" ? " FINI SUR UNE PANNE, à rejouer" : ""}`);
