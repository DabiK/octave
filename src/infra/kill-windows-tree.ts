import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** Kill a still-owned process and its children, including Python behind a Windows venv launcher. */
export function killWindowsTree(pid: number): boolean {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const result = spawnSync(join(system, "System32", "taskkill.exe"), ["/F", "/T", "/PID", String(pid)], {
    cwd: system, windowsHide: true, stdio: "ignore", timeout: 3_000,
  });
  return result.status === 0;
}
