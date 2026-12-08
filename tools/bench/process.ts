import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

export interface ProcessSpec { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; stdin?: string }
export interface ProcessResult {
  stdout: string; stderr: string; exitCode: number | null; signal: string | null;
  durationMs: number; firstStdoutMs: number | null; timedOut: boolean; interrupted: boolean; truncated: boolean;
  spawnError: string | null;
}

/** Drain both pipes, cap retained bytes, and terminate the whole private process group. */
export async function runProcess(spec: ProcessSpec, timeoutMs: number, signal?: AbortSignal, maxBytes = 8 * 1024 * 1024): Promise<ProcessResult> {
  const start = performance.now();
  const result: ProcessResult = { stdout: "", stderr: "", exitCode: null, signal: null, durationMs: 0,
    firstStdoutMs: null, timedOut: false, interrupted: false, truncated: false, spawnError: null };
  if (signal?.aborted) { result.interrupted = true; return result; }
  const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
  const output: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
  let retained = 0;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const kill = (sig: NodeJS.Signals) => {
    try { if (child.pid && process.platform !== "win32") process.kill(-child.pid, sig); else child.kill(sig); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") result.spawnError ??= "Process group cleanup failed"; }
  };
  const stop = () => { kill("SIGTERM"); escalation ??= setTimeout(() => kill("SIGKILL"), 1000); };
  const interrupt = () => { result.interrupted = true; stop(); };
  const deadline = setTimeout(() => { result.timedOut = true; stop(); }, timeoutMs);
  signal?.addEventListener("abort", interrupt, { once: true });
  for (const stream of ["stdout", "stderr"] as const) child[stream].on("data", (chunk: Buffer) => {
    if (stream === "stdout") result.firstStdoutMs ??= performance.now() - start;
    const remaining = Math.max(0, maxBytes - retained);
    if (chunk.length > remaining) result.truncated = true;
    if (remaining) { output[stream].push(chunk.subarray(0, remaining)); retained += Math.min(remaining, chunk.length); }
  });
  child.stdin.on("error", () => {}); // EPIPE when a CLI rejects flags before reading its prompt.
  child.stdin.end(spec.stdin ?? "");
  try {
    await new Promise<void>(resolve => {
      child.on("error", error => { result.spawnError = error.message; });
      child.on("close", (code, sig) => { result.exitCode = code; result.signal = sig; resolve(); });
    });
  } finally {
    clearTimeout(deadline);
    clearTimeout(escalation);
    signal?.removeEventListener("abort", interrupt);
    // Also close agents/servers left behind after the main CLI exits normally.
    kill("SIGKILL");
    result.durationMs = performance.now() - start;
    result.stdout = Buffer.concat(output.stdout).toString("utf8");
    result.stderr = Buffer.concat(output.stderr).toString("utf8");
  }
  return result;
}

export function redactor(environment: NodeJS.ProcessEnv): (text: string) => string {
  const secrets = Object.entries(environment).filter(([key, value]) => /KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(key) && value && value.length >= 4)
    .map(([, value]) => value!).sort((a, b) => b.length - a.length);
  return text => {
    for (const secret of secrets) {
      text = text.split(secret).join("[REDACTED]");
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) text = text.split(encoded).join("[REDACTED]");
    }
    return text.replace(/\bBearer\s+[^\s"'\\]+/gi, "Bearer [REDACTED]")
      .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "[REDACTED]")
      .replace(/((?:api[_-]?key|auth[_-]?token|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[REDACTED]");
  };
}
