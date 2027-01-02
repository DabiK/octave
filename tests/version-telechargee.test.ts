import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { bundleOf, ownNode } from "../bin/bundle.ts";
import { checkDestination, checkLauncher, defaultSkip, launcherText, replaceApp } from "../bin/install-release.ts";
import { defaultPrepareSteps } from "../bin/prepare.ts";
import { archiveName, releaseBase } from "../bin/release-download.ts";
import { checkDesktopUpdate, installationVersion, recordInstallation, UpdateIncomplete, UpdateRefusal, updateOctave } from "../bin/update.ts";
import { bundledEnvironment, bundledNode } from "../desktop/rules.mjs";
import { packagedApp } from "../desktop/state.mjs";
import { googleApp, hasGoogleApp } from "../src/plugins/google-app.ts";

const repository = join(import.meta.dirname, ".."), posix = { skip: process.platform === "win32", timeout: 60_000 };
const commit = (letter: string) => letter.repeat(40);

function temporary(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-telecharge-")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
function write(home: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(home, name)), { recursive: true }); writeFileSync(join(home, name), text); }
}
/** Une copie téléchargée déjà en place, réduite à son identité. */
function bundle(app: string, letter: string, files: Record<string, string>, runtime = "node-1") {
  write(app, { ...files, "package.json": JSON.stringify({ version: `1.0.${letter}`, type: "module" }), "octave-runtime": `${runtime}\n` });
  write(app, { "octave-release.json": JSON.stringify({ version: `1.0.${letter}`, commit: commit(letter), entries: [...readdirSync(app).filter(name => !name.startsWith(".")), "octave-release.json"] }) });
}

/** Publie une version comme la CI : les vrais programmes d'installation, une préparation qui note seulement ses options. */
function publish(folder: string, letter: string, { files = {}, runtime = "node-1", code = 0 }: { files?: Record<string, string>; runtime?: string; code?: number } = {}) {
  const work = mkdtempSync(join(folder, "travail-")), app = join(work, "octave/app"), tools = join(work, "octave/runtime/bin"), out = join(folder, "publication");
  for (const name of ["bin/bundle.ts", "bin/install-release.ts", "bin/release-download.ts", "bin/update.ts", "desktop/rules.mjs", "src/infra/platform.ts"]) cpSync(join(repository, name), join(app, name));
  bundle(app, letter, { ...files,
    "bin/octave.ts": `console.log(${JSON.stringify(`version ${letter}`)}, process.argv.slice(2).join(" "), process.env.OCTAVE_HOME);`,
    "bin/prepare.ts": `import { appendFileSync } from "node:fs"; appendFileSync(".harness-state/preparation", process.argv.slice(2).join(" ") + "\\n"); process.exitCode = ${code};` }, runtime);
  mkdirSync(tools, { recursive: true }); symlinkSync(process.execPath, join(tools, "node"));
  mkdirSync(out, { recursive: true });
  const archive = join(out, archiveName());
  assert.equal(spawnSync("tar", ["-czf", archive, "-C", work, "octave"]).status, 0);
  writeFileSync(join(out, "SHA256SUMS"), `${createHash("sha256").update(readFileSync(archive)).digest("hex")}  ${archiveName()}\n`);
  writeFileSync(join(out, "latest.json"), JSON.stringify({ version: `1.0.${letter}`, commit: commit(letter) }));
  return pathToFileURL(out).href;
}
function machine(folder: string, url: string) {
  const root = join(folder, "Octave de l'essai"), home = join(folder, "maison");
  const env = { PATH: process.env.PATH, HOME: home, OCTAVE_RELEASE_URL: url, OCTAVE_INSTALL_DIR: root };
  return { root, app: join(root, "app"), launcher: join(home, ".local/bin/octave"), env,
    install: (...args: string[]) => spawnSync("sh", [join(repository, "scripts/get.sh"), ...args], { encoding: "utf8", env }) };
}

