import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PYTHON_STAMP, pythonRecipe } from "../bin/update.ts";

// Un seul paquet tiers, dill : copie des variables Python pour task.fork/checkpoint (snapshot upstream).
const root = fileURLToPath(new URL("../", import.meta.url));
// Le Python Linux invité de Gondolin (npm run setup:gondolin) vit dans .venv/guest : le .venv est vidé sauf lui, puis recréé
// en place. Rien n'est déplacé : un arrêt à n'importe quel moment le laisse où il est, et le .venv incomplet se refait au lancement suivant.
const venv = join(root, ".venv");
if (existsSync(venv)) for (const entry of readdirSync(venv)) if (entry !== "guest") rmSync(join(venv, entry), { recursive: true, force: true });
const result = spawnSync("uv", ["venv", "--no-project", "--no-config", "--allow-existing", "--python", "3.14.2", ".venv"], {
  cwd: root, stdio: "inherit",
});
if (result.error) console.error(result.error.message);
const dill = result.status === 0 ? spawnSync("uv", ["pip", "install", "--no-config", "--python", ".venv", "--compile-bytecode", "dill==0.4.1"], { cwd: root, stdio: "inherit" }) : result;
if (dill.error) console.error(dill.error.message);
// Un kernel n'écrit jamais de cache (PYTHONDONTWRITEBYTECODE) : sans celui-ci, chacun recompile python/ à son démarrage. Une source modifiée depuis est relue.
if (dill.status === 0) spawnSync(join(venv, process.platform === "win32" ? "Scripts/python.exe" : "bin/python"), ["-m", "compileall", "-q", "python"], { cwd: root, stdio: "inherit" });
// Tampon de la recette qui a fait ce .venv : octave update le refait quand ce fichier change.
if (dill.status === 0) writeFileSync(join(root, PYTHON_STAMP), `${pythonRecipe(root)}\n`);
process.exitCode = dill.status ?? 1;
