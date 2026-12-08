import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runBenchmark } from "./runner.ts";
import type { BenchOptions } from "./runner.ts";
import { loadSuite, scoreCampaign } from "./evaluation.ts";
import { copyInputs } from "./inputs.ts";
import type { Campaign } from "./evaluation.ts";

/** A sequential wrapper over the existing runner, not a second agent loop. */
export async function runSuite(manifestPath: string, options: BenchOptions, environment: NodeJS.ProcessEnv,
  signal?: AbortSignal, progress: (text: string) => void = () => {}, caseId?: string) {
  const suite = await loadSuite(manifestPath); // All cases validated before directory creation or first model.
  const selected = suite.manifest.cases.filter(c => !caseId || c.id === caseId);
  if (!selected.length) throw new Error("Unknown case ID");
  // Check all selected candidate bytes for configured credentials before the first case runs.
  for (const c of selected) {
    const inputs = suite.inputs.get(c.id)!;
    for (const [name, value] of Object.entries(environment)) {
      if (/KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(name) && value && value.length >= 4
        && (suite.prompts.get(c.id)!.includes(value) || inputs.some(i => i.data.includes(Buffer.from(value)))))
        throw new Error("Prompt or input contains a configured credential; refused before execution");
    }
  }
  const root = resolve(options.output);
  await mkdir(resolve(root, ".."), { recursive: true });
  await mkdir(root, { mode: 0o700 }); // Refuse existing campaigns.
  const campaign: Campaign = { schemaVersion: 1, suiteId: suite.manifest.id, manifestSha256: suite.manifestSha256,
    goldSha256: suite.goldSha256, rubricSha256: suite.rubricSha256, caseIds: selected.map(c => c.id),
    adapters: options.adapters, runs: options.runs, startedAt: new Date().toISOString(), cases: [] };
  const save = async () => {
    await writeFile(join(root, "suite.json"), JSON.stringify(campaign, null, 2) + "\n", { mode: 0o600 });
  };
  await save();
  let evaluation: Awaited<ReturnType<typeof scoreCampaign>> | undefined;
  const staged = await mkdtemp(join(tmpdir(), "harness-suite-inputs-"));
  try {
    await copyInputs(selected.flatMap(c => suite.inputs.get(c.id)!), staged);
    for (const [index, c] of selected.entries()) {
      if (signal?.aborted) break;
      const entry: Campaign["cases"][number] = { caseId: c.id, directory: `cases/${c.id}`, state: "running" };
      campaign.cases.push(entry);
      await save();
      progress(`Case ${index + 1}/${selected.length}: ${c.id} (${c.subDomain})`);
      try {
        await runBenchmark({ ...options, source: staged, prompt: suite.prompts.get(c.id)!, inputs: c.inputs.map(i => i.path),
          output: join(root, entry.directory) }, environment, signal, progress);
        entry.state = signal?.aborted ? "interrupted" : "complete";
        await save();
      } catch (error) {
        entry.state = "interrupted";
        await save();
        // Already completed trials remain in the runner's results.json; score can be invoked separately.
        throw error;
      }
      evaluation = await scoreCampaign(root, suite);
      for (const [a, summary] of Object.entries(evaluation.report.byHarness))
        progress(`QUALITY ${a}: correct=${summary.accuracy.numerator}/${summary.accuracy.denominator} evaluable; format=${summary.format.numerator}/${summary.format.denominator}; end-to-end=${summary.endToEnd.numerator}/${summary.endToEnd.denominator}; executionErrors=${summary.executionErrors}; graderErrors=${summary.graderErrors}; pending=${summary.pending}`);
      progress(`Evaluation: ${evaluation.output}`);
    }
  } finally { await rm(staged, { recursive: true, force: true }); }
  return { campaign, evaluation };
}
