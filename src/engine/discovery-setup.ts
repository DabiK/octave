import { spawn } from "node:child_process";
import { delimiter, isAbsolute, join } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { discoveryEnabled } from "../discovery-config.ts";
import { killWindowsTree } from "../infra/kill-windows-tree.ts";
import { projectPython } from "../infra/platform.ts";
import { localKernelRoot } from "../infra/local-kernel.ts";

/** Only the installation's own setup script may download the fixed model.
 * The opened project's cwd, client-provided arguments and provider credentials stay out of the process. */
export async function updateDiscovery(enabled: boolean, signal: AbortSignal, root = localKernelRoot): Promise<void> {
  const deadline = AbortSignal.timeout(enabled ? 25 * 60_000 : 8_000);
  const stop = AbortSignal.any([signal, deadline]);
  stop.throwIfAborted();
  const path = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  // Finder launches may omit the usual directories for the Ollama CLI.
  const windows = process.platform === "win32";
  const defaults = windows
    ? (process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, "Programs", "Ollama")] : [])
    : ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"];
  const env = {
    HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    ...(windows ? {
      SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA,
      TEMP: process.env.TEMP, TMP: process.env.TMP, NoDefaultCurrentDirectoryInExePath: "1",
    } : {}),
    PATH: [...path, ...defaults.filter(isAbsolute)].join(delimiter), PYTHONUTF8: "1",
    PYTHONNOUSERSITE: "1", OLLAMA_HOST: "127.0.0.1:11434",
  };
  const args = ["-B", join(root, "tools/discovery/setup.py")];
  if (!enabled) args.push("--disable");
  const ok = await new Promise<boolean>(resolve => {
    const child = spawn(projectPython(root), args, { cwd: root, env, stdio: "ignore", detached: !windows, windowsHide: true });
    // On macOS and Linux the process group includes any active ollama pull.
    const killGroup = (signal: NodeJS.Signals) => {
      if (child.pid) try { process.kill(-child.pid, signal); } catch { /* Already exited. */ }
    };
    let grace: NodeJS.Timeout | undefined;
    const abort = () => {
      if (windows) {
        if (child.pid && child.exitCode === null && child.signalCode === null && !killWindowsTree(child.pid)) child.kill();
        return;
      }
      killGroup("SIGTERM");
      grace = setTimeout(() => killGroup("SIGKILL"), 1_000);
    };
    stop.addEventListener("abort", abort, { once: true });
    child.once("error", () => resolve(false));
    child.once("close", code => {
      clearTimeout(grace);
      stop.removeEventListener("abort", abort);
      resolve(code === 0);
    });
  });
  if (!ok || discoveryEnabled(root) !== enabled) {
    if (deadline.aborted) throw new AgentRunError("Discover setup timed out. Please try again.");
    throw new AgentRunError(enabled
      ? "Discover setup failed. Install and start Ollama on 127.0.0.1:11434, then try again."
      : "Could not disable Discover. Check write access to the Octave installation and try again.");
  }
}
