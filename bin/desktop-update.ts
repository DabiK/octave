// Processus court du bureau, lancé avec le Node de l’installation, jamais depuis le projet ouvert.
import { fileURLToPath } from "node:url";
import { INCOMPLETE } from "./bundle.ts";
import { checkDesktopUpdate, installationVersion, updateOctave, UpdateIncomplete, UpdateRefusal } from "./update.ts";

const home = fileURLToPath(new URL("..", import.meta.url));
const [action, before, target, stage] = process.argv.slice(2);
// Un terminal lancé par un crochet Git peut encore désigner un autre dépôt.
for (const name of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"]) delete process.env[name];
const options = { home, say: () => {} };
try {
  if (action === "version") console.log(JSON.stringify(installationVersion(home)));
  else if (action === "check") console.log(JSON.stringify(checkDesktopUpdate(options)));
  else if (action === "apply" && before && target) updateOctave({ ...options, plan: { before, target, ...(stage ? { stage } : {}) } });
  else process.exitCode = 2;
} catch (error) {
  // Ni stderr des outils, ni URL Git (qui peut contenir une clé) dans la page.
  if (action === "apply") process.exitCode = error instanceof UpdateIncomplete ? INCOMPLETE : 1;
  else console.log(JSON.stringify({ error: error instanceof UpdateRefusal ? error.message : "Could not read this Octave installation. Check Git and try again." }));
}
