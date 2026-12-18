import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { launchFor, parseOctaveArgs, runOctave, usage, UsageError } from "../bin/octave.ts";
import type { Launch, OctaveRuntime } from "../bin/octave.ts";
import { PAGE_STAMP, buildPage, ensurePage, pageFingerprint, pageState } from "../bin/page.ts";
import { PYTHON_STAMP, UpdateRefusal, defaultSteps, pythonRecipe, shellQuote, updateOctave, withNodeFallback } from "../bin/update.ts";
import type { UpdateOptions } from "../bin/update.ts";
import { Engines } from "../gui/server/launch.ts";
import { DEFAULT_MODEL } from "../src/models.ts";

const repo = realpathSync(join(import.meta.dirname, ".."));
const installer = join(repo, "scripts/install.sh");

function temporary(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-commande-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("octave lit ses arguments : chat par défaut, --gui n'importe où, update seul, le reste au moteur", () => {
  assert.deepEqual(parseOctaveArgs([]), { kind: "cli", args: ["--chat"] });
  assert.deepEqual(parseOctaveArgs(["--help"]), { kind: "help" });
  assert.deepEqual(parseOctaveArgs(["-h"]), { kind: "help" });
  assert.deepEqual(parseOctaveArgs(["update"]), { kind: "update" });
  assert.throws(() => parseOctaveArgs(["update", "--force"]), UsageError);
  assert.deepEqual(parseOctaveArgs(["--gui"]), { kind: "gui", args: [] });
  assert.deepEqual(parseOctaveArgs(["--gui", "--no-open", "--port", "4100"]), { kind: "gui", args: ["--no-open", "--port", "4100"] });
  assert.deepEqual(parseOctaveArgs(["--resume", "--gui"]), { kind: "gui", args: ["--resume"] });
  assert.throws(() => parseOctaveArgs(["--gui", "--gui"]), UsageError);
  assert.deepEqual(parseOctaveArgs(["--chat", "--chatgpt"]), { kind: "cli", args: ["--chat", "--chatgpt"] });
  assert.deepEqual(parseOctaveArgs(["--chat", "--resume"]), { kind: "cli", args: ["--chat", "--resume"] });
  assert.deepEqual(parseOctaveArgs(["--sessions"]), { kind: "cli", args: ["--sessions"] });
  assert.deepEqual(parseOctaveArgs(["Présente ce dépôt."]), { kind: "cli", args: ["Présente ce dépôt."] });
  assert.deepEqual(parseOctaveArgs(["--help", "--chat"]), { kind: "cli", args: ["--help", "--chat"] }, "une aide combinée reste au moteur");
});

test("octave passe toujours le .env.local d'Octave et ajoute le Node figé en fin de PATH des commandes lancées", () => {
  const home = "/opt/octave", node = "/opt/node/bin/node", environment = { PATH: "/usr/bin", OCTAVE_ENV_FILE: "/projet/.env.local" };
  assert.deepEqual(launchFor({ kind: "cli", args: ["--chat"] }, home, node, environment), {
    file: node, args: ["--env-file-if-exists=/opt/octave/.env.local", "/opt/octave/src/cli.ts", "--chat"],
    env: { PATH: "/usr/bin:/opt/node/bin", OCTAVE_ENV_FILE: "/projet/.env.local", OCTAVE_HOME: home, OCTAVE_NODE: node } });
  assert.deepEqual(launchFor({ kind: "cli", args: ["--chat", "--chatgpt"] }, home, node, environment).args, ["/opt/octave/src/cli.ts", "--chat", "--chatgpt"],
    "comme npm run chatgpt, aucune clé");
  const gui = launchFor({ kind: "gui", args: ["--no-open"] }, home, node, environment);
  assert.deepEqual([gui.file, gui.args], [node, ["/opt/octave/gui/server/launch.ts", "--no-open"]]);
  assert.equal(gui.env.OCTAVE_ENV_FILE, "/opt/octave/.env.local", "jamais celui du dossier ouvert");
  assert.deepEqual([gui.env.OCTAVE_HOME, gui.env.OCTAVE_NODE, gui.env.PATH], [home, node, "/usr/bin:/opt/node/bin"],
    "les outils #!/usr/bin/env node de l'agent (playwright-cli) trouvent ce Node");
  assert.equal(withNodeFallback(node, { PATH: "/projet/node20/bin:/usr/bin" }).PATH, "/projet/node20/bin:/usr/bin:/opt/node/bin", "le Node du projet passe avant");
  assert.equal(withNodeFallback(node, { PATH: "/opt/node/bin:/usr/bin" }).PATH, "/opt/node/bin:/usr/bin", "déjà présent : inchangé");
  assert.equal(withNodeFallback(node, {}).PATH, "/usr/local/bin:/usr/bin:/bin:/opt/node/bin", "sans PATH, le repli système reste");
  assert.equal(shellQuote("/opt/octave"), "/opt/octave");
  assert.equal(shellQuote("/Users/a b/l'octave"), "'/Users/a b/l'\\''octave'");
});

test("octave vérifie la page avant de céder la place au lanceur, et seulement pour --gui", () => {
  const calls: string[] = [], launches: Launch[] = [], said: string[] = [], updates: UpdateOptions[] = [];
  const runtime: OctaveRuntime = { home: "/opt/octave", node: "/opt/node/bin/node", environment: { PATH: "/usr/bin" }, say: line => said.push(line),
    ensurePage: () => { calls.push("page"); }, update: options => { calls.push("update"); updates.push(options); },
    handOver: launch => { calls.push("lancement"); launches.push(launch); } };
  assert.equal(runOctave(["--gui", "--no-open"], runtime), 0);
  assert.deepEqual(calls, ["page", "lancement"]);
  assert.deepEqual(launches[0]!.args, ["/opt/octave/gui/server/launch.ts", "--no-open"]);
  calls.length = 0;
  runOctave([], runtime);
  assert.deepEqual(calls, ["lancement"], "le chat ne construit rien");
  assert.deepEqual(launches[1]!.args.slice(1), ["/opt/octave/src/cli.ts", "--chat"]);
  calls.length = 0;
  runOctave(["update"], runtime);
  assert.deepEqual([calls, updates[0]!.home, updates[0]!.node], [["update"], "/opt/octave", "/opt/node/bin/node"]);
  calls.length = 0;
  runOctave(["--help"], runtime);
  assert.deepEqual([calls, said], [[], [usage]]);
});

test("le lanceur donne à ses moteurs le fichier nommé par OCTAVE_ENV_FILE ; une option explicite passe avant", { timeout: 30_000 }, async t => {
  const root = temporary(t), auth = join(root, "auth"), file = join(root, "octave.env");
  writeFileSync(file, "PI_MODEL=openai/gpt-4o\n");
  const defaults = async (options: { environment: NodeJS.ProcessEnv; envFile?: string }) => {
    const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: auth, ...options });
    t.after(() => engines.stop());
    return ((await engines.home("principal")) as { defaults: { model: string } }).defaults.model;
  };
  assert.equal(await defaults({ environment: { OCTAVE_ENV_FILE: file } }), "openai/gpt-4o");
  assert.equal(await defaults({ environment: { OCTAVE_ENV_FILE: file }, envFile: join(root, "absent.env") }), DEFAULT_MODEL);
});

