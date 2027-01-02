// Fabrique la version téléchargeable d'Octave pour cette machine, dans la CI (.github/workflows/release.yml) :
//   node scripts/build-release.ts <dossier de sortie>
// octave-<plateforme>-<arch>.tar.gz contient octave/app (le code suivi par Git, ses dépendances, la page et la fenêtre construites)
// et octave/runtime (le Node qui lance ce script, avec npm, et uv). Python, Chromium et la micro-VM se préparent à l'installation.
// À lancer dans une copie propre, après npm ci. GOOGLE_CLIENT_JSON, s'il est donné, devient google-client.json : jamais affiché.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BUNDLE, bundleOf, RUNTIME } from "../bin/bundle.ts";
import { buildPage, pageFingerprint, pageState, PAGE_STAMP } from "../bin/page.ts";
import { archiveName } from "../bin/release-download.ts";
import { findInPath, npmFor, run, withNode } from "../bin/update.ts";
import { packagedApp } from "../desktop/state.mjs";
import { googleApp } from "../src/plugins/google-app.ts";

/** Rien de ceci ne sert une fois Octave installé. */
const LEFT_OUT = /^(?:\.github|assets|benchmark-results|features|showcase\/(?!factory\/cases\/)[^/]+|tests|docs\/(?:research|site|validation)|tools\/(?!discovery\/)[^/]+)(?:\/|$)|^(?:cucumber\.mjs|\.gitignore|\.gitattributes)$/;

const home = resolve(import.meta.dirname, ".."), out = resolve(process.argv[2] ?? "distribution"), windows = process.platform === "win32";
const output = (command: string, args: string[]) => {
  const result = spawnSync(command, args, { cwd: home, encoding: "utf8", maxBuffer: 64 << 20 });
  if (result.error || result.status !== 0) throw new Error(`${command} ${args[0]} failed.`);
  return result.stdout;
};
const scratch = mkdtempSync(join(tmpdir(), "octave-release-")), app = join(scratch, "octave/app"), runtime = join(scratch, "octave/runtime");
try {
  // Retiré aussitôt de l'environnement : ni npm ni les scripts des dépendances n'ont à le voir.
  const client = process.env.GOOGLE_CLIENT_JSON?.trim();
  delete process.env.GOOGLE_CLIENT_JSON;
  const env = withNode(process.execPath, process.env);
  const commit = output("git", ["rev-parse", "HEAD"]).trim(), { version } = JSON.parse(output("git", ["show", "HEAD:package.json"])) as { version: string };
  if (output("git", ["status", "--porcelain", "--untracked-files=no"])) throw new Error("Commit your changes first: a release is named after its commit.");
  for (const file of output("git", ["ls-files", "-z"]).split("\0")) if (file && !LEFT_OUT.test(file)) cpSync(join(home, file), join(app, file), { recursive: true });

  buildPage(home);
  cpSync(join(home, "gui/dist"), join(app, "gui/dist"), { recursive: true });
  npmFor(process.execPath, { cwd: app, env })(["ci", "--omit=dev", "--include=optional", "--no-audit", "--no-fund"], "npm ci failed");
  // Le tampon compte les dépendances installées : celles d'ici n'ont plus les outils de construction.
  writeFileSync(join(app, PAGE_STAMP), `${JSON.stringify({ fingerprint: pageFingerprint(app) })}\n`);

  npmFor(process.execPath, { cwd: home, env })(["--prefix", "desktop", "ci", "--no-audit", "--no-fund", "--include=dev"], "npm --prefix desktop ci failed");
  run(process.execPath, [join(home, "desktop/node_modules/electron/install.js")], { cwd: home, env }, "Electron download failed");
  run(process.execPath, [join(home, "desktop/package.mjs"), "--out", join(app, "desktop/out")], { cwd: home, env }, "Could not package the Octave app");

  // La distribution officielle de Node, sans en-têtes ni manuels. npx et uvx servent aussi aux plugins locaux des personnes sans Node.
  const node = windows ? dirname(process.execPath) : resolve(dirname(process.execPath), ".."), uv = findInPath("uv", process.env.PATH), uvx = findInPath("uvx", process.env.PATH);
  if (!uv || !uvx) throw new Error("uv not found in PATH.");
  for (const name of [...(windows ? ["node.exe", "npm", "npm.cmd", "npx", "npx.cmd", "node_modules/npm"] : ["bin/node", "bin/npm", "bin/npx", "lib/node_modules/npm"]), "LICENSE"]) {
    if (!existsSync(join(node, name))) throw new Error(`${name} is missing from this Node.js. Use an official distribution.`);
    // Les liens de bin/ restent relatifs, sinon ils mèneraient à la machine de la CI.
    cpSync(join(node, name), join(runtime, name), { recursive: true, verbatimSymlinks: true });
  }
  for (const [name, path] of [["uv", uv], ["uvx", uvx]] as const) {
    const target = windows ? join(runtime, `${name}.exe`) : join(runtime, "bin", name);
    cpSync(path, target, { dereference: true });
    if (!windows) chmodSync(target, 0o755);
  }
  const uvVersion = /\d+\.\d+\.\d+/.exec(output(uv, ["--version"]))![0];

  if (client) writeFileSync(join(app, "google-client.json"), client, { mode: 0o600 });
  writeFileSync(join(app, RUNTIME), `node-${process.versions.node}-uv-${uvVersion}-${process.platform}-${process.arch}\n`);
  writeFileSync(join(app, BUNDLE), `${JSON.stringify({ version, commit, entries: [...readdirSync(app), BUNDLE] })}\n`);

  // Ce que l'installation vérifiera chez la personne, vérifié ici d'abord.
  if (bundleOf(app)?.commit !== commit) throw new Error("This version would not be recognized once installed.");
  if (pageState(app) !== "current") throw new Error("The web page would look outdated once installed.");
  if (packagedApp(join(app, "desktop")).state !== "current") throw new Error("The desktop app would look outdated once installed.");
  // agent-resources.ts ne dit rien d'un guide absent.
  for (const guide of ["shared-repl", "playwright-cli"]) if (!existsSync(join(app, ".agents/skills", guide, "SKILL.md"))) throw new Error(`The ${guide} guide is missing from this version.`);
  // Un fichier Google invalide s'arrête ici, pas chez les personnes : googleApp le refuse.
  const google = !!googleApp(scratch, app);

  mkdirSync(out, { recursive: true });
  const archive = join(out, archiveName()), tar = windows ? join(process.env.SystemRoot || "C:/Windows", "System32/tar.exe") : "tar";
  // COPYFILE_DISABLE : sans lui, le tar du Mac ajoute des fichiers « ._ » que les autres comptent comme des vrais.
  run(tar, ["-czf", archive, "-C", scratch, "octave"], { cwd: scratch, env: { ...process.env, COPYFILE_DISABLE: "1" } }, "Could not write the archive");
  writeFileSync(join(out, "latest.json"), `${JSON.stringify({ version, commit })}\n`);
  console.log(`${archive}: Octave ${version} (${commit.slice(0, 7)}), ${google ? "with" : "without"} the Google app.`);
} finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }); }