test("la commande d'installation pose la version publiée et une commande octave, sans rien laisser derrière elle", posix, t => {
  const folder = temporary(t), { root, app, launcher, env, install } = machine(folder, publish(folder, "a"));
  const result = install("--skip-chromium");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Octave 1\.0\.a is in /);
  assert.match(result.stdout, /export PATH=/, "son dossier n'est pas dans le PATH : dire quoi ajouter");
  const octave = spawnSync(launcher, ["doctor", "un mot"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  assert.equal(octave.stdout.trim(), `version a doctor un mot ${app}`, octave.stderr);
  assert.match(readFileSync(join(app, ".harness-state/preparation"), "utf8"), /^--retenir .*--sans-chromium/);
  assert.deepEqual(readdirSync(root).sort(), ["app", "runtime"]);

  // Relancée, elle répare sans toucher à ce qui appartient à la machine.
  write(app, { ".env.local": "CLE=1", ".venv/python": "là" }); rmSync(join(app, "bin/octave.ts"));
  assert.equal(install().status, 0);
  assert.ok(existsSync(join(app, "bin/octave.ts")));
  assert.equal(readFileSync(join(app, ".env.local"), "utf8"), "CLE=1");
  assert.equal(readFileSync(join(app, ".venv/python"), "utf8"), "là");
});

test("un téléchargement altéré, une machine sans version ou une option inconnue n'installent rien", posix, t => {
  const folder = temporary(t), { root, launcher, install } = machine(folder, publish(folder, "a")), sums = join(folder, "publication/SHA256SUMS");
  assert.equal(install("--inconnue").status, 2);
  writeFileSync(sums, `${"0".repeat(64)}  ${archiveName()}\n`);
  let result = install();
  assert.equal(result.status, 1); assert.match(result.stderr, /does not match its published checksum/);
  writeFileSync(sums, `${"0".repeat(64)}  octave-plan9-x64.tar.gz\n`);
  result = install();
  assert.equal(result.status, 1); assert.match(result.stderr, /no version is published for/);
  assert.deepEqual(readdirSync(root), []);
  assert.equal(existsSync(launcher), false);
  assert.throws(() => releaseBase({ OCTAVE_RELEASE_URL: "http://exemple.test" }), /https/);
});

test("l'installation ne remplace ni un dépôt Git, ni un dossier étranger, ni la commande d'un autre", posix, t => {
  const folder = temporary(t), { app, launcher, install } = machine(folder, publish(folder, "a"));
  write(app, { ".git/HEAD": "" });
  assert.match(install().stderr, /Git checkout/);
  rmSync(app, { recursive: true }); write(app, { "photo.txt": "à moi" });
  assert.match(install().stderr, /was not created by this installer/);
  assert.equal(readFileSync(join(app, "photo.txt"), "utf8"), "à moi");
  rmSync(app, { recursive: true }); write(dirname(launcher), { octave: "#!/bin/sh\necho GNU Octave\n" });
  assert.match(install("--force").stderr, /not written by Octave/);
  assert.match(readFileSync(launcher, "utf8"), /GNU/);
  const other = join(folder, "autre"); write(other, { "bin/octave.ts": "" }); writeFileSync(launcher, launcherText(other));
  assert.match(install().stderr, /another copy of Octave/);
  assert.equal(existsSync(join(app, "octave-release.json")), false);
  assert.equal(install("--force").status, 0);
  assert.doesNotThrow(() => checkLauncher(launcher, app));
});

test("octave update remplace une version téléchargée par la dernière publiée, avec son Node, et garde le reste", posix, t => {
  const folder = temporary(t), url = publish(folder, "a", { files: { "src/retire.ts": "", "ancien/fichier": "" } }), { root, app, launcher, env, install } = machine(folder, url);
  assert.equal(install().status, 0);
  write(app, { ".env.local": "CLE=1" });
  const said: string[] = [], options = { home: app, say: (line: string) => { said.push(line); }, environment: { ...env, PATH: process.env.PATH } };
  assert.deepEqual(checkDesktopUpdate(options), { before: commit("a"), target: commit("a") });
  updateOctave(options);
  assert.match(said.join("\n"), /Already up to date \(aaaaaaa\)/);

  publish(folder, "b", { runtime: "node-2", files: { "src/neuf.ts": "" } });
  const plan = checkDesktopUpdate(options);
  assert.deepEqual(plan, { before: commit("a"), target: commit("b") });
  assert.throws(() => updateOctave({ ...options, plan: { ...plan, before: commit("c") } }), UpdateRefusal);
  assert.throws(() => updateOctave({ ...options, plan: { ...plan, target: commit("c") } }), /newer version was published/);
  assert.equal(bundleOf(app)?.commit, commit("a"));
  updateOctave(options);
  assert.match(said.at(-1)!, /aaaaaaa → bbbbbbb/);
  assert.deepEqual([existsSync(join(app, "src/neuf.ts")), existsSync(join(app, "src/retire.ts")), existsSync(join(app, "ancien"))], [true, false, false]);
  assert.equal(readFileSync(join(app, ".env.local"), "utf8"), "CLE=1");
  assert.deepEqual(readdirSync(join(root, "runtime")), ["node-2"], "l'ancien Node ne sert plus");
  assert.equal(ownNode(app), join(root, "runtime/node-2/bin/node"));
  assert.match(spawnSync(launcher, [], { encoding: "utf8" }).stdout, /^version b/, "la commande déjà posée suit la nouvelle version");
  assert.deepEqual(readdirSync(root).sort(), ["app", "runtime"]);
  assert.equal(existsSync(join(app, ".harness-state/octave-update.lock")), false);

  // Un élément manquant se dit, la nouvelle version restant en place.
  publish(folder, "d", { runtime: "node-2", code: 1 });
  assert.throws(() => updateOctave(options), UpdateIncomplete);
  assert.equal(bundleOf(app)?.commit, commit("d"));
  // Hors ligne : rien ne bouge.
  rmSync(join(folder, "publication"), { recursive: true });
  assert.throws(() => updateOctave(options), /Could not reach the Octave releases/);
  assert.equal(bundleOf(app)?.commit, commit("d"));
});

test("un remplacement qui échoue en route remet l'ancienne version entière", t => {
  const folder = temporary(t), app = join(folder, "app"), fresh = join(folder, "neuf");
  bundle(app, "a", { "src/a.ts": "ancien", "docs/a.md": "ancien" }); bundle(fresh, "b", { "src/a.ts": "neuf", "docs/a.md": "neuf" });
  write(app, { ".env.local": "CLE=1" }); rmSync(join(fresh, "docs"), { recursive: true });
  assert.throws(() => replaceApp(app, fresh), UpdateRefusal);
  assert.equal(bundleOf(app)?.commit, commit("a"));
  assert.deepEqual(["src/a.ts", "docs/a.md", ".env.local"].map(name => readFileSync(join(app, name), "utf8")), ["ancien", "ancien", "CLE=1"]);
  // Interrompu sans pouvoir revenir en arrière : le dossier ne se dit plus complet, et une réinstallation est acceptée.
  rmSync(join(app, "octave-release.json")); mkdirSync(join(app, ".harness-state/previous"), { recursive: true });
  assert.doesNotThrow(() => checkDestination(app));
});

test("l'identité d'une version téléchargée : ignorée dans un dépôt Git, refusée si elle vise les fichiers de la machine", t => {
  const folder = temporary(t), identity = (entries: string[]) => write(folder, { "octave-release.json": JSON.stringify({ version: "1", commit: commit("a"), entries }) });
  write(folder, { "octave-runtime": "node-1" }); identity(["bin"]);
  assert.equal(bundleOf(folder)?.commit, commit("a"));
  for (const entries of [[], [".env.local"], [".venv"], [".."], ["../autre"], ["a/b"]]) { identity(entries); assert.equal(bundleOf(folder), undefined, entries.join()); }
  identity(["bin"]); write(folder, { "octave-runtime": "../ailleurs" });
  assert.equal(bundleOf(folder), undefined);
  write(folder, { "octave-runtime": "node-1", ".git/HEAD": "" });
  assert.equal(bundleOf(folder), undefined);
});

test("les réglages lisent la version téléchargée sans Git, et la préparation ne reconstruit ni la page ni l'app", t => {
  const folder = temporary(t), app = join(folder, "app");
  bundle(app, "a", { "bin/octave.ts": "" });
  assert.deepEqual(installationVersion(app), { version: "1.0.a", installed: undefined, head: commit("a"), dirty: false, release: true });
  recordInstallation(app);
  assert.equal(installationVersion(app).installed, commit("a"));
  const steps = defaultPrepareSteps(app, process.execPath, {});
  for (const step of [steps.page, steps.desktop]) assert.throws(() => step(), /Run the Octave installer again/);
});

test("la fenêtre ouverte sans terminal trouve le Node livré à côté de la version téléchargée", () => {
  const files = new Map([["/o/app/octave-runtime", "node-2\n"], ["/o/runtime/node-2/bin/node", ""]]);
  const read = (path: string) => { const text = files.get(path.replaceAll("\\", "/")); if (text === undefined) throw new Error("absent"); return text; }, exists = (path: string) => files.has(path.replaceAll("\\", "/"));
  assert.equal(bundledNode("/o/app", read, exists, "darwin")?.replaceAll("\\", "/"), "/o/runtime/node-2/bin/node");
  assert.equal(bundledNode("/o/app", read, exists, "win32"), undefined, "Node absent : chercher celui de la machine");
  assert.equal(bundledNode("/depot", read, exists, "darwin"), undefined);
  for (const id of ["..", "../x", ""]) { files.set("/o/app/octave-runtime", id); assert.equal(bundledNode("/o/app", read, () => true, "darwin"), undefined, id); }
  const env = bundledEnvironment({ Path: "C:\\Windows", AUTRE: "1" }, "C:\\Octave\\runtime\\node-2\\node.exe", "win32");
  assert.deepEqual(env, { Path: "C:\\Windows;C:\\Octave\\runtime\\node-2", AUTRE: "1", OCTAVE_NODE: "C:\\Octave\\runtime\\node-2\\node.exe" });
  assert.deepEqual(bundledEnvironment({ PATH: "/usr/bin" }, "/o/runtime/node-2/bin/node", "linux"), { PATH: "/usr/bin:/o/runtime/node-2/bin", OCTAVE_NODE: "/o/runtime/node-2/bin/node" });
});

test("sous Linux, l'app livrée avec une version téléchargée est reconnue ; un dépôt n'en attend pas", t => {
  const desktop = join(temporary(t), "desktop"), out = join(desktop, "out/Octave-linux-x64");
  assert.equal(packagedApp(desktop, "linux", "x64").state, "unsupported");
  const code = { "main.mjs": "1", "rules.mjs": "2", "preload.cjs": "3", "icon/octave.png": "4" };
  write(desktop, { ...code, "package.json": JSON.stringify({ devDependencies: { electron: "45.0.0" } }) });
  write(join(out, "resources/app"), code); write(out, { Octave: "", version: "45.0.0\n" });
  assert.deepEqual(packagedApp(desktop, "linux", "x64"), { state: "current", binary: join(out, "Octave") });
});

test("l'app Google : celle de la personne d'abord, sinon celle livrée avec la version téléchargée, jamais celle d'un dépôt", t => {
  const folder = temporary(t), app = join(folder, "app"), settings = join(folder, "reglages");
  const google = (id: string) => JSON.stringify({ installed: { client_id: `${id}.apps.googleusercontent.com`, client_secret: "secret-essai" } });
  mkdirSync(settings); bundle(app, "a", { "google-client.json": google("livree") });
  assert.equal(hasGoogleApp(settings, app), true);
  assert.match(JSON.stringify(googleApp(settings, app)), /livree/);
  write(settings, { "google-client.json": google("personne") });
  assert.match(JSON.stringify(googleApp(settings, app)), /personne/);
  rmSync(join(settings, "google-client.json")); write(app, { ".git/HEAD": "" });
  assert.equal(hasGoogleApp(settings, app), false);
  assert.equal(googleApp(settings, app), undefined);
});

test("la micro-VM n'est demandée d'office que là où elle peut marcher", t => {
  const folder = temporary(t);
  assert.deepEqual(defaultSkip("darwin", "arm64", ""), []);
  assert.deepEqual(defaultSkip("linux", "x64", folder), ["--sans-gondolin"]);
  assert.deepEqual(defaultSkip("win32", "x64", folder), ["--sans-gondolin"]);
});

test("les scripts d'installation publiés restent lisibles partout : sh strict, PowerShell en ASCII", () => {
  assert.equal(spawnSync("sh", ["-n", join(repository, "scripts/get.sh")]).status ?? 0, 0);
  assert.match(readFileSync(join(repository, "scripts/get.ps1"), "latin1"), /^[\x00-\x7f]*$/, "irm | iex peut lire le script dans une autre page de codes");
});