function pageSources(home: string): void {
  mkdirSync(join(home, "gui/src/app"), { recursive: true });
  mkdirSync(join(home, "gui/server"));
  mkdirSync(join(home, "node_modules"));
  writeFileSync(join(home, "gui/index.html"), "<!doctype html>");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export {};\n");
  writeFileSync(join(home, "package.json"), "{}\n");
  writeFileSync(join(home, "package-lock.json"), "{}\n");
  writeFileSync(join(home, "node_modules/.package-lock.json"), "{}\n");
}

test("la page est périmée quand ses sources ou les dépendances installées changent, pas pour le serveur local ni une date", t => {
  const home = temporary(t);
  pageSources(home);
  assert.equal(pageState(home), "missing");
  mkdirSync(join(home, "gui/dist"));
  writeFileSync(join(home, "gui/dist/index.html"), "<!doctype html>");
  assert.equal(pageState(home), "stale", "construite à la main, sans tampon");
  writeFileSync(join(home, PAGE_STAMP), JSON.stringify({ fingerprint: pageFingerprint(home) }));
  assert.equal(pageState(home), "current");
  writeFileSync(join(home, "gui/server/launch.ts"), "// serveur\n");
  writeFileSync(join(home, "gui/src/.DS_Store"), "Finder");
  mkdirSync(join(home, "gui/.harness-state/sessions"), { recursive: true });
  writeFileSync(join(home, "gui/.harness-state/sessions/a.jsonl"), "{}\n");
  writeFileSync(join(home, "gui/dist/autre.js"), "construit");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export {};\n");
  assert.equal(pageState(home), "current", "même contenu, autre date ; serveur local, page construite et dossiers cachés hors des sources");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export const branche = 2;\n");
  assert.equal(pageState(home), "stale", "autre branche");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export {};\n");
  assert.equal(pageState(home), "current", "retour à la branche du build");
  writeFileSync(join(home, "gui/tsconfig.json"), "{}\n");
  assert.equal(pageState(home), "stale", "tout fichier de gui/ hors serveur compte");
  writeFileSync(join(home, PAGE_STAMP), JSON.stringify({ fingerprint: pageFingerprint(home) }));
  writeFileSync(join(home, "node_modules/.package-lock.json"), "{\"packages\":{\"node_modules/preact\":{}}}\n");
  assert.equal(pageState(home), "stale", "npm ci a changé l'arbre installé, verrou identique");
  writeFileSync(join(home, PAGE_STAMP), "pas du JSON");
  assert.equal(pageState(home), "stale");
  rmSync(join(home, "node_modules"), { recursive: true });
  assert.throws(() => buildPage(home), /npm ci/, "sans dépendances, rien n'est lancé");
});

