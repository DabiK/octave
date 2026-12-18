import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { launchFor, parseOctaveArgs, UsageError } from "../bin/octave.ts";
import { PAGE_STAMP, buildPage, pageFingerprint, pageState } from "../bin/page.ts";
import { UpdateRefusal, updateOctave } from "../bin/update.ts";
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
  assert.deepEqual(parseOctaveArgs(["--sessions"]), { kind: "cli", args: ["--sessions"] });
  assert.deepEqual(parseOctaveArgs(["Présente ce dépôt."]), { kind: "cli", args: ["Présente ce dépôt."] });
  assert.deepEqual(parseOctaveArgs(["--help", "--chat"]), { kind: "cli", args: ["--help", "--chat"] }, "une aide combinée reste au moteur");
});

test("octave passe toujours le .env.local d'Octave : au chat par --env-file-if-exists, au lanceur par OCTAVE_ENV_FILE", () => {
  const home = "/opt/octave", node = "/opt/node/bin/node", environment = { PATH: "/usr/bin", OCTAVE_ENV_FILE: "/projet/.env.local" };
  assert.deepEqual(launchFor({ kind: "cli", args: ["--chat"] }, home, node, environment), {
    file: node, args: ["--env-file-if-exists=/opt/octave/.env.local", "/opt/octave/src/cli.ts", "--chat"],
    env: { PATH: "/usr/bin", OCTAVE_ENV_FILE: "/projet/.env.local", OCTAVE_HOME: home, OCTAVE_NODE: node } });
  assert.deepEqual(launchFor({ kind: "cli", args: ["--chat", "--chatgpt"] }, home, node, environment).args, ["/opt/octave/src/cli.ts", "--chat", "--chatgpt"],
    "comme npm run chatgpt, aucune clé");
  const gui = launchFor({ kind: "gui", args: ["--no-open"] }, home, node, environment);
  assert.deepEqual([gui.file, gui.args], [node, ["/opt/octave/gui/server/launch.ts", "--no-open"]]);
  assert.equal(gui.env.OCTAVE_ENV_FILE, "/opt/octave/.env.local", "jamais celui du dossier ouvert");
  assert.deepEqual([gui.env.OCTAVE_HOME, gui.env.OCTAVE_NODE, gui.env.PATH], [home, node, "/usr/bin"]);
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

test("la page se reconstruit quand ses sources changent, pas pour le serveur local ni une date", t => {
  const home = temporary(t);
  mkdirSync(join(home, "gui/src/app"), { recursive: true });
  mkdirSync(join(home, "gui/server"));
  writeFileSync(join(home, "gui/index.html"), "<!doctype html>");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export {};\n");
  writeFileSync(join(home, "package-lock.json"), "{}\n");
  assert.equal(pageState(home), "missing");
  mkdirSync(join(home, "gui/dist"));
  writeFileSync(join(home, "gui/dist/index.html"), "<!doctype html>");
  assert.equal(pageState(home), "stale", "construite à la main, sans tampon");
  writeFileSync(join(home, PAGE_STAMP), JSON.stringify({ fingerprint: pageFingerprint(home) }));
  assert.equal(pageState(home), "current");
  writeFileSync(join(home, "gui/server/launch.ts"), "// serveur\n");
  writeFileSync(join(home, "gui/src/.DS_Store"), "Finder");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export {};\n");
  assert.equal(pageState(home), "current", "même contenu, autre date ; serveur local hors de la page");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export const branche = 2;\n");
  assert.equal(pageState(home), "stale", "autre branche");
  writeFileSync(join(home, "gui/src/app/main.tsx"), "export {};\n");
  assert.equal(pageState(home), "current", "retour à la branche du build");
  writeFileSync(join(home, "package-lock.json"), "{\"lockfileVersion\":3}\n");
  assert.equal(pageState(home), "stale", "dépendances changées");
  writeFileSync(join(home, PAGE_STAMP), "pas du JSON");
  assert.equal(pageState(home), "stale");
  assert.throws(() => buildPage(home), /npm ci/, "sans dépendances, rien n'est lancé");
});

// install.sh, en sautant le réseau : rien n'est écrit dans le dépôt, seulement la commande.
function install(home: string, options: { args?: string[]; env?: NodeJS.ProcessEnv } = {}): SpawnSyncReturns<string> {
  return spawnSync("bash", [installer, ...(options.args ?? ["--offline"])], { encoding: "utf8", cwd: home, timeout: 30_000,
    env: { PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: home, ...options.env } });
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
  assert.ok(!existsSync(join(repo, ".local")), "rien dans le dépôt");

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
  const env = { OCTAVE_BIN_DIR: bin, PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter) };
  const first = install(home, { env });
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stderr, /PATH/, "dossier déjà dans le PATH, aucune autre commande avant");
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

test("install.sh refuse un Node trop ancien ou un outil absent, avant d'écrire quoi que ce soit", { timeout: 30_000 }, t => {
  const home = temporary(t), bin = join(home, "bin"), fake = join(home, "ancien");
  mkdirSync(fake);
  writeFileSync(join(fake, "node"), "#!/bin/sh\nif [ \"$1\" = --version ]; then echo v22.1.0; else echo 22; fi\n", { mode: 0o755 });
  const old = install(home, { env: { OCTAVE_BIN_DIR: bin, OCTAVE_NODE: join(fake, "node") } });
  assert.equal(old.status, 1);
  assert.match(old.stderr, /Node\.js v22\.1\.0 est trop ancien : Octave demande la version 24/);
  // Un PATH où manque uv : Node et npm à côté, le système pour le reste.
  const tools = join(home, "outils");
  mkdirSync(tools);
  for (const name of ["node", "npm"]) symlinkSync(join(dirname(process.execPath), name), join(tools, name));
  const noUv = install(home, { env: { OCTAVE_BIN_DIR: bin, PATH: [tools, "/usr/bin", "/bin"].join(delimiter) } });
  if (!existsSync("/usr/bin/uv") && !existsSync("/bin/uv")) {
    assert.equal(noUv.status, 1);
    assert.match(noUv.stderr, /uv introuvable/);
  }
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
function commit(cwd: string, file: string, content: string, message: string): void {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "--quiet", "-m", message);
}
function copies(t: TestContext) {
  const root = temporary(t), origin = join(root, "origine.git"), publisher = join(root, "poste"), home = join(root, "octave");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "init", "--quiet", "-b", "main", publisher);
  commit(publisher, "README.md", "un\n", "premier");
  commit(publisher, "scripts/setup-python.ts", "// 3.14.2\n", "python");
  git(publisher, "remote", "add", "origin", origin);
  git(publisher, "push", "--quiet", "-u", "origin", "main");
  git(root, "clone", "--quiet", origin, home);
  const calls: string[] = [], lines: string[] = [];
  let pythonReady = true;
  const update = () => updateOctave({ home, environment: gitEnvironment, say: line => lines.push(line), steps: {
    dependencies: () => calls.push("npm ci"), pythonReady: () => pythonReady, python: () => calls.push("python"), page: () => calls.push("page") } });
  const publish = (file: string, content: string, message: string) => { commit(publisher, file, content, message); git(publisher, "push", "--quiet"); };
  return { home, calls, lines, update, publish, head: () => git(home, "rev-parse", "HEAD"), setPythonReady: (value: boolean) => { pythonReady = value; } };
}

test("octave update refuse hors de main, avec un fichier suivi modifié ou une divergence, sans rien toucher", { timeout: 60_000 }, t => {
  const copy = copies(t), start = copy.head();
  copy.publish("README.md", "deux\n", "distant");

  git(copy.home, "switch", "--quiet", "-c", "essai");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /est sur « essai »/.test(error.message) && /switch main/.test(error.message));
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
  assert.equal(copy.head(), start);
  assert.deepEqual(copy.calls, [], "aucune étape lancée après un refus");

  const lost = copies(t);
  git(lost.home, "branch", "--quiet", "--unset-upstream");
  assert.throws(lost.update, /ne suit aucune branche distante/);
});

