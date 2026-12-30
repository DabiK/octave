import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Native paths, including when invoked from Git Bash or an external project.
const root = fileURLToPath(new URL("../../", import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH = join(root, ".harness-state", "browsers");
process.env.NO_UPDATE_NOTIFIER = "1";
const home = process.env.OCTAVE_PLAYWRIGHT_HOME;
if (home) {
  mkdirSync(home, { recursive: true });
  Object.assign(process.env, {
    HOME: home, TMPDIR: home, PLAYWRIGHT_MCP_OUTPUT_DIR: join(home, "output"), PLAYWRIGHT_MCP_BROWSER: "chromium",
    ...(process.platform === "win32" ? { USERPROFILE: home, LOCALAPPDATA: home, TEMP: home, TMP: home } : {}),
  });
}
await import("../../node_modules/@playwright/cli/playwright-cli.js");