test("la page se construit si besoin ou sur demande, et le tampon n'est écrit qu'après un build réussi", t => {
  const home = temporary(t), said: string[] = [];
  pageSources(home);
  // Faux Vite : écrit la page, ou échoue si le dépôt le lui demande ; il note chaque appel.
  mkdirSync(join(home, "node_modules/vite/bin"), { recursive: true });
  writeFileSync(join(home, "node_modules/vite/bin/vite.js"), `const fs = require("node:fs");
fs.appendFileSync("appels-vite", process.argv.slice(2).join(" ") + "\\n");
if (fs.existsSync("echec")) process.exit(1);
fs.rmSync("gui/dist", { recursive: true, force: true });
fs.mkdirSync("gui/dist", { recursive: true });
fs.writeFileSync("gui/dist/index.html", "<!doctype html>");
`);
  writeFileSync(join(home, "node_modules/vite/package.json"), "{\"type\":\"commonjs\"}\n");
  const builds = () => existsSync(join(home, "appels-vite")) ? readFileSync(join(home, "appels-vite"), "utf8").trim().split("\n").length : 0;
  assert.equal(ensurePage(home, line => said.push(line)), "missing");
  assert.deepEqual([builds(), pageState(home), said], [1, "current", ["Page absente ou périmée : construction…"]]);
  assert.match(readFileSync(join(home, "appels-vite"), "utf8"), new RegExp(`^build --config ${join(home, "gui/vite.config.ts")} --logLevel warn`));
  assert.equal(ensurePage(home, line => said.push(line)), "current");
  assert.equal(builds(), 1, "à jour : rien n'est reconstruit");
  ensurePage(home, line => said.push(line), process.execPath, true);
  assert.equal(builds(), 2, "installation et mise à jour reconstruisent toujours");

  writeFileSync(join(home, "gui/src/app/main.tsx"), "export const autre = 1;\n");
  writeFileSync(join(home, "echec"), "");
  assert.throws(() => ensurePage(home, () => {}), /a échoué/);
  assert.equal(pageState(home), "stale", "build raté : l'ancien tampon ne couvre pas les nouvelles sources");
  rmSync(join(home, PAGE_STAMP));
  assert.throws(() => buildPage(home), /a échoué/);
  assert.ok(!existsSync(join(home, PAGE_STAMP)), "aucun tampon après un échec");
});

// install.sh, en sautant le réseau : rien n'est écrit dans le dépôt, seulement la commande.
function install(cwd: string, options: { args?: string[]; env?: NodeJS.ProcessEnv } = {}): SpawnSyncReturns<string> {
  return spawnSync("/bin/bash", [installer, ...(options.args ?? ["--offline"])], { encoding: "utf8", cwd, timeout: 30_000,
    env: { PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: cwd, ...options.env } });
}

