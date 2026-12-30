// Point d'entrée de la fenêtre d'Octave, lancé par le vrai Node depuis le dossier de travail :
//   node <dépôt>/desktop/start.mjs [--cwd dossier] [options de npm run gui : --resume [id], --model …, --effort …, --port N…]
// Il ouvre l'app empaquetée (desktop/out, nommée « Octave ») si elle est à jour, sinon l'Electron de desktop/node_modules.
// Ce Node devient OCTAVE_NODE, ce dépôt OCTAVE_HOME et son .env.local OCTAVE_ENV_FILE, sauf si l'environnement les donne déjà.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packagedApp } from "./state.mjs";

const desktop = dirname(fileURLToPath(import.meta.url));

function packaged() {
  const app = packagedApp(desktop);
  if (app.state === "stale") process.stderr.write("The packaged app is out of date. Opening with development Electron. Rebuild with npm --prefix desktop run package\n");
  return app.binary;
}

function electron() {
  try { return String(createRequire(import.meta.url)("electron")); }
  catch { return undefined; }
}

const app = packaged(), development = app ? undefined : electron();
if (!app && !development) {
  process.stderr.write("[error] Electron is missing. Run npm --prefix desktop ci\n");
  process.exit(1);
}
// Chemins résolus depuis le dossier de la commande : le lanceur, lui, tourne dans le dossier de travail.
const home = resolve(process.env.OCTAVE_HOME?.trim() || join(desktop, ".."));
// Un nom nu (`node`) reste à chercher dans le PATH ; un chemin est résolu.
const node = process.env.OCTAVE_NODE?.trim() || process.execPath;
// Comme `octave --gui` : les clés du dépôt (.env.local), jamais celles du projet ouvert.
// OCTAVE_DESKTOP_ENTRY dit à la fenêtre qu'un terminal l'a ouverte : elle le retire avant de lancer le reste.
const env = { ...process.env, OCTAVE_DESKTOP_ENTRY: "1", OCTAVE_NODE: /[\\/]/.test(node) ? resolve(node) : node, OCTAVE_HOME: home,
  OCTAVE_ENV_FILE: resolve(process.env.OCTAVE_ENV_FILE?.trim() || join(home, ".env.local")) };
// Héritée d'un hôte bâti sur Electron, elle ferait tourner l'app comme un simple Node.
delete env.ELECTRON_RUN_AS_NODE;
// L'app a son propre groupe de processus : Ctrl+C n'atteint que ce point d'entrée, qui le relaie une fois.
// Electron ne prend qu'un signal en douceur, comme Cmd+Q ; le suivant le tue.
// Le shell de npm sous Windows ne développe pas $INIT_CWD. Lire le dossier sans passer par un shell.
const args = process.argv.slice(2);
if (args[0] === "--npm-cwd") args.splice(0, 1, "--cwd", process.env.INIT_CWD || process.cwd());
const child = app
  ? spawn(app, args, { stdio: "inherit", env, detached: true })
  : spawn(development, [desktop, ...args], { stdio: "inherit", env, detached: true });
// Un signal à ce processus, ou Ctrl+C au terminal, ferme la fenêtre comme Cmd+Q : on attend sa sortie pour rendre son code.
// Sous Windows, child.kill tuerait Electron sans préavis. Il surveille la sortie de ce processus.
if (process.platform !== "win32") {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { child.kill(signal); });
}
child.once("error", error => { process.stderr.write(`[error] Could not open the window: ${error.message}\n`); process.exitCode = 1; });
child.once("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1); });
