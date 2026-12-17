import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Authorize } from "../ports/authorize.ts";
import { localKernelRoot } from "./local-kernel.ts";

const startupError = () => new Error("Impossible de démarrer l’évaluateur authorize.");

/** Le dill vient exclusivement du principal de confiance, jamais d’un invité. */
export async function startAuthorizer(encoded: string, signal: AbortSignal): Promise<{
  authorize: Authorize; close(): Promise<void>;
}> {
  if (signal.aborted || /[\r\n]/.test(encoded)) throw startupError();
  const executable = join(localKernelRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const child = spawn(executable, ["-I", "-B", join(localKernelRoot, "python/harness_authorize.py")], {
    cwd: localKernelRoot, env: {}, stdio: ["pipe", "pipe", "ignore"],
  });

  // Une ligne par requête, un octet par réponse, dans l’ordre (y compris l’initialisation).
  const pending: ((allowed: boolean) => void)[] = [];
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", stop);
    for (const resolve of pending.splice(0)) resolve(false);
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill("SIGKILL");
  }
  const closed = new Promise<void>(resolve => child.once("close", () => { stop(); resolve(); }));
  const close = () => { stop(); return closed; };
  signal.addEventListener("abort", stop, { once: true });
  child.on("error", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  child.stdout.on("end", stop);
  child.stdout.on("data", (chunk: Buffer) => {
    for (const byte of chunk) {
      if (!pending.length || byte > 1) return stop();
      pending.shift()!(byte === 1);
    }
  });

  function request(line: string, timeout: number): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    return new Promise(resolve => {
      // Une réponse tardive ne doit jamais pouvoir autoriser la requête suivante.
      const timer = setTimeout(stop, timeout);
      pending.push(allowed => { clearTimeout(timer); resolve(allowed); });
      child.stdin.write(line + "\n");
    });
  }

  if (!await request(encoded, 5000) || stopped) {
    await close();
    throw startupError();
  }
  return { authorize: (_, action) => request(JSON.stringify(action), 2000), close };
}
