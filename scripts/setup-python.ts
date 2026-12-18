import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PYTHON_STAMP, pythonRecipe } from "../bin/update.ts";

// Un seul paquet tiers, dill : copie des variables Python pour task.fork/checkpoint (snapshot upstream).
const root = fileURLToPath(new URL("../", import.meta.url));
// Le Python Linux invité de Gondolin (npm run setup:gondolin) vit dans .venv/guest : --clear l'effacerait. Il est mis de côté
// dans .harness-state (ignoré par git), puis remis, même après un échec ; un arrêt brutal le retrouve au lancement suivant.
const guest = join(root, ".venv/guest"), aside = join(root, ".harness-state/venv-guest");
if (existsSync(guest)) { rmSync(aside, { recursive: true, force: true }); mkdirSync(join(root, ".harness-state"), { recursive: true }); renameSync(guest, aside); }
let status: number | null = 1;
try {
  const result = spawnSync("uv", ["venv", "--no-project", "--no-config", "--clear", "--python", "3.14.2", ".venv"], {
    cwd: root, stdio: "inherit",
  });
  if (result.error) console.error(result.error.message);
  const dill = result.status === 0 ? spawnSync("uv", ["pip", "install", "--no-config", "--python", ".venv", "dill==0.4.1"], { cwd: root, stdio: "inherit" }) : result;
  if (dill.error) console.error(dill.error.message);
  status = dill.status;
  // Tampon de la recette qui a fait ce .venv : octave update le refait quand ce fichier change.
  if (status === 0) writeFileSync(join(root, PYTHON_STAMP), `${pythonRecipe(root)}\n`);
} finally {
  if (existsSync(aside)) { mkdirSync(join(root, ".venv"), { recursive: true }); renameSync(aside, guest); }
}
process.exitCode = status ?? 1;
