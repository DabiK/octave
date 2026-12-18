import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PYTHON_STAMP, pythonRecipe } from "../bin/update.ts";

// Un seul paquet tiers, dill : copie des variables Python pour task.fork/checkpoint (snapshot upstream).
const root = fileURLToPath(new URL("../", import.meta.url));
const result = spawnSync("uv", ["venv", "--no-project", "--no-config", "--clear", "--python", "3.14.2", ".venv"], {
  cwd: root, stdio: "inherit",
});
if (result.error) console.error(result.error.message);
const dill = result.status === 0 ? spawnSync("uv", ["pip", "install", "--no-config", "--python", ".venv", "dill==0.4.1"], { cwd: root, stdio: "inherit" }) : result;
if (dill.error) console.error(dill.error.message);
// Tampon de la recette qui a fait ce .venv : octave update le refait quand ce fichier change.
if (dill.status === 0) writeFileSync(join(root, PYTHON_STAMP), `${pythonRecipe(root)}\n`);
process.exitCode = dill.status ?? 1;
