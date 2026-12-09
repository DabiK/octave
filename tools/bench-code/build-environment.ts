import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runProcess } from "../bench/process.ts";
import { sha256 } from "../bench/inputs.ts";
import { privateEnvironment } from "../bench/adapters.ts";
import { loadEnvironment } from "./campaign.ts";

const project = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const directory = dirname(fileURLToPath(import.meta.url));

/** Gateway-only correction: retain the exact validated candidate images/runtime and record new transport provenance. */
export async function rebuildGatewayEnvironment(previousPath: string, output: string, signal?: AbortSignal, docker = "/usr/local/bin/docker") {
  const previous = await loadEnvironment(previousPath);
  const previousRaw = JSON.parse(await readFile(previousPath, "utf8"));
  output = resolve(output); await mkdir(output, { mode: 0o700 });
  const context = await mkdtemp(join(tmpdir(), "codebench-gateway-build-"));
  try {
    await cp(join(directory, "environment/Dockerfile"), join(context, "Dockerfile"));
    const source = await readFile(join(directory, "gateway.ts"));
    await writeFile(join(context, "gateway.ts"), source, { mode: 0o644 });
    const built = await runProcess({ command: docker, args: ["build", "--platform", "linux/amd64", "--target", "gateway", "--iidfile", join(context, "gateway.id"), "."],
      cwd: context, env: privateEnvironment(context, process.env) }, 300_000, signal);
    await writeFile(join(output, "gateway-build.log"), built.stdout + built.stderr, { mode: 0o600 });
    if (built.exitCode !== 0 || built.interrupted || built.timedOut || built.truncated || built.spawnError) throw new Error("Gateway image build failed/interrupted; evidence retained");
    const gateway = (await readFile(join(context, "gateway.id"), "utf8")).trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(gateway)) throw new Error("Invalid gateway image ID");
    const evidence = { ...previousRaw, images: { ...previous.env.images, gateway }, gatewayRebuild: {
      createdAt: new Date().toISOString(), previousEnvironmentSha256: previous.hash, sourceSha256: sha256(source),
    } };
    for (const name of ["source-snapshot.json", "cli-package-lock.json"]) await cp(join(resolve(previousPath, ".."), name), join(output, name));
    await writeFile(join(output, "environment.json"), JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
    await loadEnvironment(join(output, "environment.json"));
    return evidence;
  } finally { await rm(context, { recursive: true, force: true }); }
}
export async function buildEnvironment(output: string, docker = "/usr/local/bin/docker", signal?: AbortSignal, cliLockPath?: string) {
  output = resolve(output); await mkdir(output, { mode: 0o700 });
  const context = await mkdtemp(join(tmpdir(), "codebench-build-"));
  const run = async (command: string, args: string[], timeout = 120_000, log?: string) => {
    // No .env/auth read, and no credentials forwarded into build processes.
    signal?.throwIfAborted();
    const p = await runProcess({ command, args, cwd: context, env: { PATH: process.env.PATH, HOME: context, LANG: "C.UTF-8" } }, timeout, signal);
    if (log) await writeFile(join(output, log), p.stdout + p.stderr, { mode: 0o600 });
    if (p.exitCode !== 0 || p.timedOut || p.truncated || p.spawnError) throw new Error(p.stderr.slice(-3000) || "Environment build failed");
    return p;
  };
  try {
    await cp(join(directory, "environment/Dockerfile"), join(context, "Dockerfile"));
    await cp(join(directory, "gateway.ts"), join(context, "gateway.ts"));
    await writeFile(join(context, "package.json"), JSON.stringify({ name: "codebench-cli-environment", version: "1.0.0", private: true, dependencies: {
      "@openai/codex": "0.173.0", "@anthropic-ai/claude-code": "2.1.332", "@opencode/cli": "2.1.2",
    } }));
    if (cliLockPath) await cp(resolve(cliLockPath), join(context, "package-lock.json"));
    else await run("npm", ["install", "--package-lock-only", "--ignore-scripts"]);
    await cp(join(context, "package.json"), join(context, "cli-package.json"));
    await cp(join(context, "package-lock.json"), join(context, "cli-package-lock.json"));
    const runtime = join(context, "runtime"); await mkdir(runtime);
    for (const file of ["package.json", "package-lock.json", "src", "python", "vendor/prime-agent-runtime"])
      await cp(join(project, file), join(runtime, file), { recursive: true, filter: path => !path.includes("__pycache__") });
    for (const file of ["tools/bench/local-trace.ts", "tools/bench/process.ts", "tools/bench/inputs.ts", "tools/bench/types.ts", "tools/bench-code/local-worker.ts", "tools/bench-code/model-access.ts", "tools/bench-code/profile.ts", "tools/bench-code/mode.ts"]) {
      await mkdir(dirname(join(runtime, file)), { recursive: true }); await cp(join(project, file), join(runtime, file));
    }
    const snapshot: { path: string; sha256: string; bytes: number }[] = [];
    const walk = async (directory: string, prefix = "") => {
      for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const path = prefix + entry.name;
        if (entry.isDirectory()) await walk(join(directory, entry.name), path + "/");
        else if (entry.isFile()) { const data = await readFile(join(directory, entry.name)); snapshot.push({ path, sha256: sha256(data), bytes: data.length }); }
        else throw new Error("Runtime snapshot contains an unsupported symlink");
      }
    };
    await walk(runtime);
    const evidence: Record<string, unknown> = { schemaVersion: 1, startedAt: new Date().toISOString(), versions: { node: "24.12.0", codex: "0.173.0", opencode: "2.1.2", claude: "2.1.332" }, images: {} };
    for (const target of ["gateway", "agent", "navigation"]) {
      await run(docker, ["build", "--platform", "linux/amd64", "--target", target, "--iidfile", join(context, `${target}.id`), "."], 1_800_000, `${target}-build.log`);
      (evidence.images as Record<string, string>)[target] = (await readFile(join(context, `${target}.id`), "utf8")).trim();
    }
    await cp(join(context, "cli-package-lock.json"), join(output, "cli-package-lock.json"));
    evidence.cliLockSha256 = sha256(await readFile(join(context, "cli-package-lock.json")));
    await writeFile(join(output, "source-snapshot.json"), JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
    evidence.sourceSnapshotSha256 = sha256(await readFile(join(output, "source-snapshot.json")));
    await writeFile(join(output, "environment.json"), JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
    return evidence;
  } finally { await rm(context, { recursive: true, force: true }); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Usage: node tools/bench-code/build-environment.ts NEW_OUTPUT");
  console.log(await buildEnvironment(process.argv[2]));
}
