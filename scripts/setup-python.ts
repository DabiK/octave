import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Aucun paquet Python tiers : le sous-ensemble REPL utilise la stdlib.
const root = fileURLToPath(new URL("../", import.meta.url));
const result = spawnSync("uv", ["venv", "--no-project", "--no-config", "--clear", "--python", "3.14.2", ".venv"], {
  cwd: root, stdio: "inherit",
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