test("octave update avance main, garde les fichiers non suivis, puis dépendances, Python si sa recette change, et page", { timeout: 60_000 }, t => {
  const copy = copies(t);
  writeFileSync(join(copy.home, "brouillon.txt"), "non suivi\n");
  copy.publish("README.md", "deux\n", "distant");
  copy.update();
  assert.equal(copy.head(), git(copy.home, "rev-parse", "origin/main"));
  assert.equal(readFileSync(join(copy.home, "README.md"), "utf8"), "deux\n");
  assert.equal(readFileSync(join(copy.home, "brouillon.txt"), "utf8"), "non suivi\n");
  assert.deepEqual(copy.calls, ["npm ci", "page"], "Python prêt et recette inchangée");
  assert.match(copy.lines.at(-1)!, /^Octave est à jour : [0-9a-f]{7} → [0-9a-f]{7}\.$/);

  copy.calls.length = 0;
  copy.publish("scripts/setup-python.ts", "// 3.14.3\n", "python");
  copy.update();
  assert.deepEqual(copy.calls, ["npm ci", "python", "page"], "recette de Python changée");

  copy.calls.length = 0;
  copy.setPythonReady(false);
  copy.update();
  assert.deepEqual(copy.calls, ["npm ci", "python", "page"], "déjà à jour, mais .venv absent");
  assert.ok(copy.lines.includes(`Déjà à jour (${copy.head().slice(0, 7)}).`));
});