test("install.sh écrit une commande octave qui fige Node et le dépôt, utilisable hors du PATH et depuis un autre dossier", { timeout: 60_000 }, t => {
  const home = temporary(t), project = join(home, "projet");
  mkdirSync(project);
  // Un Node dont le chemin a une espace et une apostrophe : le script installé doit le citer correctement.
  const nodeDir = join(home, "Node d'essai");
  mkdirSync(nodeDir);
  symlinkSync(process.execPath, join(nodeDir, "node"));
  const result = install(home, { env: { OCTAVE_NODE: join(nodeDir, "node") } });
  assert.equal(result.status, 0, result.stderr);
  const command = join(home, ".local/bin/octave");
  assert.equal(lstatSync(command).mode & 0o777, 0o755);
  const script = readFileSync(command, "utf8");
  assert.match(script, /octave-harness-command/);
  assert.ok(script.includes(`OCTAVE_HOME='${repo}'`), script);
  assert.ok(script.includes(`OCTAVE_NODE='${nodeDir.replace("'", "'\\''")}/node'`), script);
  assert.match(result.stdout, /Sans réseau/);
  assert.match(result.stderr, /n'est pas dans le PATH/, "~/.local/bin absent du PATH : la ligne à ajouter est donnée");
  assert.ok(result.stderr.includes(`export PATH='${join(home, ".local/bin")}':"$PATH"`), result.stderr);
  assert.ok(!existsSync(join(repo, ".local")), "rien dans le dépôt");
  // Lancé par un chemin relatif depuis le dépôt, avec un CDPATH exporté : cd ne doit pas imprimer de dossier dans les chemins calculés.
  const relative = spawnSync("/bin/bash", ["scripts/install.sh", "--offline"], { cwd: repo, encoding: "utf8", timeout: 30_000,
    env: { PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: home, OCTAVE_BIN_DIR: join(home, "relatif"), CDPATH: `.${delimiter}${home}` } });
  assert.equal(relative.status, 0, relative.stderr);
  assert.ok(readFileSync(join(home, "relatif/octave"), "utf8").includes(`OCTAVE_HOME='${repo}'\n`));

  // Sans Node dans le PATH, depuis le projet : l'aide, puis un argument passé tel quel au moteur, dans ce dossier.
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(command, args, { cwd: project, encoding: "utf8", timeout: 30_000,
    env: { PATH: "/usr/bin:/bin", HOME: home, ...env } });
  const help = run(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /octave --gui \[options\]/);
  assert.match(help.stdout, /octave update/);
  const sessions = run(["--sessions"], { HARNESS_SESSION_LOG_DIR: "journaux" });
  assert.equal(sessions.status, 0, sessions.stderr);
  assert.equal(sessions.stdout.trim(), `Aucune session dans ${join(project, "journaux")}`);
  const wrong = run(["update", "maintenant"]);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /octave update ne prend pas d’argument/);
});

test("install.sh se relance sans dommage et ne remplace jamais un octave qui n'est pas le sien", { timeout: 60_000 }, t => {
  const home = temporary(t), bin = join(home, "bin");
  const env = { OCTAVE_BIN_DIR: `${bin}/`, PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter) };
  const first = install(home, { env });
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stderr, /PATH/, "dossier déjà dans le PATH (malgré le / final), aucune autre commande avant");
  const written = readFileSync(join(bin, "octave"), "utf8");
  const again = install(home, { args: [], env: { ...env, OCTAVE_INSTALL_OFFLINE: "1" } });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(join(bin, "octave"), "utf8"), written);
  assert.deepEqual(readdirSync(bin), ["octave"], "aucun fichier temporaire laissé");

  // Une autre commande octave passe avant dans le PATH : l'installation le signale.
  const before = join(home, "avant");
  mkdirSync(before);
  writeFileSync(join(before, "octave"), "#!/bin/sh\necho 'GNU Octave'\n", { mode: 0o755 });
  const shadowed = install(home, { env: { ...env, PATH: [before, env.PATH].join(delimiter) } });
  assert.equal(shadowed.status, 0, shadowed.stderr);
  assert.match(shadowed.stderr, new RegExp(`une autre commande octave passe avant dans le PATH : ${join(before, "octave")}`));

  const foreign = join(home, "gnu");
  mkdirSync(foreign);
  const gnu = "#!/bin/sh\nexec /usr/local/bin/octave-cli \"$@\"\n";
  writeFileSync(join(foreign, "octave"), gnu, { mode: 0o755 });
  const refused = install(home, { env: { OCTAVE_BIN_DIR: foreign } });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /n'a pas été écrit par ce script \(GNU Octave porte aussi ce nom\)/);
  assert.match(refused.stderr, /OCTAVE_BIN_DIR/);
  assert.equal(readFileSync(join(foreign, "octave"), "utf8"), gnu);
  assert.deepEqual(readdirSync(foreign), ["octave"]);
  // Un dossier relatif désigne le même fichier pour le refus et pour l'écriture : celui du dossier courant.
  assert.equal(install(home, { env: { OCTAVE_BIN_DIR: "gnu" } }).status, 1);
  assert.equal(readFileSync(join(foreign, "octave"), "utf8"), gnu);
  assert.equal(install(home, { env: { OCTAVE_BIN_DIR: "relatif" } }).status, 0);
  assert.ok(existsSync(join(home, "relatif/octave")) && !existsSync(join(repo, "relatif")), "écrit dans le dossier courant, pas dans le dépôt");

  // Même un lien vers une commande d'Octave n'est pas remplacé : seul un fichier écrit par le script l'est.
  const linked = join(home, "lien");
  mkdirSync(linked);
  symlinkSync(join(bin, "octave"), join(linked, "octave"));
  assert.equal(install(home, { env: { OCTAVE_BIN_DIR: linked } }).status, 1);
  assert.ok(lstatSync(join(linked, "octave")).isSymbolicLink());
  const folder = join(home, "dossier");
  mkdirSync(join(folder, "octave"), { recursive: true });
  assert.equal(install(home, { env: { OCTAVE_BIN_DIR: folder } }).status, 1);
});

