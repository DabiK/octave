import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import type { Adapter } from "./types.ts";
import { GO_MODEL } from "./types.ts";
import type { ProcessSpec } from "./process.ts";

export const defaultModel = (adapter: Adapter, id = GO_MODEL): string => ["local", "opencode"].includes(adapter) ? `opencode-go/${id}` : id;

/** No inherited provider auth, NODE_OPTIONS, custom endpoints, hooks, MCP, or plugin settings. */
export function privateEnvironment(state: string, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP", "SSL_CERT_FILE", "SSL_CERT_DIR"])
    if (source[key]) env[key] = source[key];
  return { ...env, HOME: state, USERPROFILE: state, XDG_CONFIG_HOME: join(state, "config"), XDG_DATA_HOME: join(state, "data"),
    XDG_CACHE_HOME: join(state, "cache"), XDG_STATE_HOME: join(state, "state"), CODEX_HOME: join(state, "codex"),
    CLAUDE_CONFIG_DIR: join(state, "claude"), NO_COLOR: "1", TERM: "dumb" };
}

export async function makeSpec(adapter: Adapter, model: string, workdir: string, state: string, prompt: string,
  source: NodeJS.ProcessEnv, command?: string, trace?: { path: string; requestId: string }): Promise<ProcessSpec> {
  const env = privateEnvironment(state, source);
  await Promise.all([state, env.CODEX_HOME!, env.CLAUDE_CONFIG_DIR!, env.XDG_CONFIG_HOME!, env.XDG_DATA_HOME!, env.XDG_CACHE_HOME!, env.XDG_STATE_HOME!]
    .map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  const goKey = source.OPENCODE_GO_API_KEY?.trim() || source.OPENCODE_API_KEY?.trim();
  if (adapter === "local") {
    if (model.startsWith("openai/")) env.OPENAI_API_KEY = source.OPENAI_API_KEY;
    else env.OPENCODE_GO_API_KEY = goKey;
    // In-memory redaction material only; never forwarded to the Python environment or persisted.
    if (trace) env.HARNESS_TRACE_REDACTION = JSON.stringify(Object.fromEntries(Object.entries(source)
      .filter(([key, value]) => /KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(key) && value && value.length >= 4)));
    const worker = new URL(existsSync(new URL("./local-worker.ts", import.meta.url)) ? "./local-worker.ts" : "./local-worker.js", import.meta.url);
    return { command: process.execPath, args: [fileURLToPath(worker), model, ...(trace ? [trace.path, trace.requestId] : [])], cwd: workdir, env, stdin: prompt };
  }
  if (!goKey) throw new Error("OPENCODE_GO_API_KEY or OPENCODE_API_KEY is required for external Go adapters");
  if (adapter === "codex") {
    env.OPENCODE_API_KEY = goKey;
    return { command: command ?? "codex", cwd: workdir, env, stdin: prompt, args: [
      "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
      "--sandbox", "read-only", "--color", "never", "-C", workdir, "-m", model,
      "-c", 'model_provider="benchmark_go"',
      "-c", 'model_providers.benchmark_go.name="OpenCode Go"',
      "-c", 'model_providers.benchmark_go.base_url="https://opencode.ai/inference/go/openai/v1"',
      "-c", 'model_providers.benchmark_go.env_key="OPENCODE_API_KEY"',
      "-c", 'model_providers.benchmark_go.wire_api="responses"',
      "-c", "model_providers.benchmark_go.requires_openai_auth=false",
      // --ignore-rules covers .rules files; AGENTS.md discovery has its own setting.
      "-c", "project_doc_max_bytes=0",
      "-c", 'shell_environment_policy.inherit="core"',
      "-c", 'shell_environment_policy.exclude=["*KEY*","*TOKEN*","*SECRET*","*PASSWORD*"]',
      "-",
    ] };
  }
  if (adapter === "opencode") {
    env.OPENCODE_API_KEY = goKey;
    env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
    env.OPENCODE_DISABLE_CLAUDE_CODE = "1";
    env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT = "1";
    return { command: command ?? "opencode", cwd: workdir, env, stdin: prompt,
      args: ["run", "--standalone", "--format", "json", "--model", model, "--auto"] };
  }
  env.ANTHROPIC_AUTH_TOKEN = goKey;
  env.ANTHROPIC_BASE_URL = "https://opencode.ai/inference/go/anthropic";
  for (const key of ["ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) env[key] = model;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  return { command: command ?? "claude", cwd: workdir, env, stdin: prompt, args: [
    "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--model", model,
    "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--safe-mode",
    "--permission-mode", "dontAsk", "--permission-prompts", "none",
  ] };
}
