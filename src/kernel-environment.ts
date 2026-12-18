import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { SESSION_ID_PATTERN } from "./session-log.ts";

/** An explicit environment, not a copy of the provider/CLI host's environment. */
export function kernelEnvironment(pythonPath: string, binDir: string, source: NodeJS.ProcessEnv = process.env, sessionId?: string) {
  const home = source.HOME || (process.platform === "win32" ? source.USERPROFILE : undefined) || homedir();
  if (!isAbsolute(home)) throw new Error("Python : HOME doit être un chemin absolu.");
  // Creating a private child also verifies that the effective HOME is writable.
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const directory = mkdtempSync(join(home, ".harness-runtime-"));
  const journal = join(directory, "processes.jsonl");
  let shortDirectory: string | undefined;
  function removeDirectories() {
    if (shortDirectory) rmSync(shortDirectory, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
  try {
    for (const name of ["tmp", "cache", "config", "data", "state"])
      mkdirSync(join(directory, name), { mode: 0o700 });
    const network = source.HARNESS_NETWORK_MODE ?? "unknown";
    if (!["unknown", "disabled", "restricted", "enabled"].includes(network)) throw new Error("HARNESS_NETWORK_MODE invalide.");
    const shell = source.PRIME_AGENT_BASH_SHELL;
    if (shell && !isAbsolute(shell)) throw new Error("Python : le shell configuré doit être un chemin absolu.");
    // Le socket Unix de la CLI est limité à 103 octets, suffixe de Playwright inclus.
    if (process.platform !== "win32" && Buffer.byteLength(join(directory, "playwright")) > 60)
      shortDirectory = mkdtempSync("/tmp/octave-pw-");
    const env: NodeJS.ProcessEnv = {
      PATH: binDir + delimiter + (source.PATH ?? (process.platform === "win32" ? `${source.SYSTEMROOT ?? source.SystemRoot}\\System32` : "/usr/local/bin:/usr/bin:/bin")),
      OCTAVE_PLAYWRIGHT_HOME: join(shortDirectory ?? directory, "playwright"),
      PLAYWRIGHT_CLI_SESSION: "octave-" + basename(directory).slice(-6),
      HOME: home,
      ...(process.platform === "win32" ? { USERPROFILE: home, SYSTEMROOT: source.SYSTEMROOT ?? source.SystemRoot } : {}),
      TMPDIR: join(directory, "tmp"), TMP: join(directory, "tmp"), TEMP: join(directory, "tmp"),
      XDG_CACHE_HOME: join(directory, "cache"), XDG_CONFIG_HOME: join(directory, "config"),
      XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"),
      PYTHONPATH: pythonPath, PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8",
      PIP_NO_INPUT: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1",
      HARNESS_NETWORK_MODE: network,
      ...(shell ? { PRIME_AGENT_BASH_SHELL: shell } : {}),
      PRIME_AGENT_INTERNAL_ORPHAN_PROCESS_JOURNAL: journal,
      PRIME_AGENT_KERNEL_OWNER_PID: String(process.pid),
      ...(sessionId && SESSION_ID_PATTERN.test(sessionId) ? { OCTAVE_SESSION_ID: sessionId } : {}),
    };
    return { env, dispose(kernelPid?: number) {
      // The vendor journals each new process group before releasing its launch gate.
      // Reap only this kernel's still-active groups, after the kernel has exited.
      if (process.platform !== "win32" && kernelPid) {
        let contents = "";
        try { contents = readFileSync(journal, "utf8"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        const active = new Map<number, boolean>();
        for (const line of contents.split("\n")) {
          let row;
          try { row = JSON.parse(line); } catch { continue; } // partial final write
          if (row?.version === 1 && row.ownerPid === process.pid && row.kernelPid === kernelPid &&
              Number.isSafeInteger(row.pid) && row.pid > 1 && typeof row.active === "boolean") active.set(row.pid, row.active);
        }
        for (const [pid, live] of active) if (live) {
          try { process.kill(-pid, "SIGKILL"); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
        }
      }
      // Windows containment is the vendor's kill-on-close Job Object.
      removeDirectories();
    } };
  } catch (error) {
    removeDirectories();
    throw error;
  }
}