test("install.sh ne détourne pas la commande d'une autre copie encore présente, sauf avec --force", { timeout: 60_000 }, t => {
  const home = temporary(t), bin = join(home, "bin"), other = join(home, "autre copie d'Octave");
  mkdirSync(join(other, "bin"), { recursive: true });
  writeFileSync(join(other, "bin/octave.ts"), "");
  mkdirSync(bin);
  const otherCommand = `#!/bin/sh\n# octave-harness-command : écrit par scripts/install.sh d'Octave.\nOCTAVE_HOME='${other.replace("'", "'\\''")}'\n`;
  writeFileSync(join(bin, "octave"), otherCommand, { mode: 0o755 });
  const refused = install(home, { env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.includes(`lance une autre copie d'Octave (${other})`), refused.stderr);
  assert.match(refused.stderr, /--force/);
  assert.equal(readFileSync(join(bin, "octave"), "utf8"), otherCommand);
  const forced = install(home, { args: ["--offline", "--force"], env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(forced.status, 0, forced.stderr);
  assert.ok(forced.stdout.includes(`La commande lançait ${other} ; elle lancera ${repo}.`), forced.stdout);
  assert.ok(readFileSync(join(bin, "octave"), "utf8").includes(`OCTAVE_HOME='${repo}'`));
  // La même copie atteinte par un lien (laissé après un déplacement) n'est pas une autre copie.
  symlinkSync(repo, join(home, "lien vers octave"));
  writeFileSync(join(bin, "octave"), otherCommand.replace(`'${other.replace("'", "'\\''")}'`, `'${join(home, "lien vers octave")}'`), { mode: 0o755 });
  const linked = install(home, { env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(linked.status, 0, linked.stderr);
  assert.doesNotMatch(linked.stdout, /La commande lançait/);
  // Copie déplacée ou supprimée : la commande suit la copie qui l'installe, sans --force.
  rmSync(other, { recursive: true });
  writeFileSync(join(bin, "octave"), otherCommand, { mode: 0o755 });
  const moved = install(home, { env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(moved.status, 0, moved.stderr);
  assert.ok(readFileSync(join(bin, "octave"), "utf8").includes(`OCTAVE_HOME='${repo}'`));
});

test("install.sh refuse un Node trop ancien ou un outil absent, avant d'écrire quoi que ce soit", { timeout: 30_000 }, t => {
  const home = temporary(t), bin = join(home, "bin"), fake = join(home, "ancien");
  mkdirSync(fake);
  writeFileSync(join(fake, "node"), "#!/bin/sh\nif [ \"$1\" = --version ]; then echo v22.1.0; else echo 22; fi\n", { mode: 0o755 });
  const old = install(home, { env: { OCTAVE_BIN_DIR: bin, OCTAVE_NODE: join(fake, "node") } });
  assert.equal(old.status, 1);
  assert.match(old.stderr, /Node\.js v22\.1\.0 est trop ancien : Octave demande la version 24/);
  // Un PATH qui n'a que les outils du script, sans uv : quelle que soit la machine, uv manque.
  const tools = join(home, "outils");
  mkdirSync(tools);
  for (const name of ["node", "npm"]) symlinkSync(join(dirname(process.execPath), name), join(tools, name));
  for (const name of ["git", "dirname", "basename", "grep", "sed", "mktemp", "chmod", "mv", "cat", "mkdir", "rm"]) {
    const found = ["/usr/bin", "/bin"].map(folder => join(folder, name)).find(path => existsSync(path));
    assert.ok(found, name);
    symlinkSync(found, join(tools, name));
  }
  const noUv = install(home, { env: { OCTAVE_BIN_DIR: bin, PATH: tools } });
  assert.equal(noUv.status, 1, noUv.stderr);
  assert.match(noUv.stderr, /uv introuvable/);
  assert.ok(!existsSync(bin), "rien d'écrit");
  const unknown = install(home, { args: ["--vite"], env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /option inconnue « --vite »/);
});

// Dépôts git temporaires, sans la configuration de la machine : origine nue, poste qui publie, copie d'Octave à mettre à jour.
const gitEnvironment: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Essai", GIT_AUTHOR_EMAIL: "essai@example.invalid", GIT_COMMITTER_NAME: "Essai", GIT_COMMITTER_EMAIL: "essai@example.invalid",
  GIT_TERMINAL_PROMPT: "0" };
function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnvironment });
  assert.equal(result.status, 0, `git ${args.join(" ")} : ${result.stderr}`);
  return result.stdout.trim();
}
function commit(cwd: string, file: string, content: string, message: string, force = false): void {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), content);
  git(cwd, "add", ...(force ? ["-f"] : []), file);
  git(cwd, "commit", "--quiet", "-m", message);
}
function copies(t: TestContext) {
  const root = temporary(t), origin = join(root, "origine.git"), publisher = join(root, "poste"), home = join(root, "octave");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "init", "--quiet", "-b", "main", publisher);
  commit(publisher, ".gitignore", ".env.local\n.venv/\n", "ignorés");
  commit(publisher, "README.md", "un\n", "premier");
  commit(publisher, "scripts/setup-python.ts", "// 3.14.2\n", "python");
  git(publisher, "remote", "add", "origin", origin);
  git(publisher, "push", "--quiet", "-u", "origin", "main");
  git(root, "clone", "--quiet", origin, home);
  // Le .venv de l'installation, tamponné par la recette qui l'a fait, comme scripts/setup-python.ts le fait.
  const stampPython = () => { mkdirSync(join(home, ".venv"), { recursive: true }); writeFileSync(join(home, PYTHON_STAMP), `${pythonRecipe(home)}\n`); };
  stampPython();
  const calls: string[] = [], lines: string[] = [];
  let pythonReady = true, dependencies = () => {};
  const update = () => updateOctave({ home, environment: gitEnvironment, say: line => lines.push(line), steps: {
    dependencies: () => { calls.push("npm ci"); dependencies(); }, pythonReady: () => pythonReady,
    python: () => { calls.push("python"); stampPython(); }, page: () => calls.push("page") } });
  const publish = (file: string, content: string, message: string, force = false) => { commit(publisher, file, content, message, force); git(publisher, "push", "--quiet"); };
  return { home, calls, lines, update, publish, head: () => git(home, "rev-parse", "HEAD"),
    setPythonReady: (value: boolean) => { pythonReady = value; }, setDependencies: (step: () => void) => { dependencies = step; } };
}

test("octave update refuse hors de main, avec un fichier suivi modifié ou une divergence, sans rien toucher", { timeout: 60_000 }, t => {
  const copy = copies(t), start = copy.head();
  copy.publish("README.md", "deux\n", "distant");

  git(copy.home, "switch", "--quiet", "-c", "essai");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /est sur « essai »/.test(error.message)
    && error.message.includes(`git -C ${copy.home} switch main`));
  git(copy.home, "switch", "--quiet", "main");
  git(copy.home, "checkout", "--quiet", "--detach");
  assert.throws(copy.update, /HEAD détachée/);
  git(copy.home, "switch", "--quiet", "main");

  writeFileSync(join(copy.home, "README.md"), "modifié\n");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /Fichiers suivis modifiés/.test(error.message) && /README\.md/.test(error.message)
    && /git stash/.test(error.message));
  assert.equal(readFileSync(join(copy.home, "README.md"), "utf8"), "modifié\n");
  git(copy.home, "checkout", "--quiet", "--", "README.md");

  commit(copy.home, "local.txt", "local\n", "local");
  const local = copy.head();
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /a divergé de origin\/main \(1 commit\(s\) local\(aux\), 1 distant\(s\)\)/.test(error.message)
    && /pull --rebase/.test(error.message));
  assert.equal(copy.head(), local);
  git(copy.home, "reset", "--quiet", "--hard", start);

  // Un fichier non suivi que l'avance rapide écraserait : git refuse, le fichier reste tel quel.
  copy.publish("notes.txt", "suivi\n", "notes");
  writeFileSync(join(copy.home, "notes.txt"), "à moi\n");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /avance rapide/.test(error.message) && /notes\.txt/.test(error.message));
  assert.equal(readFileSync(join(copy.home, "notes.txt"), "utf8"), "à moi\n");
  rmSync(join(copy.home, "notes.txt"));
  // Même un fichier ignoré, comme le .env.local et ses clés, que l'amont se mettrait à suivre.
  copy.publish(".env.local", "CLE=publique\n", "clés suivies par erreur", true);
  writeFileSync(join(copy.home, ".env.local"), "CLE=privée\n");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /\.env\.local/.test(error.message));
  assert.equal(readFileSync(join(copy.home, ".env.local"), "utf8"), "CLE=privée\n");
  assert.equal(copy.head(), start);
  assert.deepEqual(copy.calls, [], "aucune étape lancée après un refus");

  const lost = copies(t);
  git(lost.home, "branch", "--quiet", "--unset-upstream");
  assert.throws(lost.update, /ne suit aucune branche distante/);
});

