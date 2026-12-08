import type { Adapter, Benchmark } from "./types.ts";

export function distribution(values: number[]): { n: number; median: number | null; min: number | null; max: number | null } {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return { n, median: n ? (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.ceil((n - 1) / 2)]!) / 2 : null,
    min: n ? sorted[0]! : null, max: n ? sorted[n - 1]! : null };
}
const fmt = (n: number | null, digits = 0): string => n === null ? "?" : n.toFixed(digits);
const safe = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");

export function summary(data: Benchmark, adapter: Adapter) {
  const all = data.trials.filter(trial => trial.adapter === adapter);
  const ok = all.filter(trial => trial.status === "ok");
  const numeric = (selector: (trial: typeof all[number]) => number | null) => distribution(ok.map(selector).filter((value): value is number => value !== null));
  return { adapter, attempted: all.length, successes: ok.length, durationMs: numeric(trial => trial.durationMs),
    firstStdoutMs: numeric(trial => trial.firstStdoutMs), input: numeric(trial => trial.metrics.tokens.input),
    inputIncludingCache: numeric(trial => trial.metrics.tokens.inputIncludingCache), output: numeric(trial => trial.metrics.tokens.output),
    outputIncludingReasoning: numeric(trial => trial.metrics.tokens.outputIncludingReasoning),
    cacheRead: numeric(trial => trial.metrics.tokens.cacheRead), cacheWrite: numeric(trial => trial.metrics.tokens.cacheWrite),
    reasoning: numeric(trial => trial.metrics.tokens.reasoning), modelCalls: numeric(trial => trial.metrics.modelCalls),
    toolCalls: numeric(trial => trial.metrics.toolCalls), agents: numeric(trial => trial.metrics.agents) };
}

export function compactTable(data: Benchmark): string {
  const rows = ["| Harness | Succès | Durée médiane [min–max], s | Input total¹ | Output total² | Cache R/W | Appels / outils / agents |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"];
  for (const adapter of data.adapters) {
    const s = summary(data, adapter);
    const d = s.durationMs;
    rows.push(`| ${adapter} | ${s.successes}/${s.attempted} | ${fmt(d.median === null ? null : d.median / 1000, 2)} [${fmt(d.min === null ? null : d.min / 1000, 2)}–${fmt(d.max === null ? null : d.max / 1000, 2)}] | ${fmt(s.inputIncludingCache.median)} | ${fmt(s.outputIncludingReasoning.median)} | ${fmt(s.cacheRead.median)}/${fmt(s.cacheWrite.median)} | ${fmt(s.modelCalls.median)}/${fmt(s.toolCalls.median)}/${fmt(s.agents.median)} |`);
  }
  return rows.join("\n");
}

export function markdownReport(data: Benchmark): string {
  const lines = ["# Comparaison de harnesses", "", `Début : ${data.startedAt}. Répétitions demandées : ${data.requestedRuns} par adaptateur.`, "",
    compactTable(data), "", "Médianes et étendues calculées uniquement sur les succès ; n est petit. `?` = inconnu, jamais zéro imputé. Les effectifs de chaque métrique sont dans results.json.summary.", "",
    `Comparabilité des modèles : ${data.comparison}`, "",
    "¹ Input total inclut les caches connus. Codex input_tokens est cumulatif et inclusif ; le dernier snapshot est retenu. Pi, Anthropic et OpenCode séparent les caches. ² Output total inclut reasoning : OpenCode output visible + reasoning, les autres l’incluent déjà. Les valeurs brutes sont conservées dans JSON. Un usage final manquant reste null ; les compteurs partiels sont dans partialTokens.", "",
    "## Protocole", "", ...data.protocol.map(line => `- ${line}`), "",
    "## Entrées figées", "", `Prompt SHA-256 : \`${data.promptSha256}\`. Prompt :`, "", "```text", data.prompt.replaceAll("```", "'''"), "```", "",
    "| Fichier | Octets | SHA-256 |", "| --- | ---: | --- |", ...data.inputs.map(input => `| ${safe(input.path)} | ${input.bytes} | ${input.sha256} |`), "",
    "## Essais", "", "| Ordre | Harness / run | Modèle demandé → observé | Statut / exit | Durée s | Premier stdout s | Réponse |",
    "| ---: | --- | --- | --- | ---: | ---: | --- |"];
  for (const t of data.trials) lines.push(`| ${t.order} | ${t.adapter}/${t.run} | ${safe(t.requestedModel)} → ${safe(t.metrics.effectiveModels.join(", ") || "inconnu")} | ${t.status} / ${t.exitCode ?? t.signal ?? "?"} | ${fmt(t.durationMs / 1000, 2)} | ${fmt(t.firstStdoutMs === null ? null : t.firstStdoutMs / 1000, 2)} | [texte](${t.artifacts.answer}) |`);
  lines.push("", "## Couverture et erreurs", "");
  for (const t of data.trials) lines.push(`- ${t.adapter}/${t.run} : ${safe(t.version ?? "version inconnue")}. ${t.metrics.coverage}. Usage complet dans ce périmètre : ${t.metrics.usageComplete ?? "inconnu"}. Source : ${t.metrics.usageSource}. ${t.collection ? `Collecte export : ${fmt(t.collection.durationMs / 1000, 2)} s hors durée d’essai, acceptée=${t.collection.accepted}${t.collection.error ? ` (${safe(t.collection.error)})` : ""}.` : ""} ${t.error ? `Erreur : ${safe(t.error)}` : ""}`);
  lines.push("", "## Interprétation", "", "Les réponses conservées doivent être évaluées pour leur qualité et leurs citations. Le runner ne possède pas d’oracle de qualité universel. Le temps total comprend le démarrage du processus et sa fermeture ; premier stdout inclut les événements techniques, ce n’est pas le premier token. Les sessions sont neuves, le cache serveur peut être chaud. Les prompts système, outils, formats d’API, paramètres de raisonnement et permissions restent propres aux harnesses. Les limites de sortie peuvent différer.", "",
    "Les coûts CLI déclarés et estimations de catalogue ne prouvent pas la facture. OpenCode Go est un abonnement ; aucun gain financier n’est déduit. Les usages des enfants externes peuvent être incomplets. Sources : [Go](https://opencode.ai/docs/console/go/), [Codex Go](https://opencode.ai/docs/console/harnesses/codex/), [Claude Go](https://opencode.ai/docs/console/harnesses/claude-code/), [OpenCode NDJSON](https://github.com/anomalyco/opencode/blob/dev/packages/cli-rs/crates/cli/src/run/prompt.rs), [Codex événements](https://developers.openai.com/blog/eval-skills).", "");
  return lines.join("\n");
}
