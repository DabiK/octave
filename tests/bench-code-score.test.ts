import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyInputs, sha256 } from "../tools/bench/inputs.ts";
import { emptyMetrics } from "../tools/bench/types.ts";
import type { Trial } from "../tools/bench/types.ts";
import { NAVIGATION, CORRECTION, summarizeCode } from "../tools/bench-code/campaign.ts";
import type { CodeCampaign } from "../tools/bench-code/campaign.ts";
import { loadNavigation } from "../tools/bench-code/navigation.ts";
import { loadPatchCase } from "../tools/bench-code/patch-grader.ts";
import { scoreCampaign } from "../tools/bench-code/score.ts";
import { runProcess } from "../tools/bench/process.ts";

test("replay scores frozen saved answers without adapters, preserves raw campaign and rejects corruption", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-replay-fixture-"));
  try {
    const navigation = await loadNavigation(NAVIGATION), correction = await loadPatchCase(CORRECTION);
    const campaign = join(root, "campaign"); await mkdir(campaign);
    await copyInputs(navigation.inputs, join(campaign, "inputs/navigation"));
    const answer = "```python\n" + JSON.parse(navigation.gold).function.trimEnd() + "\n```";
    const environment = JSON.stringify({ fixture: true }), correctionPrompt = "fixture correction (no patch or adapter)";
    await writeFile(join(campaign, "answer.txt"), answer);
    await writeFile(join(campaign, "environment.json"), environment);
    await writeFile(join(campaign, "navigation-prompt.txt"), navigation.prompt);
    await writeFile(join(campaign, "correction-prompt.txt"), correctionPrompt);
    const execution: Trial = { adapter: "local", run: 1, order: 1, requestedModel: "fixture", version: "fixture", trialId: "fixture-id", executedWorkdir: null,
      status: "ok", exitCode: 0, signal: null, error: null, durationMs: 42, firstStdoutMs: null, firstTokenMs: null, outputTruncated: false,
      answerSha256: sha256(answer), collection: null, metrics: emptyMetrics(), artifacts: { answer: "answer.txt", events: "fixture", stderr: "fixture", workdir: "inputs/navigation" } };
    const data: CodeCampaign = { schemaVersion: 1, kind: "code-pilot-adapted", startedAt: "fixture", manifestHashes: { navigation: navigation.manifestSha256, correction: correction.manifestSha256 },
      environmentSha256: sha256(environment), promptHashes: { navigation: sha256(navigation.prompt), correction: sha256(correctionPrompt) },
      model: "fixture", adapters: ["local"], runs: 1, compaction: "off", timeouts: { navigation: 1000, correction: 1000 }, protocol: ["Test fixture only"],
      trials: [{ caseId: navigation.task.id, kind: "navigation", execution, patch: null, captureError: null, grade: null, requestedEffort: "max", gatewayObservations: [], compactionUsage: null, graderDurationMs: 0 }] };
    const raw = JSON.stringify(data); await writeFile(join(campaign, "results.json"), raw);
    const scored = await scoreCampaign(campaign, join(root, "evaluation"));
    assert.equal(scored.trials[0]!.grade!.status, "correct");
    assert.equal(scored.modelCallsByGrader, 0); assert.equal(scored.tokensByGrader, 0);
    assert.equal(await readFile(join(campaign, "results.json"), "utf8"), raw);
    const summary = summarizeCode(scored);
    assert.equal(summary[0]!.correct, 1); assert.equal(summary[0]!.durationCorrect.n, 1);
    await writeFile(join(campaign, "answer.txt"), "tampered");
    const corrupt = await scoreCampaign(campaign, join(root, "corrupt"));
    assert.equal(corrupt.trials[0]!.grade!.status, "error");
    assert.equal(summarizeCode(corrupt)[0]!.graded, 0);
    const cli = await runProcess({ command: process.execPath, args: ["tools/bench-code/cli.ts", "score", "--campaign", campaign, "--output", join(root, "cli-error")],
      cwd: process.cwd(), env: { PATH: process.env.PATH } }, 5000);
    assert.equal(cli.exitCode, 1);
    const interrupted = await scoreCampaign(campaign, join(root, "cancelled"), AbortSignal.abort());
    assert.equal(interrupted.evaluationStatus, "interrupted"); assert.equal(interrupted.trials[0]!.grade, null);
    assert.equal(await readFile(join(campaign, "results.json"), "utf8"), raw);
    await writeFile(join(campaign, "navigation-prompt.txt"), "tampered");
    await assert.rejects(scoreCampaign(campaign, join(root, "bad-prompt")), /Prompt hash mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("code CLI help stays offline and documents explicit compaction and staged gate", async () => {
  const help = await runProcess({ command: process.execPath, args: ["tools/bench-code/cli.ts", "--help"], cwd: process.cwd(), env: { PATH: process.env.PATH } }, 5000);
  assert.equal(help.exitCode, 0); assert.match(help.stdout, /--compaction off\|on/); assert.match(help.stdout, /--preflight-campaign/);
});
