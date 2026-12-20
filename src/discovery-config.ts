import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Resolve relative to Octave itself, including compiled dist/src installations.
// Opening a project must never enable an optional model by its working directory.
const installation = fileURLToPath(new URL(
  existsSync(new URL("../python/harness_task.py", import.meta.url)) ? "../" : "../../", import.meta.url,
));

export function discoveryConfigPath(home = installation): string {
  return join(home, ".harness-state", "discovery", "enabled.json");
}

export function discoveryEnabled(home?: string): boolean {
  const path = discoveryConfigPath(home);
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > 4096) return false;
    const config = JSON.parse(readFileSync(path, "utf8"));
    return config?.version === 1 && config.enabled === true;
  } catch {
    return false;
  }
}
