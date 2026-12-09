import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { freezeInputs, copyInputs, sha256 } from "../bench/inputs.ts";
import type { FrozenInput } from "../bench/inputs.ts";
import { privateEnvironment } from "../bench/adapters.ts";
import { redactor, runProcess } from "../bench/process.ts";
import type { ProcessResult } from "../bench/process.ts";

export interface PatchCase {
  schemaVersion: 1; kind: "swe-pro-v2"; id: string; revision: string; selection: string;
  image: string; platform: "linux/amd64"; baseCommit: string; workdir: "/app";
  files: { path: string; url: string; sha256: string; bytes: number }[];
}
export interface PatchGrade {
  grader: "swe-pro-v2-pristine-v1"; patchSha256: string; manifestSha256: string;
  status: "resolved" | "unresolved" | "error"; reward: 0 | 1 | null;
  durationMs: number; exitCode: number | null; error: string | null;
  requiredTests: number; passedRequired: number; image: string;
  artifacts: Record<string, string>;
}
export async function loadPatchCase(path: string): Promise<{ task: PatchCase; root: string; manifestSha256: string; files: FrozenInput[] }> {
  const raw = await readFile(path, "utf8"), task: PatchCase = JSON.parse(raw);
  if (task.schemaVersion !== 1 || task.kind !== "swe-pro-v2" || !/^instance_[\w.-]+$/.test(task.id)
    || !/^[a-f0-9]{40}$/.test(task.revision) || !/^[a-f0-9]{40}$/.test(task.baseCommit)
    || !/^ghcr\.io\/scaleapi\/swe-bench_pro-v2@sha256:[a-f0-9]{64}$/.test(task.image)
    || task.platform !== "linux/amd64" || task.workdir !== "/app") throw new Error("Invalid pinned V2 task");
  const expected = ["instruction.md", "task.toml", "environment/Dockerfile", "solution/gold_patch.diff", "solution/solve.sh",
    "tests/test.sh", "tests/run_script.sh", "tests/parser.py", "tests/config.json", "tests/test_patch.patch"].sort();
  if (JSON.stringify(task.files.map(f => f.path).sort()) !== JSON.stringify(expected)) throw new Error("Unexpected V2 file allowlist");
  const root = resolve(path, "..");
  const files = await freezeInputs(root, task.files.map(f => f.path));
  for (const f of files) {
    const meta = task.files.find(m => m.path === f.path)!;
    if (f.sha256 !== meta.sha256 || f.bytes !== meta.bytes || meta.url !==
      `https://raw.githubusercontent.com/scaleapi/SWE-bench_Pro-os/${task.revision}/v2/tasks/${task.id}/${f.path}`)
      throw new Error(`V2 provenance mismatch: ${f.path}`);
  }
  return { task, root, manifestSha256: sha256(raw), files };
}