test("octave update avance main, garde les fichiers non suivis, puis dépendances, Python si sa recette change, et page", { timeout: 60_000 }, t => {
  const copy = copies(t);
  writeFileSync(join(copy.home, "brouillon.txt"), "non suivi\n");
  writeFileSync(join(copy.home, ".env.local"), "CLE=privée\n");
  copy.publish("README.md", "deux\n", "distant");
  copy.update();
  assert.equal(copy.head(), git(copy.home, "rev-parse", "origin/main"));
  assert.equal(readFileSync(join(copy.home, "README.md"), "utf8"), "deux\n");
  assert.equal(readFileSync(join(copy.home, "brouillon.txt"), "utf8"), "non suivi\n");
  assert.equal(readFileSync(join(copy.home, ".env.local"), "utf8"), "CLE=privée\n");
  assert.deepEqual(copy.calls, ["npm ci", "page"], "Python prêt et recette inchangée");
  assert.match(copy.lines.at(-1)!, /^Octave est à jour : [0-9a-f]{7} → [0-9a-f]{7}\.$/);

  // Une mise à jour interrompue après l'avance rapide : la relance applique quand même la nouvelle recette de Python.
  copy.calls.length = 0;
  copy.publish("scripts/setup-python.ts", "// 3.14.3\n", "python");
  copy.setDependencies(() => { throw new Error("npm ci a échoué (code 1)."); });
  assert.throws(copy.update, /npm ci a échoué/);
  copy.setDependencies(() => {});
  copy.update();
  assert.deepEqual(copy.calls, ["npm ci", "npm ci", "python", "page"], "recette de Python changée");
  assert.ok(copy.lines.includes(`Déjà à jour (${copy.head().slice(0, 7)}).`));
  copy.calls.length = 0;
  copy.update();
  assert.deepEqual(copy.calls, ["npm ci", "page"], "tampon à jour : Python n'est pas refait");

  copy.calls.length = 0;
  copy.setPythonReady(false);
  copy.update();
  assert.deepEqual(copy.calls, ["npm ci", "python", "page"], ".venv qui ne répond plus");

  // Des commits locaux en avance, rien de nouveau en amont : rien à récupérer, les étapes passent.
  copy.calls.length = 0;
  copy.setPythonReady(true);
  commit(copy.home, "local.txt", "local\n", "local");
  const local = copy.head();
  copy.update();
  assert.equal(copy.head(), local);
  assert.ok(copy.lines.includes("main a des commits locaux absents de origin/main : rien à récupérer."));
  assert.deepEqual(copy.calls, ["npm ci", "page"]);
});

