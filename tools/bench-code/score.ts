import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { freezeInputs, sha256 } from "../bench/inputs.ts";
import { gradeNavigation, loadNavigation } from "./navigation.ts";
import { gradePatch, loadPatchCase } from "./patch-grader.ts";
import { codeReport, summarizeCode, campaignCases, CORRECTION, NAVIGATION } from "./campaign.ts";
import type { PortfolioSelection } from "./registry.ts";
import type { CodeCampaign } from "./campaign.ts";
import { configurationIdentity } from "./provenance.ts";

/** Replays saved answers/patches. Never imports/starts any model adapter. */
export async function scoreCampaign(campaign: string, output: string, signal?: AbortSignal, portfolio?: PortfolioSelection) {
  campaign = resolve(campaign); output = resolve(output);
  const raw = await readFile(join(campaign, "results.json"), "utf8"), data: CodeCampaign = JSON.parse(raw);
  if (data.portfolio && !portfolio) throw new Error("Portfolio replay requires the explicit archived registry");
  const { navigation: nav, correction, selected } = await campaignCases({ portfolio });
  if ((selected && (data.portfolio?.registrySha256 !== selected.sha256 || data.portfolio?.caseId !== selected.entry.id)) || (!selected && data.portfolio)) throw new Error("Portfolio replay registry mismatch");
  if (data.schemaVersion !== 1 || data.kind !== "code-pilot-adapted"
    || data.integrity?.status === "drift"
    || data.manifestHashes.navigation !== nav.manifestSha256 || data.manifestHashes.correction !== correction.manifestSha256)
    throw new Error("Campaign/source provenance mismatch");
  const environment = await freezeInputs(campaign, ["environment.json"]);
  if (environment[0]!.sha256 !== data.environmentSha256) throw new Error("Environment hash mismatch");
  if (data.profile !== undefined) {
    const sources = JSON.parse(await readFile(join(campaign, "benchmark-sources.json"), "utf8"));
    const identity = configurationIdentity(data.profile, sha256(JSON.stringify(sources)), {
      environmentSha256: data.environmentSha256, model: data.model, adapters: data.adapters,
      ...(data.portfolio ? { portfolio: data.portfolio, armId:data.armId, mode:data.mode, subagents:data.subagents } : {}),
      cases: data.cases ?? ["navigation", "correction"], compaction: data.compaction, timeouts: data.timeouts,
      manifestHashes: data.manifestHashes,
    });
    if (identity.configurationSha256 !== data.configurationSha256 || identity.profileSha256 !== data.profileSha256
      || identity.benchmarkSourcesSha256 !== data.benchmarkSourcesSha256) throw new Error("Campaign profile/configuration hash mismatch");
  }
  const prompts = await freezeInputs(campaign, ["navigation-prompt.txt", "correction-prompt.txt"]);
  if (prompts[0]!.sha256 !== data.promptHashes.navigation || prompts[1]!.sha256 !== data.promptHashes.correction
    || prompts[0]!.sha256 !== nav.task.promptSha256) throw new Error("Prompt hash mismatch");
  const corpus = await freezeInputs(join(campaign, "inputs/navigation"), nav.inputs.map(f => f.path));
  if (corpus.some((f, index) => f.sha256 !== nav.inputs[index]!.sha256)) throw new Error("Snapshot hash mismatch");
  const ids = new Set<string>();
  for (const trial of data.trials) {
    if (ids.has(trial.execution.trialId)) throw new Error("Duplicate trial identity"); ids.add(trial.execution.trialId);
    if (trial.caseId !== (selected?.entry.id ?? (trial.kind === "navigation" ? nav.task.id : correction.task.id))) throw new Error("Unknown trial case");
  }
  await mkdir(output, { mode: 0o700 });
  for (const trial of data.trials) { trial.grade = null; trial.graderDurationMs = 0; }
  for (const [index, trial] of data.trials.entries()) {
    if (signal?.aborted) break;
    try {
      const answer = (await freezeInputs(campaign, [trial.execution.artifacts.answer]))[0]!;
      if (answer.sha256 !== trial.execution.answerSha256) throw new Error("Answer hash mismatch");
      const start = performance.now();
      trial.grade = null;
      if (trial.kind === "navigation" && trial.execution.status === "ok") trial.grade = await gradeNavigation(answer.data.toString("utf8"), nav.gold, signal);
      if (trial.kind === "correction" && trial.patch) {
        const patch = (await freezeInputs(campaign, [trial.patch.path]))[0]!;
        if (patch.sha256 !== trial.patch.sha256) throw new Error("Patch hash mismatch");
        trial.grade = selected?.kind === "correction" ? await selected.grade(patch.data.toString("utf8"), join(output, `grade-${index + 1}`), signal, JSON.parse(environment[0]!.data.toString("utf8")).images.agent)
          : await gradePatch(CORRECTION, patch.data.toString("utf8"), join(output, `grade-${index + 1}`), { signal, expectedManifestSha256: correction.manifestSha256 });
      }
      trial.graderDurationMs = performance.now() - start;
    } catch (error) {
      trial.grade = { grader: "artifact-validation-v1", status: "error", score: null,
        error: error instanceof Error ? error.message : "Artifact validation failed", answerSha256: trial.execution.answerSha256 };
    }
  }
  const evaluation = { ...data, evaluationStatus: signal?.aborted ? "interrupted" : "finished", usageSummary: summarizeCode(data), evaluatedAt: new Date().toISOString(), sourceResultsSha256: sha256(raw), modelCallsByGrader: 0, tokensByGrader: 0 };
  await writeFile(join(output, "evaluation.json"), JSON.stringify(evaluation, null, 2) + "\n", { mode: 0o600 });
  await writeFile(join(output, "report.md"), codeReport(data), { mode: 0o600 });
  return evaluation;
}
