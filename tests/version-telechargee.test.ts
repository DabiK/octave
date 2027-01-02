import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { bundleOf, INCOMPLETE, ownNode } from "../bin/bundle.ts";
import { checkDestination, checkLauncher, defaultSkip, installRelease, launcherText, replaceApp } from "../bin/install-release.ts";
import { defaultPrepareSteps, sandboxNote } from "../bin/prepare.ts";
import { archiveName, releaseBase } from "../bin/release-download.ts";
import { checkDesktopUpdate, installationVersion, lockUpdate, recordInstallation, UpdateIncomplete, UpdateRefusal, updateOctave } from "../bin/update.ts";
import { agentPath, agentPlist, moveAgentNode } from "../bin/login-agent.ts";
import { followNode } from "../bin/service.ts";
import { downloadFirst } from "../gui/server/restart.ts";
import { unitPath, unitText } from "../gui/server/boot-unit.ts";
import { bundledEnvironment, bundledNode } from "../desktop/rules.mjs";
import { packagedApp } from "../desktop/state.mjs";
import { googleApp, hasGoogleApp } from "../src/plugins/google-app.ts";

const repository = join(import.meta.dirname, ".."), posix = { skip: process.platform === "win32", timeout: 60_000 };
const commit = (letter: string) => letter.repeat(40), tools = (version: number) => `node-24.0.${version}-uv-0.10.2-${process.platform}-${process.arch}`;

function temporary(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "octave-telecharge-")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
function write(home: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(home, name)), { recursive: true }); writeFileSync(join(home, name), text); }
}
/** Une copie téléchargée déjà en place, réduite à son identité. */
function bundle(app: string, letter: string, files: Record<string, string>, runtime = tools(1)) {
  write(app, { ...files, "package.json": JSON.stringify({ version: `1.0.${letter}`, type: "module" }), "octave-runtime": `${runtime}\n` });
  write(app, { "octave-release.json": JSON.stringify({ version: `1.0.${letter}`, commit: commit(letter), entries: [...readdirSync(app).filter(name => !name.startsWith(".")), "octave-release.json"] }) });
}

/** Publie une version comme la CI : les vrais programmes d'installation, une préparation qui note seulement ses options. */
function publish(folder: string, letter: string, { files = {}, runtime = tools(1), code = 0 }: { files?: Record<string, string>; runtime?: string; code?: number } = {}) {
  const work = mkdtempSync(join(folder, "travail-")), app = join(work, "octave/app"), bin = join(work, "octave/runtime/bin"), out = join(folder, "publication");
  for (const name of ["bin/bundle.ts", "bin/install-release.ts", "bin/release-download.ts", "bin/update.ts", "bin/desktop-update.ts", "desktop/rules.mjs", "src/infra/platform.ts"]) cpSync(join(repository, name), join(app, name));
  bundle(app, letter, {
    "bin/octave.ts": `console.log(${JSON.stringify(`version ${letter}`)}, process.argv.slice(2).join(" "), process.env.OCTAVE_HOME);`,
    "bin/prepare.ts": `import { appendFileSync } from "node:fs"; appendFileSync(".harness-state/preparation", process.argv.slice(2).join(" ") + "\\n"); process.exitCode = ${code};`, ...files }, runtime);
  mkdirSync(bin, { recursive: true }); symlinkSync(process.execPath, join(bin, "node")); writeFileSync(join(bin, "outil"), "");
  mkdirSync(out, { recursive: true });
  const archive = join(out, archiveName());
  assert.equal(spawnSync("tar", ["-czf", archive, "-C", work, "octave"]).status, 0);
  writeFileSync(join(out, "SHA256SUMS"), `${createHash("sha256").update(readFileSync(archive)).digest("hex")}  ${archiveName()}\n`);
  writeFileSync(join(out, "latest.json"), JSON.stringify({ version: `1.0.${letter}`, commit: commit(letter) }));
  return pathToFileURL(out).href;
}
function machine(folder: string, url: string) {
  const root = join(folder, "Octave de l'essai"), home = join(folder, "maison");
  // Une langue en UTF-8 : le bash 3.2 de macOS y prend les lettres accentuées pour la suite d'un nom de variable.
  const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "en_US.UTF-8", HOME: home, OCTAVE_RELEASE_URL: url, OCTAVE_INSTALL_DIR: root };
  return { root, app: join(root, "app"), launcher: join(home, ".local/bin/octave"), env,
    install: (...args: string[]) => spawnSync("sh", [join(repository, "scripts/get.sh"), ...args], { encoding: "utf8", env }) };
}