test("octave update interroge le Python d’Octave isolé, depuis le dépôt, quel que soit le dossier courant", t => {
  const home = temporary(t), elsewhere = temporary(t);
  mkdirSync(join(home, ".venv/bin"), { recursive: true });
  // Faux Python : note son dossier et ses arguments. Sans -I et hors du dépôt, un dill.py du dossier courant serait importé.
  writeFileSync(join(home, ".venv/bin/python"), "#!/bin/sh\nprintf '%s\\n' \"$PWD\" \"$@\" > \"$(dirname \"$0\")/appel\"\n", { mode: 0o755 });
  writeFileSync(join(elsewhere, "dill.py"), "raise SystemExit(3)\n");
  const node = "/opt/node/bin/node";
  const steps = defaultSteps(home, node, { PATH: "/usr/bin:/bin" });
  const cwd = process.cwd();
  process.chdir(elsewhere);
  try { assert.equal(steps.pythonReady(), true); } finally { process.chdir(cwd); }
  assert.deepEqual(readFileSync(join(home, ".venv/bin/appel"), "utf8").trim().split("\n"), [home, "-I", "-c", "import dill"]);
  // Sans uv dans le PATH, la préparation de Python dit quoi faire au lieu de laisser setup:python échouer sur ENOENT.
  assert.throws(() => defaultSteps(home, node, { PATH: elsewhere }).python(), /uv introuvable dans le PATH : installez-le/);
});

