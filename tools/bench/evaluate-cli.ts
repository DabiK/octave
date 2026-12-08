import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "./cli.ts";
import { loadSuite, scoreCampaign } from "./evaluation.ts";
import { runSuite } from "./suite.ts";

export const usage = `Usage (offline help):
  npm run bench:suite -- --suite tools/bench/cases/longbench-v2/manifest.json --runs 3 --output benchmark-results/longbench-pilot
  npm run bench:suite -- --suite PATH --case CASE_ID [runner options]
  npm run bench:score -- --suite PATH --campaign benchmark-results/longbench-pilot

Suite reuses bench options: --adapters, --runs, --model, --adapter-model, --bin,
--timeout-ms, --output, --trace local|off. No --prompt/--input: only the validated manifest allowlist.
Default: 3 cases x 4 harnesses x 3 repetitions = 36 executions (9 answers/harness).
score is deterministic and offline, never spawns agents; raw results remain unchanged.
Each score writes a new evaluations/<id>/evaluation.json + report.md, even for partial suites.`;
export async function main(args: string[]) {
  if ((args.length === 1 || args.length === 2 && ["run", "score"].includes(args[0]!)) && ["--help", "-h"].includes(args.at(-1)!)) { console.log(usage); return; }
  const mode = args.shift();
  if (mode !== "run" && mode !== "score") throw new Error("Expected run or score");
  let manifest: string | undefined, caseId: string | undefined, campaign: string | undefined;
  const runnerArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!, value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    if (flag === "--suite") { if (manifest) throw new Error("Duplicate --suite"); manifest = value; }
    else if (flag === "--case") { if (caseId) throw new Error("Duplicate --case"); caseId = value; }
    else if (flag === "--campaign") { if (campaign) throw new Error("Duplicate --campaign"); campaign = value; }
    else {
      if (mode === "score" || !["--adapters", "--runs", "--model", "--adapter-model", "--bin", "--timeout-ms", "--output", "--trace"].includes(flag)) throw new Error(`Unsupported flag ${flag}`);
      runnerArgs.push(flag, value);
    }
  }
  if (!manifest) throw new Error("--suite manifest is required");
  if (mode === "score") {
    if (!campaign || caseId) throw new Error("score requires --campaign and rejects --case");
    const scored = await scoreCampaign(campaign, await loadSuite(manifest));
    console.log(JSON.stringify({ output: scored.output, summary: scored.report.summary }, null, 2));
    if (scored.report.summary.graderErrors || scored.report.summary.executionErrors) process.exitCode = 1;
    return;
  }
  if (campaign) throw new Error("--campaign is score-only");
  const options = await parseArgs(["--prompt", "manifest-managed", "--input", "manifest-managed", ...runnerArgs], process.cwd());
  const controller = new AbortController();
  let signalExitCode: number | undefined;
  const interrupt = () => { signalExitCode = 130; controller.abort(); };
  const terminate = () => { signalExitCode = 143; controller.abort(); };
  process.once("SIGINT", interrupt); process.once("SIGTERM", terminate);
  try {
    const result = await runSuite(manifest, options, process.env, controller.signal, console.log, caseId);
    const summary = result.evaluation?.report.summary;
    if (summary && (summary.executionErrors || summary.graderErrors)) process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", terminate);
    if (signalExitCode) process.exitCode = signalExitCode;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : "Evaluation failed"); if (!process.exitCode) process.exitCode = 1; });
