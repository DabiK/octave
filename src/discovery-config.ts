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

/** The saved choice, or undefined if nobody has turned Discover on or off yet. */
export function discoveryChoice(home?: string): boolean | undefined {
  const path = discoveryConfigPath(home);
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > 4096) return undefined;
    const config = JSON.parse(readFileSync(path, "utf8"));
    return config?.version === 1 && typeof config.enabled === "boolean" ? config.enabled : undefined;
  } catch {
    return undefined;
  }
}

export function discoveryEnabled(home?: string): boolean {
  return discoveryChoice(home) === true;
}
