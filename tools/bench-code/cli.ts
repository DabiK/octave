import { parseArgs } from "node:util";
import { readFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildEnvironment, rebuildGatewayEnvironment } from "./build-environment.ts";
import { gradePatch, loadPatchCase } from "./patch-grader.ts";
import { CORRECTION, runCodeCampaign, loadEnvironment, parseCaseKinds, campaignIdentity } from "./campaign.ts";
import type { CodeCampaign } from "./campaign.ts";
import { offlinePreflight, assertGate, assertLivePreflight } from "./preflight.ts";
import { scoreCampaign } from "./score.ts";
import { ADAPTERS } from "../bench/types.ts";
import type { Adapter } from "../bench/types.ts";
import { parseCodeProfile } from "./profile.ts";

const help = `Code pilot (adapted, no official score). No command calls an agent except run.
prepare --output NEW_FOLDER
prepare-gateway --environment PREVIOUS_FILE --output NEW_FOLDER   retain candidate images
oracle --output NEW_FOLDER                       pristine empty + oracle, no model
check --environment FILE [--proofs FOLDER] --output NEW_FOLDER [--cases navigation] [--adapters local] [--profile legacy|native]    offline gate
run --environment FILE --gate FILE --output NEW_FOLDER [--runs 1|3] [--compaction off|on]
    [--adapters codex,opencode,claude,local] [--cases navigation,correction] [--preflight-campaign FOLDER]
    [--navigation-timeout-ms 180000] [--correction-timeout-ms 900000]
    [--profile legacy|native] legacy default; native changes LOCAL policy only, external CLI budgets stay native
score --campaign FOLDER --output NEW_FOLDER        replay grader only, no agent
`;
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  help: { type: "boolean", short: "h" }, output: { type: "string" }, environment: { type: "string" }, proofs: { type: "string" }, gate: { type: "string" },
  cases: { type: "string", default: "navigation,correction" }, campaign: { type: "string" }, runs: { type: "string", default: "1" }, compaction: { type: "string", default: "off" },
  adapters: { type: "string", default: ADAPTERS.join(",") }, "preflight-campaign": { type: "string" },
  profile: { type: "string", default: "legacy" },
  "navigation-timeout-ms": { type: "string", default: "180000" }, "correction-timeout-ms": { type: "string", default: "900000" },
} });
const controller = new AbortController(); process.on("SIGINT", () => { controller.abort(); process.exitCode = 130; }); process.on("SIGTERM", () => { controller.abort(); process.exitCode = 143; });
try {
  if (values.help || !positionals.length) console.log(help);
  else {
    if (positionals.length !== 1) throw new Error("Exactly one command expected");
    const needed = (key: "output" | "environment" | "proofs" | "gate" | "campaign") => { if (!values[key]) throw new Error(`--${key} required`); return resolve(values[key]!); };
    const output = needed("output");
    const cases = parseCaseKinds(values.cases!);
    const profile = parseCodeProfile(values.profile!);
    const adapters = values.adapters!.split(",") as Adapter[];
    if (!adapters.length || new Set(adapters).size !== adapters.length || adapters.some(a => !ADAPTERS.includes(a))) throw new Error("Invalid adapters");
    const time = (v: string) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 1000 || n > 3_000_000) throw new Error("Invalid timeout"); return n; };
    const navigationTimeoutMs = time(values["navigation-timeout-ms"]!), correctionTimeoutMs = time(values["correction-timeout-ms"]!);
    switch (positionals[0]) {
      case "prepare": console.log(await buildEnvironment(output, undefined, controller.signal)); break;
      case "prepare-gateway": console.log(await rebuildGatewayEnvironment(needed("environment"), output, controller.signal)); break;
      case "oracle": {
        await mkdir(output, { mode: 0o700 });
        const correction = await loadPatchCase(CORRECTION);
        for (const kind of ["empty", "oracle"]) {
          const grade = await gradePatch(CORRECTION, kind === "empty" ? "" : await readFile(join(correction.root, "solution/gold_patch.diff"), "utf8"), join(output, kind), { signal: controller.signal });
          console.log(kind, grade.status, grade.passedRequired, "/", grade.requiredTests);
          if (grade.status !== (kind === "empty" ? "unresolved" : "resolved")) process.exitCode = 1;
        } break;
      }
      case "check": { const gate = await offlinePreflight(needed("environment"), cases.includes("correction") ? needed("proofs") : "", output, controller.signal, { cases, adapters, profile }); console.log(JSON.stringify(gate, null, 2)); if (!gate.ready) process.exitCode ||= 1; break; }
      case "score": {
        const evaluation = await scoreCampaign(needed("campaign"), output, controller.signal);
        console.log(evaluation.trials.map(t => [t.kind, t.execution.adapter, t.grade?.status]));
        if (evaluation.trials.some(t => t.grade?.status === "error")) process.exitCode ||= 1;
        break;
      }
      case "run": {
        const environment = needed("environment"); await assertGate(needed("gate"), environment, { cases, adapters, profile });
        const runs = Number(values.runs), compaction = values.compaction;
        if (![1, 3].includes(runs) || !["on", "off"].includes(compaction!) || !adapters.length || new Set(adapters).size !== adapters.length || adapters.some(a => !ADAPTERS.includes(a))) throw new Error("Invalid runs/compaction/adapters");
        if (runs === 3) {
          if (!values["preflight-campaign"]) throw new Error("Three repeats require a successful one-run live preflight campaign");
          const preflight: CodeCampaign = JSON.parse(await readFile(join(resolve(values["preflight-campaign"]), "results.json"), "utf8"));
          const currentEnv = await loadEnvironment(environment);
          const identity = await campaignIdentity({ environment, cases, adapters, profile, compaction: compaction as "on" | "off", navigationTimeoutMs, correctionTimeoutMs });
          assertLivePreflight(preflight, { cases, adapters, compaction: compaction!, environmentSha256: currentEnv.hash, navigationTimeoutMs, correctionTimeoutMs, profile, configurationSha256: identity.configurationSha256 });
        }
        const data = await runCodeCampaign({ environment, output, adapters, cases, profile, runs, compaction: compaction as "on" | "off", navigationTimeoutMs,
          correctionTimeoutMs, signal: controller.signal }, process.env, console.log);
        if (!controller.signal.aborted && data.trials.some(t => t.execution.status !== "ok" || t.captureError || t.grade?.status === "error")) process.exitCode = 1;
        break;
      }
      default: throw new Error("Unknown code benchmark command");
    }
  }
} catch (error) { console.error(error instanceof Error ? error.message : "Code benchmark failed"); process.exitCode ||= 1; }
