import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { privateEnvironment } from "../bench/adapters.ts";
import { runProcess } from "../bench/process.ts";
import type { ProcessResult } from "../bench/process.ts";

export class DockerScope {
  readonly id = randomUUID();
  readonly network = `codebench-net-${this.id}`;
  readonly gateway = `codebench-gateway-${this.id}`;
  readonly names = new Set<string>();
  readonly state: string;
  readonly env: NodeJS.ProcessEnv;
  readonly docker: string;
  private constructor(state: string, docker: string) { this.state = state; this.env = privateEnvironment(state, process.env); this.docker = docker; }
  static async create(docker = "/usr/local/bin/docker") { return new DockerScope(await mkdtemp(join(tmpdir(), "codebench-docker-")), docker); }
  async call(args: string[], timeoutMs = 30_000, signal?: AbortSignal, extraEnv?: NodeJS.ProcessEnv): Promise<ProcessResult> {
    return runProcess({ command: this.docker, args, cwd: this.state, env: { ...this.env, ...extraEnv } }, timeoutMs, signal);
  }
  must(p: ProcessResult): ProcessResult {
    if (p.exitCode !== 0 || p.spawnError || p.timedOut || p.interrupted || p.truncated)
      throw new Error(p.spawnError ?? (p.timedOut ? "Docker operation timed out" : p.interrupted ? "Interrupted" : p.stderr.slice(-2000) || "Docker operation failed"));
    return p;
  }
  name() { const name = `codebench-agent-${randomUUID()}`; this.names.add(name); return name; }
  async startGateway(image: string, model: string, source: NodeJS.ProcessEnv) {
    const key = source.OPENCODE_GO_API_KEY?.trim() || source.OPENCODE_API_KEY?.trim();
    if (!key) throw new Error("Explicit Go credential required; no auth file is consulted");
    this.must(await this.call(["network", "create", "--internal", this.network]));
    this.names.add(this.gateway);
    // Pass names only in argv; real key is in this child's environment, never a build arg/file.
    this.must(await this.call(["create", "--name", this.gateway, "--network", this.network, "--network-alias", "gateway",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--memory", "256m", "--cpus", "1",
      "-e", "OPENCODE_GO_API_KEY", "-e", `CODEBENCH_MODEL=${model}`, image], 30_000, undefined, { OPENCODE_GO_API_KEY: key }));
    // Only the gateway joins an egress network; agents never receive this attachment or real key.
    this.must(await this.call(["network", "connect", "bridge", this.gateway]));
    this.must(await this.call(["start", this.gateway]));
    this.must(await this.call(["exec", this.gateway, "node", "--input-type=module", "-e",
      "let ready=false;for(let i=0;i<50;i++){try{const r=await fetch('http://127.0.0.1:8080/health');if(r.status===403){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}if(!ready)process.exit(1);"], 15_000));
  }
  async close() {
    for (const name of this.names) await this.call(["rm", "--force", name]);
    await this.call(["network", "rm", this.network]);
    await rm(this.state, { recursive: true, force: true });
  }
}

/** Capture from a trusted fresh helper, ignoring the candidate's Git history/config/tools. */
export async function capturePatch(scope: DockerScope, candidate: string, baseImage: string): Promise<string> {
  const final = join(scope.state, `snapshot-${randomUUID()}`); await mkdir(final);
  scope.must(await scope.call(["cp", `${candidate}:/app/.`, final], 120_000));
  const helper = scope.name();
  try {
    scope.must(await scope.call(["create", "--name", helper, "--user", "0:0", "--network", "none", "--platform", "linux/amd64", "--entrypoint", "/bin/bash", baseImage, "-c",
      "set -eu; rm -rf /candidate/.git; cd /app; " +
      "git -c safe.directory=/app -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir=/app/.git --work-tree=/candidate add --intent-to-add --all; " +
      "git -c safe.directory=/app -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir=/app/.git --work-tree=/candidate diff --no-ext-diff --no-textconv --binary HEAD --"]));
    scope.must(await scope.call(["cp", final, `${helper}:/candidate`], 120_000));
    const p = await scope.call(["start", "--attach", helper], 120_000);
    if (![0, 1].includes(p.exitCode ?? -1) || p.truncated || p.timedOut || p.spawnError) throw new Error("Trusted patch capture failed");
    return p.stdout;
  } finally { await scope.call(["rm", "--force", helper]); scope.names.delete(helper); await rm(final, { recursive: true, force: true }); }
}
