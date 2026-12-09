import { parseSubagents } from "./mode.ts";
import type { SubagentsPolicy } from "./mode.ts";
import { makeSpec } from "../bench/adapters.ts";
import type { Adapter } from "../bench/types.ts";
import type { ProcessSpec } from "../bench/process.ts";
import { parseCodeProfile } from "./profile.ts";
import type { CodeProfile } from "./profile.ts";

export function delegationProtocol(value = "free"): "free" | "fork" | "spawn" {
  if (value !== "free" && value !== "fork" && value !== "spawn") throw new Error("Invalid CODEBENCH_DELEGATION; expected free, fork or spawn");
  return value;
}
/** Local benchmark-only overrides. The documentary adapters retain their original defaults. */
export async function makeCodeSpec(adapter: Adapter, id: string, state: string, correction: boolean, compaction: "on" | "off", trialId: string, profile: CodeProfile = "legacy", subagents: SubagentsPolicy = "enabled"): Promise<ProcessSpec> {
  parseCodeProfile(profile); parseSubagents(subagents);
  if(adapter!=="local" && subagents!=="enabled") throw new Error("Solo policy is local-only");
  const model = adapter === "local" || adapter === "opencode" ? `opencode-go/${id}` : id;
  const spec = await makeSpec(adapter, model, "/app", state, "", { PATH: "/usr/local/bin:/usr/bin:/bin", OPENCODE_GO_API_KEY: "codebench-gateway-not-real" }, adapter);
  const env = Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [k, v?.replace(state, "/state")]));
  const args = [...spec.args];
  if (adapter === "codex") {
    // Explicit parent arbitration: only inside the private, unprivileged candidate container.
    // Bubblewrap cannot create user namespaces on this Docker host; the outer boundary remains.
    args[args.indexOf("--sandbox") + 1] = "danger-full-access";
    const index = args.findIndex(a => a.startsWith("model_providers.benchmark_go.base_url="));
    args[index] = 'model_providers.benchmark_go.base_url="http://gateway:8080/openai/v1"';
    args.splice(args.length - 1, 0, "-c", 'model_reasoning_effort="max"');
  } else if (adapter === "claude") {
    env.ANTHROPIC_BASE_URL = "http://gateway:8080/anthropic";
    args.push("--effort", "max", "--allowedTools", correction ? "Read,Grep,Glob,Bash,Edit,Write" : "Read,Grep,Glob,Bash");
  } else if (adapter === "opencode") {
    args[args.indexOf("--model") + 1] = `${model}#max`;
    // Override only the transport of the catalogued provider; retain native model metadata/variants.
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ providers: { "opencode-go": {
      settings: { baseURL: "http://gateway:8080/openai/v1" },
      // Catalog model settings overlay provider settings in v2.1.2; override the model's transport too.
      models: { [id]: { settings: { baseURL: "http://gateway:8080/openai/v1" } } },
    } } });
  } else {
    // Historical policy is the default; native is an explicit campaign selection.
    // Task timeouts remain owned by the campaign runner.
    return { ...spec, command: "node", args: ["/opt/harness/tools/bench-code/local-worker.ts", model], env: {
      ...env, CODEBENCH_COMPACTION: compaction, CODEBENCH_TRIAL_ID: trialId, CODEBENCH_PROFILE: profile, CODEBENCH_SUBAGENTS: subagents,
      // Exploratory delegation protocol for the fork prototype: free (default), fork or spawn.
      CODEBENCH_DELEGATION: delegationProtocol(process.env.CODEBENCH_DELEGATION),
    } };
  }
  return { ...spec, command: adapter, args, env };
}