export function requiredTests(config: Record<string, unknown>): string[] {
  const parse = (v: unknown): string[] => {
    // This pinned upstream case contains simple Python-literal string lists. Never evaluate Python.
    if (typeof v === "string") {
      const raw = v;
      try { v = JSON.parse(raw); }
      catch { v = JSON.parse(raw.replace(/'/g, '"')); }
    }
    if (!Array.isArray(v) || v.some(x => typeof x !== "string" || !x)) throw new Error("Invalid required test list");
    return v;
  };
  const fail = parse(config.fail_to_pass), pass = parse(config.pass_to_pass);
  if (!fail.length || !pass.length) throw new Error("Empty fail-to-pass or pass-to-pass list refused");
  return [...new Set([...fail, ...pass])];
}

/** No provider or candidate process: only this patch enters a new, unmodified upstream image. */
export async function gradePatch(manifest: string, patch: string, output: string, options: {
  docker?: string; timeoutMs?: number; signal?: AbortSignal; expectedManifestSha256?: string;
} = {}): Promise<PatchGrade> {
  output = resolve(output);
  const { task, files, manifestSha256 } = await loadPatchCase(manifest);
  if (options.expectedManifestSha256 && options.expectedManifestSha256 !== manifestSha256) throw new Error("Pinned verifier manifest changed");
  const config = JSON.parse(files.find(f => f.path === "tests/config.json")!.data.toString("utf8"));
  const required = requiredTests(config);
  await mkdir(output, { mode: 0o700 }); // Refuse to overwrite proofs.
  const state = await mkdtemp(join(tmpdir(), "codebench-grade-"));
  const env = privateEnvironment(state, process.env), clean = redactor(process.env);
  const docker = options.docker ?? "/usr/local/bin/docker";
  const name = `codebench-grade-${randomUUID()}`;
  const started = performance.now();
  const result: PatchGrade = { grader: "swe-pro-v2-pristine-v1", patchSha256: sha256(patch), manifestSha256,
    status: "error", reward: null, durationMs: 0, exitCode: null, error: null,
    requiredTests: required.length, passedRequired: 0, image: task.image, artifacts: {} };
  const call = (args: string[], timeout = 30_000, signal = options.signal) => runProcess({ command: docker, args, cwd: state, env }, timeout, signal);
  const must = (p: ProcessResult) => {
    if (p.exitCode !== 0 || p.spawnError || p.timedOut || p.interrupted || p.truncated)
      throw new Error(p.spawnError ?? (p.timedOut ? "Docker operation timed out" : p.interrupted ? "Interrupted" : clean(p.stderr).slice(-2000) || "Docker operation failed"));
    return p;
  };
  try {
    await writeFile(join(state, "model.patch"), patch, { mode: 0o444 });
    await copyInputs(files.filter(f => f.path.startsWith("tests/")).map(f => ({ ...f, path: f.path.slice(6) })), join(state, "tests"));
    must(await call(["create", "--init", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--name", name, "--platform", task.platform, "--network", "none", "--cpus", "2", "--memory", "4g",
      "-e", "npm_config_offline=true", "-e", "npm_config_audit=false", ...(task.id.toLowerCase().includes("nodebb") ? ["-e", "NODE_OPTIONS=--dns-result-order=ipv4first"] : []), "--entrypoint", "/bin/bash", task.image, "-c",
      `set -eu; cd /app; test "$(git rev-parse HEAD)" = ${task.baseCommit}; mkdir -p /logs/verifier; ` +
      "if test -s /tmp/model.patch; then git -c core.hooksPath=/dev/null apply --check /tmp/model.patch && git -c core.hooksPath=/dev/null apply /tmp/model.patch || { echo PATCH_APPLY_FAILED >&2; exit 42; }; fi; bash /tests/test.sh"]));
    must(await call(["cp", join(state, "tests"), `${name}:/tests`]));
    must(await call(["cp", join(state, "model.patch"), `${name}:/tmp/model.patch`]));
    const proc = await call(["start", "--attach", name], options.timeoutMs ?? 600_000);
    await writeFile(join(output, "docker-stdout.txt"), clean(proc.stdout), { mode: 0o600 });
    await writeFile(join(output, "docker-stderr.txt"), clean(proc.stderr), { mode: 0o600 });
    result.exitCode = proc.exitCode;
    if (proc.timedOut || proc.interrupted || proc.spawnError || proc.truncated) must(proc);
    const cp = await call(["cp", `${name}:/logs/verifier/.`, output]);
    if (cp.exitCode !== 0) throw new Error("Verifier did not produce evidence (patch apply or infrastructure failure)");
    const reward = (await readFile(join(output, "reward.txt"), "utf8")).trim();
    const parsed = JSON.parse(await readFile(join(output, "output.json"), "utf8"));
    if (!["0", "1"].includes(reward) || !Array.isArray(parsed.tests)) throw new Error("Invalid verifier evidence");
    const passed = new Set(parsed.tests.filter((t: { status?: string }) => t.status === "PASSED").map((t: { name: string }) => t.name));
    result.passedRequired = required.filter(t => passed.has(t)).length;
    const expectedReward = result.passedRequired === required.length ? 1 : 0;
    // An empty/failed collection is infrastructure, not a measured failed solution.
    if (!required.some(t => parsed.tests.some((x: { name?: string }) => x.name === t))
      || Number(reward) !== expectedReward || (expectedReward === 1 && proc.exitCode !== 0)) throw new Error("Verifier collection/reward inconsistent");
    result.reward = expectedReward;
    result.status = expectedReward ? "resolved" : "unresolved";
  } catch (error) { result.error = clean(error instanceof Error ? error.message : "Patch grader failed"); }
  finally {
    await runProcess({ command: docker, args: ["rm", "--force", name], cwd: state, env }, 30_000);
    await rm(state, { recursive: true, force: true });
    result.durationMs = performance.now() - started;
  }
  for (const file of ["docker-stdout.txt", "docker-stderr.txt", "reward.txt", "output.json", "run-script-stdout.txt", "run-script-stderr.txt"]) {
    try { const data = clean(await readFile(join(output, file), "utf8")); await writeFile(join(output, file), data, { mode: 0o600 }); result.artifacts[file] = sha256(data); }
    catch { /* Missing evidence is represented by status/error. */ }
  }
  await writeFile(join(output, "grade.json"), clean(JSON.stringify(result, null, 2)) + "\n", { mode: 0o600 });
  return result;
}