test("la commande d'installation pose la version publiée et une commande octave, sans rien laisser derrière elle", posix, t => {
  const folder = temporary(t), { root, app, launcher, env, install } = machine(folder, publish(folder, "a"));
  const result = install("--skip-chromium");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Octave 1\.0\.a is in /);
  assert.match(result.stdout, /export PATH=/, "son dossier n'est pas dans le PATH : dire quoi ajouter");
  const other = join(folder, "gnu"); write(other, { octave: "" }); chmodSync(join(other, "octave"), 0o755);
  assert.match(spawnSync("sh", [join(repository, "scripts/get.sh")], { encoding: "utf8", env: { ...env, PATH: `${other}:${env.PATH}` } }).stdout, /Another octave command comes first on PATH: .*gnu\/octave/);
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
  const said: string[] = [], options = { home: app, say: (line: string) => { said.push(line); }, environment: env };
  assert.deepEqual(checkDesktopUpdate(options), { before: commit("a"), target: commit("a") });
  updateOctave(options);
  assert.match(said.join("\n"), /Already up to date \(aaaaaaa\)/);

  publish(folder, "b", { runtime: tools(2), files: { "src/neuf.ts": "" } });
  const plan = checkDesktopUpdate(options);
  assert.deepEqual(plan, { before: commit("a"), target: commit("b") });
  assert.throws(() => updateOctave({ ...options, plan: { ...plan, before: commit("c") } }), UpdateRefusal);
  assert.throws(() => updateOctave({ ...options, plan: { ...plan, target: commit("c") } }), /newer version was published/);
  assert.equal(bundleOf(app)?.commit, commit("a"));
  updateOctave(options);
  assert.match(said.at(-1)!, /aaaaaaa → bbbbbbb/);
  assert.deepEqual([existsSync(join(app, "src/neuf.ts")), existsSync(join(app, "src/retire.ts")), existsSync(join(app, "ancien"))], [true, false, false]);
  assert.equal(readFileSync(join(app, ".env.local"), "utf8"), "CLE=1");
  assert.deepEqual(readdirSync(join(root, "runtime")), [tools(2)], "l'ancien Node ne sert plus");
  assert.equal(ownNode(app), join(root, "runtime", tools(2), "bin/node"));
  assert.match(spawnSync(launcher, [], { encoding: "utf8" }).stdout, /^version b/, "la commande déjà posée suit la nouvelle version");
  assert.deepEqual(readdirSync(root).sort(), ["app", "runtime"]);
  assert.equal(existsSync(join(app, ".harness-state/octave-update.lock")), false);

  // Un élément manquant se dit, la nouvelle version restant en place.
  publish(folder, "d", { runtime: tools(2), code: 1 });
  assert.throws(() => updateOctave(options), UpdateIncomplete);
  assert.equal(bundleOf(app)?.commit, commit("d"));
  // Par le bouton, ce manque a son propre code : la nouvelle version est là, l'app rouvre.
  publish(folder, "f", { runtime: tools(2), code: 1 });
  assert.equal(spawnSync(process.execPath, [join(app, "bin/desktop-update.ts"), "apply", commit("d"), commit("f")], { env }).status, INCOMPLETE);
  assert.equal(bundleOf(app)?.commit, commit("f"));
  publish(folder, "d", { runtime: tools(2) }); updateOctave(options);
  // Une version qui ne sait pas s'installer n'est jamais annoncée comme en place.
  publish(folder, "e", { runtime: tools(2), files: { "bin/install-release.ts": "process.exit(1);" } });
  assert.throws(() => updateOctave(options), error => !(error instanceof UpdateIncomplete) && /could not be installed.*run the Octave installer again/.test((error as Error).message));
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
  write(folder, { "octave-runtime": tools(1) }); identity(["bin"]);
  assert.equal(bundleOf(folder)?.commit, commit("a"));
  for (const entries of [[], [".env.local"], [".venv"], [".."], ["../autre"], ["a/b"]]) { identity(entries); assert.equal(bundleOf(folder), undefined, entries.join()); }
  identity(["bin"]);
  for (const name of ["../ailleurs", "node-1", "donnees"]) { write(folder, { "octave-runtime": name }); assert.equal(bundleOf(folder), undefined, name); }
  write(folder, { "octave-runtime": tools(1), ".git/HEAD": "" });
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
  const code = { "main.mjs": "1", "rules.mjs": "2", "preload.cjs": "3", "icon/octave.png": "4" };
  write(desktop, { ...code, "package.json": JSON.stringify({ devDependencies: { electron: "45.0.0" } }) });
  write(join(out, "resources/app"), code); write(out, { Octave: "", version: "45.0.0\n" });
  assert.equal(packagedApp(desktop, "linux", "x64").state, "unsupported", "un dépôt garde l'Electron de développement, même après npm run package");
  write(dirname(desktop), { "octave-release.json": "{}" });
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

test("l'installation n'efface que ses propres outils d'un dossier runtime déjà là", posix, t => {
  const folder = temporary(t), { root, install } = machine(folder, publish(folder, "a", { runtime: tools(2) }));
  write(root, { "runtime/ma-base/donnees.db": "à moi", "runtime/node-22/garde": "à moi", [`runtime/${tools(1)}/vieux`]: "" });
  assert.equal(install().status, 0);
  assert.deepEqual(readdirSync(join(root, "runtime")).sort(), ["ma-base", "node-22", tools(2)].sort());
  assert.equal(readFileSync(join(root, "runtime/ma-base/donnees.db"), "utf8"), "à moi");
});

test("une mise à jour coupée se reprend : verrou d'un processus disparu, dossier à moitié remplacé", posix, t => {
  const folder = temporary(t), { app, install } = machine(folder, publish(folder, "a")), lock = join(app, ".harness-state/octave-update.lock");
  const dead = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout;
  write(app, { ".harness-state/octave-update.lock": dead });
  lockUpdate(app)();
  assert.equal(existsSync(lock), false);
  // Vivant, ou illisible : on n'y touche pas.
  for (const owner of [`${process.pid}\n`, "", "abc", "-1"]) { writeFileSync(lock, owner); assert.throws(() => lockUpdate(app), /already in progress/, owner); assert.equal(readFileSync(lock, "utf8"), owner); }
  writeFileSync(lock, dead);
  write(app, { "src/reste.ts": "", ".harness-state/previous/1/src/a.ts": "", ".env.local": "CLE=1" });
  assert.throws(() => updateOctave({ home: app, say: () => {}, environment: {} }), /is incomplete.*run the Octave installer again/);
  writeFileSync(lock, dead);
  assert.equal(install().status, 0);
  assert.equal(bundleOf(app)?.commit, commit("a"));
  assert.equal(readFileSync(join(app, ".env.local"), "utf8"), "CLE=1");
});

test("un bilan incomplet garde Octave en place et le dit par son propre code", t => {
  const folder = temporary(t), root = join(folder, "o"), stage = join(folder, "stage"), node = process.platform === "win32" ? "node.exe" : "bin/node";
  bundle(join(stage, "app"), "a", { "bin/octave.ts": "" }); write(join(stage, "runtime"), { [node]: "" });
  const said: string[] = [], run = (code: number) => installRelease({ root, stage, say: line => { said.push(line); }, environment: { HOME: folder, PATH: "" }, prepare: () => code });
  assert.equal(run(1), 4);
  assert.equal(bundleOf(join(root, "app"))?.commit, commit("a"));
  assert.ok(existsSync(join(root, "runtime", tools(1), node)));
});

test("sous Linux, le bilan dit comment ouvrir la fenêtre là où le système l'empêche, et seulement là", t => {
  const folder = temporary(t), app = join(folder, "app"), rule = join(folder, "regle");
  write(app, { [`desktop/out/Octave-linux-${process.arch}/chrome-sandbox`]: "" });
  assert.equal(sandboxNote(app, rule), undefined, "système sans cette règle");
  writeFileSync(rule, "0\n"); assert.equal(sandboxNote(app, rule), undefined);
  writeFileSync(rule, "1\n"); assert.match(sandboxNote(app, rule)!, /sudo chown root .*chrome-sandbox && sudo chmod 4755 /);
  // Le programme d'isolation de Chromium coupe son chemin aux espaces : l'autoriser ne suffirait pas.
  const spaced = join(folder, "mon octave/app");
  write(spaced, { [`desktop/out/Octave-linux-${process.arch}/chrome-sandbox`]: "" });
  assert.match(sandboxNote(spaced, rule)!, /cannot open the app window from a folder with a space.*OCTAVE_INSTALL_DIR/); assert.doesNotMatch(sandboxNote(spaced, rule)!, /sudo/);
  assert.equal(sandboxNote(folder, rule), undefined, "installé sans la fenêtre");
});

test("le démarrage à l'ouverture de session suit le nouveau Node d'une version téléchargée, sans lancer le service ni toucher à celui d'une autre copie", async t => {
  const folder = temporary(t), calls: string[][] = [], agents = { directory: join(folder, "agents"), uid: 501, launchctl: (args: string[]) => { calls.push(args); return { status: 0, stderr: "" }; } };
  const command = (node: string, home = "/o/l'app & moi") => ({ program: [node, `${home}/bin/octave.ts`, "service", "start"], environment: { HARNESS_AUTH_DIR: "/reglages" }, log: "/log" });
  moveAgentNode(agents, command("/neuf/node"));
  assert.equal(existsSync(agents.directory), false, "rien n'était posé");
  mkdirSync(agents.directory); writeFileSync(agentPath(agents), agentPlist(command("/vieux/node")));
  moveAgentNode(agents, command("/autre/node", "/autre"));
  assert.equal(readFileSync(agentPath(agents), "utf8"), agentPlist(command("/vieux/node")));
  moveAgentNode(agents, { ...command("/neuf/node"), environment: {} });
  assert.equal(readFileSync(agentPath(agents), "utf8"), agentPlist(command("/neuf/node")), "les réglages choisis restent");
  assert.deepEqual(calls, []);

  let value: string | undefined = String.raw`"C:\O\runtime\vieux\node.exe" "C:\O\app\bin\service.ts" --windows-login "C:\reglages"`;
  const written: (string | undefined)[] = [], login = { read: () => value, write: (next: string | undefined) => { value = next; written.push(next); } };
  const windows = { home: String.raw`C:\O\app`, node: String.raw`C:\O\runtime\neuf\node.exe`, environment: {}, directory: folder, say: () => {}, login };
  await followNode(windows); await followNode(windows);
  assert.deepEqual(written, [String.raw`"C:\O\runtime\neuf\node.exe" "C:\O\app\bin\service.ts" --windows-login "C:\reglages"`]);
  for (value of [undefined, String.raw`"C:\x\node.exe" "C:\autre\bin\service.ts" --windows-login`]) await followNode(windows);
  assert.equal(written.length, 1);

  // Linux : l'unité de cette copie seulement, avec ses réglages, puis systemd la relit sans rien relancer.
  const ran: string[][] = [], units = { directory: join(folder, "unites"), user: "u", lingering: () => true, run: async (tool: string, args: string[]) => { ran.push([tool, ...args]); return { status: 0, stdout: "", stderr: "" }; } };
  const home = "/o/l'app 100% à $moi", unit = (node: string, of = home) => unitText({ program: [node, join(of, "bin/service.ts"), "--foreground"], environment: { HARNESS_AUTH_DIR: "/reglages" }, log: "/log" });
  const linux = { home, node: "/neuf $1/node", environment: {}, directory: folder, say: () => {}, units };
  await followNode(linux);
  assert.equal(existsSync(units.directory), false, "rien n'était posé");
  mkdirSync(units.directory);
  for (const foreign of [unit("/vieux/node", "/autre"), unit("/vieux/node").replace(/^#.*\n/, "")]) { writeFileSync(unitPath(units), foreign); await followNode(linux); assert.equal(readFileSync(unitPath(units), "utf8"), foreign); }
  assert.deepEqual(ran, []);
  writeFileSync(unitPath(units), unit("/vieux/node"));
  await followNode(linux); await followNode(linux);
  assert.equal(readFileSync(unitPath(units), "utf8"), unit("/neuf $1/node"));
  assert.deepEqual(ran, [["systemctl", "--user", "daemon-reload"]]);
});

test("le navigateur de l'agent se lance avec le Node livré, sans Node sur la machine", posix, t => {
  const folder = temporary(t), app = join(folder, "app");
  bundle(app, "a", { "scripts/bin/playwright.mjs": "console.log('lancé', process.argv.slice(2).join());" });
  cpSync(join(repository, "scripts/bin/playwright-cli"), join(app, "scripts/bin/playwright-cli"));
  const bin = join(folder, "runtime", tools(1), "bin"); mkdirSync(bin, { recursive: true }); symlinkSync(process.execPath, join(bin, "node"));
  const result = spawnSync(join(app, "scripts/bin/playwright-cli"), ["open", "x"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  assert.equal(result.stdout.trim(), "lancé open,x", result.stderr);
});

test("le bouton de l'app télécharge avant de fermer la fenêtre : un échec ne change rien, une réussite n'a plus besoin du réseau", posix, async t => {
  const folder = temporary(t), { root, app, env, install } = machine(folder, publish(folder, "a")), options = { home: app, say: () => {}, environment: env };
  assert.equal(install().status, 0);
  publish(folder, "b", { runtime: tools(2) });
  const plan = checkDesktopUpdate(options), stages = () => readdirSync(root).filter(name => name.startsWith(".stage-")), never = new AbortController().signal;
  const archive = join(folder, "publication", readdirSync(join(folder, "publication")).find(name => name.endsWith(".tar.gz"))!);
  renameSync(archive, `${archive}.absent`);
  await assert.rejects(downloadFirst(app, plan, env, never), error => error instanceof UpdateRefusal && /Could not reach the Octave releases/.test(error.message));
  await assert.rejects(downloadFirst(app, { ...plan, target: commit("c") }, env, never), /newer version was published/);
  renameSync(`${archive}.absent`, archive);
  await assert.rejects(downloadFirst(app, plan, env, AbortSignal.abort()), { name: "AbortError" });
  assert.deepEqual([stages(), bundleOf(app)?.commit], [[], commit("a")]);

  const ready = await downloadFirst(app, plan, env, never);
  assert.equal(stages().length, 1);
  rmSync(join(folder, "publication"), { recursive: true });
  // Le dossier préparé ne sert qu'à la version confirmée.
  assert.throws(() => updateOctave({ ...options, plan: { ...ready.plan, target: commit("c") } }), /incomplete/);
  updateOctave({ ...options, plan: ready.plan });
  ready.discard();
  assert.deepEqual([bundleOf(app)?.commit, readdirSync(root).sort()], [commit("b"), ["app", "runtime"]]);
  // Un clone télécharge par Git, après la fermeture, comme avant.
  mkdirSync(join(folder, "clone/.git"), { recursive: true });
  const clone = await downloadFirst(join(folder, "clone"), plan, env, never);
  assert.equal(clone.plan, plan);
  clone.discard();
});

test("l'installation relancée fait suivre le démarrage automatique, répare ses outils et une identité perdue, et garde un dossier au nom voisin", posix, t => {
  const service = { "bin/service.ts": "import { appendFileSync } from 'node:fs'; appendFileSync(process.env.HOME + '/appels', process.argv[2] + ' ' + process.argv0 + '\\n');" };
  const folder = temporary(t), url = publish(folder, "a", { files: service }), { root, app, env, install } = machine(folder, url);
  assert.equal(install().status, 0);
  publish(folder, "b", { runtime: tools(2), files: service });
  write(root, { ".stage-decor/garde": "à moi", ".stage-Ab12Cd/reste": "" });
  const old = new Date(Date.now() - 48 * 3600_000);
  for (const name of [".stage-decor", ".stage-Ab12Cd"]) utimesSync(join(root, name), old, old);
  assert.equal(install().status, 0);
  assert.match(readFileSync(join(env.HOME!, "appels"), "utf8").trim().split("\n").at(-1)!, new RegExp(`^--after-update .*${tools(2)}/bin/node$`));
  assert.deepEqual(readdirSync(root).sort(), [".stage-decor", "app", "runtime"]);

  rmSync(join(app, "octave-release.json"));
  assert.throws(() => updateOctave({ home: app, say: () => {}, environment: env }), error => (error as Error).message.includes(`OCTAVE_INSTALL_DIR set to ${root}`));
  write(root, { [`runtime/${tools(2)}/bin/garde`]: "" }); rmSync(join(root, "runtime", tools(2), "bin/outil"));
  assert.equal(install().status, 0);
  assert.equal(bundleOf(app)?.commit, commit("b"));
  // Coupure de courant : fichiers présents mais vides.
  writeFileSync(join(app, "octave-runtime"), "");
  const node = join(root, "runtime", tools(2), "bin/node"); rmSync(node); writeFileSync(node, "", { mode: 0o755 });
  assert.equal(install().status, 0);
  assert.equal(bundleOf(app)?.commit, commit("b"));
  assert.equal(spawnSync(node, ["-p", "1"], { encoding: "utf8" }).stdout.trim(), "1");
  assert.deepEqual(readdirSync(join(root, "runtime", tools(2), "bin")).sort(), ["garde", "node", "outil"]);
});
