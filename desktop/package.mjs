// Construit l'app « Octave » pour cette machine avec @electron/packager : desktop/out/Octave-<plateforme>-<arch>/,
// sans signature de développeur, sans image disque ni mise à jour automatique. `node package.mjs [--out dossier]`.
import { packager } from "@electron/packager";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const desktop = import.meta.dirname;
const at = process.argv.indexOf("--out");
const out = at > 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : join(desktop, "out");

const [path] = await packager({
  dir: desktop, name: "Octave", out, overwrite: true, quiet: true,
  // Sans archive asar : start.mjs compare le code copié à celui du dépôt pour savoir si l'app est à jour.
  asar: false,
  appBundleId: "local.octave.desktop",
  ...(process.platform === "darwin" ? { icon: join(desktop, "icon", "octave.icns") } : {}),
  // Sommes de contrôle du paquet electron installé : avec son zip en cache, l'empaquetage ne touche pas le réseau.
  download: { checksums: createRequire(import.meta.url)("electron/checksums.json") },
  // L'app n'emporte que son code et l'icône de ses fenêtres : ni outils, ni tests, ni sortie.
  ignore: [/^\/out(\/|$)/, /^\/test(\/|$)/, /^\/(start|package|state)\.mjs$/, /^\/(rules|state)\.d\.mts$/, /^\/\.gitignore$/,
    /^\/icon\/(make-icon\.mjs|octave\.icns)$/],
});
process.stdout.write(`App written to ${path}\n`);
