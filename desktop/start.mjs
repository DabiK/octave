// Point d'entrée de la fenêtre d'Octave, lancé par le vrai Node depuis le dossier de travail :
//   node <dépôt>/desktop/start.mjs [--cwd dossier] [options de npm run gui : --resume [id], --model …, --effort …, --port N…]
// Il ouvre l'app empaquetée (desktop/out, nommée « Octave ») si elle est à jour, sinon l'Electron de desktop/node_modules.
// Ce Node devient OCTAVE_NODE, ce dépôt OCTAVE_HOME et son .env.local OCTAVE_ENV_FILE, sauf si l'environnement les donne déjà.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = dirname(fileURLToPath(import.meta.url));
/** Code de l'app copié tel quel par `npm run package` : l'app empaquetée ne sert que s'il n'a pas changé, ni la version d'Electron. */
const APP_FILES = ["main.mjs", "rules.mjs", "icon/octave.png"];

function packagedApp() {
  if (process.platform !== "darwin") return undefined;
  const out = join(desktop, "out", `Octave-darwin-${process.arch}`), binary = join(out, "Octave.app", "Contents", "MacOS", "Octave");
  if (!existsSync(binary)) return undefined;
  const copied = join(out, "Octave.app", "Contents", "Resources", "app");
  const pinned = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).devDependencies?.electron;
  const same = APP_FILES.every(file => existsSync(join(copied, file)) && readFileSync(join(copied, file)).equals(readFileSync(join(desktop, file))))
    && existsSync(join(out, "version")) && readFileSync(join(out, "version"), "utf8").trim() === pinned;
  if (same) return binary;
  process.stderr.write("App empaquetée périmée : la fenêtre s’ouvre avec Electron de développement. Reconstruisez-la : npm --prefix desktop run package\n");
  return undefined;
}

function electron() {
  try { return String(createRequire(import.meta.url)("electron")); }
  catch { return undefined; }
}

const packaged = packagedApp(), development = packaged ? undefined : electron();
if (!packaged && !development) {
  process.stderr.write("[erreur] Electron absent : lancez npm --prefix desktop ci\n");
  process.exit(1);
}
// Chemins résolus depuis le dossier de la commande : le lanceur, lui, tourne dans le dossier de travail.
const home = resolve(process.env.OCTAVE_HOME?.trim() || join(desktop, ".."));
// Un nom nu (`node`) reste à chercher dans le PATH ; un chemin est résolu.
const node = process.env.OCTAVE_NODE?.trim() || process.execPath;
// Comme `octave --gui` : les clés du dépôt (.env.local), jamais celles du projet ouvert.
const env = { ...process.env, OCTAVE_NODE: /[\\/]/.test(node) ? resolve(node) : node, OCTAVE_HOME: home,
  OCTAVE_ENV_FILE: resolve(process.env.OCTAVE_ENV_FILE?.trim() || join(home, ".env.local")) };
// Héritée d'un hôte bâti sur Electron, elle ferait tourner l'app comme un simple Node.
delete env.ELECTRON_RUN_AS_NODE;
// L'app a son propre groupe de processus : Ctrl+C n'atteint que ce point d'entrée, qui le relaie une fois.
// Electron ne prend qu'un signal en douceur, comme Cmd+Q ; le suivant le tue.
const child = packaged
  ? spawn(packaged, process.argv.slice(2), { stdio: "inherit", env, detached: true })
  : spawn(development, [desktop, ...process.argv.slice(2)], { stdio: "inherit", env, detached: true });
// Un signal à ce processus, ou Ctrl+C au terminal, ferme la fenêtre, qui arrête le lanceur : on attend sa sortie pour rendre son code.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { child.kill(signal); });
child.once("error", error => { process.stderr.write(`[erreur] Fenêtre impossible à lancer : ${error.message}\n`); process.exitCode = 1; });
child.once("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1); });