test("setup:python garde le Python invité de Gondolin, même interrompu, et tamponne le .venv", { timeout: 30_000 }, t => {
  // Copie de la recette et de ce qu'elle importe, lancée avec un faux uv : le vrai .venv du dépôt n'est pas touché.
  const root = temporary(t), tools = join(root, "outils");
  for (const file of ["scripts/setup-python.ts", "bin/update.ts"]) { mkdirSync(dirname(join(root, file)), { recursive: true }); copyFileSync(join(repo, file), join(root, file)); }
  mkdirSync(tools);
  // Faux uv : note ses arguments ; « echec » le fait échouer, « tuer » tue setup-python pendant qu'il tourne, comme un Ctrl+C.
  writeFileSync(join(tools, "uv"), `#!/bin/sh
echo "$*" >> "$(dirname "$0")/appels"
[ -f "$(dirname "$0")/tuer" ] && { kill -TERM $PPID; sleep 1; }
[ -f "$(dirname "$0")/echec" ] && exit 2
if [ "$1" = venv ]; then mkdir -p .venv/bin; fi
exit 0
`, { mode: 0o755 });
  mkdirSync(join(root, ".venv/guest/bin"), { recursive: true });
  writeFileSync(join(root, ".venv/guest/bin/python3"), "invité");
  writeFileSync(join(root, ".venv/ancien"), "");
  const setup = () => spawnSync(process.execPath, [join(root, "scripts/setup-python.ts")], { cwd: root, encoding: "utf8", env: { PATH: [tools, "/usr/bin", "/bin"].join(delimiter) } });
  const guest = () => readFileSync(join(root, ".venv/guest/bin/python3"), "utf8");
  const ok = setup();
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(!existsSync(join(root, ".venv/ancien")), "le .venv est vidé avant d'être recréé");
  assert.equal(guest(), "invité");
  assert.equal(readFileSync(join(root, PYTHON_STAMP), "utf8").trim(), pythonRecipe(root));
  assert.match(readFileSync(join(tools, "appels"), "utf8"), /^venv .*--allow-existing/m);
  assert.doesNotMatch(readFileSync(join(tools, "appels"), "utf8"), /--clear/, "--clear effacerait l'invité");
  writeFileSync(join(tools, "echec"), "");
  assert.notEqual(setup().status, 0);
  assert.equal(guest(), "invité", "gardé après un échec d'uv");
  assert.ok(!existsSync(join(root, PYTHON_STAMP)), "pas de tampon pour un .venv raté");
  rmSync(join(tools, "echec"));
  writeFileSync(join(tools, "tuer"), "");
  const killed = setup();
  assert.equal(killed.signal, "SIGTERM");
  assert.equal(guest(), "invité", "gardé en place quand setup:python est tué pendant uv");
});
