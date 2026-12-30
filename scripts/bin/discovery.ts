import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectPython } from "../../src/infra/platform.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [tool, ...args] = process.argv.slice(2);
if (!tool || !["setup", "check_catalog", "benchmark"].includes(tool)) throw new Error("Unknown discovery tool");
const run = spawnSync(projectPython(root), ["-X", "utf8", "-B", join(root, `tools/discovery/${tool}.py`), ...args], {
  cwd: root, stdio: "inherit", windowsHide: true,
});
if (run.error) console.error(run.error.message);
process.exitCode = run.status ?? 1;
