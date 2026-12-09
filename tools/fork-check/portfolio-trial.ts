// One exploratory trial (or its offline gate) on a registered portfolio case, outside the frozen 30-trial plan.
// The delegation protocol comes from CODEBENCH_DELEGATION (free, fork, spawn); compaction stays off because forks refuse it.
// Usage, from the repository root:
//   node tools/fork-check/portfolio-trial.ts gate --registry R --environments E --proofs P --gates G --case ID
//   node --env-file-if-exists=.env.local tools/fork-check/portfolio-trial.ts run --registry R --environments E --gates G --case ID --output DIR [--timeout-ms N]
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runCodeCampaign } from "../bench-code/campaign.ts";
import { assertGate, offlinePreflight } from "../bench-code/preflight.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  registry: { type: "string" }, environments: { type: "string" }, proofs: { type: "string" }, gates: { type: "string" },
  case: { type: "string" }, output: { type: "string" }, "timeout-ms": { type: "string", default: "1800000" },
} });
const need = (key: keyof typeof values) => { const v = values[key]; if (typeof v !== "string") throw new Error(`--${key} required`); return v; };
const controller = new AbortController();
process.on("SIGINT", () => controller.abort()); process.on("SIGTERM", () => controller.abort());
const caseId = need("case"), registry = resolve(need("registry"));
const environments = JSON.parse(await readFile(need("environments"), "utf8"));
const environment: string | undefined = environments.environments?.[caseId]?.path;
if (!environment) throw new Error(`No prepared environment for ${caseId}`);
const portfolio = { registry, caseId };
const selection = { cases: ["correction" as const], adapters: ["local" as const], profile: "native" as const, subagents: "enabled" as const, portfolio };
if (positionals[0] === "gate") {
  const gate = await offlinePreflight(environment, join(need("proofs"), caseId), join(need("gates"), caseId), controller.signal, selection);
  console.log(JSON.stringify({ caseId, ready: gate.ready, failed: gate.checks.filter(c => !c.passed).map(c => c.name) }));
  if (!gate.ready) process.exitCode = 1;
} else if (positionals[0] === "run") {
  await assertGate(join(need("gates"), caseId, "gate.json"), environment, selection);
  const timeout = Number(values["timeout-ms"]);
  const data = await runCodeCampaign({ environment, adapters: ["local"], armId: "local-normal", subagents: "enabled", portfolio, cases: ["correction"],
    profile: "native", compaction: "off", navigationTimeoutMs: timeout, correctionTimeoutMs: timeout, output: resolve(need("output")), runs: 1, signal: controller.signal },
    process.env, line => console.log(line));
  const trial = data.trials[0], grade = trial?.grade as { status?: string; passedRequired?: number; requiredTests?: number } | null | undefined;
  console.log(JSON.stringify({ caseId, delegation: process.env.CODEBENCH_DELEGATION ?? "free", execution: trial?.execution.status,
    quality: grade?.status, passed: grade?.passedRequired, required: grade?.requiredTests }));
} else throw new Error("Expected gate or run");
