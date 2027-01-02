import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { launchFor, parseOctaveArgs, runOctave, usage, UsageError, windowState } from "../bin/octave.ts";
import type { Launch, OctaveRuntime } from "../bin/octave.ts";
import { PAGE_STAMP, buildPage, ensurePage, pageFingerprint, pageState } from "../bin/page.ts";
import { CHOICES, RUNNER, chromiumReady, defaultPrepareSteps, formatReadiness, prepareOctave, readiness, readinessFailed, runPrepare, runnerVersion, wantedFrom } from "../bin/prepare.ts";
import type { PrepareSteps, Probe } from "../bin/prepare.ts";
import { checkDesktopUpdate, installationVersion, lockUpdate, recordInstallation, PYTHON_STAMP, UpdateIncomplete, UpdateRefusal, defaultSteps, pythonRecipe, shellQuote, updateOctave, withNodeFallback } from "../bin/update.ts";
import type { UpdateOptions } from "../bin/update.ts";
import { Engines } from "../gui/server/launch.ts";
import { createGondolinSetup } from "../src/infra/gondolin-setup.ts";
import { DEFAULT_MODEL } from "../src/models.ts";

const repo = realpathSync(join(import.meta.dirname, ".."));
const installer = join(repo, "scripts/install.sh");

function temporary(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-commande-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("octave lit ses arguments : sessions partagées par défaut, --gui n'importe où, update et doctor avec leurs seules options, le reste au moteur", () => {
  assert.deepEqual(parseOctaveArgs([]), { kind: "chat", args: [] });
  for (const args of [["--resume"], ["--resume", "2ec4d88b", "--compaction", "off"], ["--model", "openai/gpt-6.3-astra", "--effort", "low"], ["--subagents", "off", "--resume"], ["--resume", "2ec4d88b", "--here", "--effort", "low"]])
    assert.deepEqual(parseOctaveArgs(args), { kind: "chat", args }, args.join(" "));
  // Une demande, une option inconnue ou une valeur oubliée restent au moteur, qui sait les refuser.
  for (const args of [["--model", "openai/gpt-6.3-astra", "Présente ce dépôt."], ["--resume", "2ec4d88b", "suite"], ["--effort"], ["--here"], ["--serve"], ["--attach"], ["--debug"]])
    assert.deepEqual(parseOctaveArgs(args), { kind: "cli", args }, args.join(" "));
  assert.deepEqual(parseOctaveArgs(["--help"]), { kind: "help" });
  assert.deepEqual(parseOctaveArgs(["-h"]), { kind: "help" });
  assert.deepEqual(parseOctaveArgs(["update"]), { kind: "update", skip: [] });
  assert.deepEqual(parseOctaveArgs(["update", "--sans-gondolin"]), { kind: "update", skip: ["--sans-gondolin"] });
  assert.throws(() => parseOctaveArgs(["update", "--force"]), (error: Error) => error instanceof UsageError
    && error.message === "Unknown option \"--force\". octave update only accepts --skip-gondolin, --skip-chromium and --skip-desktop.");
  assert.deepEqual(parseOctaveArgs(["doctor"]), { kind: "doctor", skip: [] });
  assert.deepEqual(parseOctaveArgs(["doctor", "--sans-chromium", "--sans-gondolin"]), { kind: "doctor", skip: ["--sans-chromium", "--sans-gondolin"] });
  assert.throws(() => parseOctaveArgs(["doctor", "maintenant"]), UsageError);
  assert.deepEqual(parseOctaveArgs(["update", "--skip-desktop", "--skip-gondolin", "--skip-chromium"]),
    { kind: "update", skip: ["--sans-bureau", "--sans-gondolin", "--sans-chromium"] });
  assert.deepEqual(parseOctaveArgs(["doctor", "--sans-bureau"]), { kind: "doctor", skip: ["--sans-bureau"] });
  assert.deepEqual(parseOctaveArgs(["--gui"]), { kind: "gui", args: [] });
  assert.deepEqual(parseOctaveArgs(["--gui", "--port", "4100"]), { kind: "gui", args: ["--port", "4100"] });
  assert.deepEqual(parseOctaveArgs(["--resume", "--gui"]), { kind: "gui", args: ["--resume"] });
  for (const option of ["--navigateur", "--no-open", "--link-json"]) {
    assert.throws(() => parseOctaveArgs(["--gui", option]), UsageError);
  }
  assert.throws(() => parseOctaveArgs(["--gui", "--gui"]), UsageError);
  assert.throws(() => parseOctaveArgs(["--navigateur"]), UsageError);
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
  const gui = launchFor({ kind: "gui", args: ["--resume"] }, home, node, environment);
  assert.deepEqual([gui.file, gui.args], [node, ["/opt/octave/desktop/start.mjs", "--resume"]]);
  assert.equal(gui.env.OCTAVE_ENV_FILE, "/opt/octave/.env.local", "jamais celui du dossier ouvert");
  assert.deepEqual([gui.env.OCTAVE_HOME, gui.env.OCTAVE_NODE, gui.env.PATH], [home, node, "/usr/bin:/opt/node/bin"],
    "les outils #!/usr/bin/env node de l'agent (playwright-cli) trouvent ce Node");
  const chat = launchFor({ kind: "chat", args: ["--resume"] }, home, node, environment);
  assert.deepEqual([chat.args, chat.env], [["/opt/octave/bin/chat.ts", "--resume"], gui.env], "l'écran du service reçoit la même chose que l'app");
  assert.equal(withNodeFallback(node, { PATH: "/projet/node20/bin:/usr/bin" }).PATH, "/projet/node20/bin:/usr/bin:/opt/node/bin", "le Node du projet passe avant");
  assert.equal(withNodeFallback(node, { PATH: "/opt/node/bin:/usr/bin" }).PATH, "/opt/node/bin:/usr/bin", "déjà présent : inchangé");
  assert.equal(withNodeFallback(node, {}).PATH, "/usr/local/bin:/usr/bin:/bin:/opt/node/bin", "sans PATH, le repli système reste");
  assert.equal(shellQuote("/opt/octave"), "/opt/octave");
  assert.equal(shellQuote("/Users/a b/l'octave"), "'/Users/a b/l'\\''octave'");
});

test("octave vérifie la page avant de céder la place au lanceur, et seulement pour --gui ; doctor cède la place au bilan", () => {
  const calls: string[] = [], launches: Launch[] = [], said: string[] = [], updates: UpdateOptions[] = [];
  const runtime: OctaveRuntime = { home: "/opt/octave", node: "/opt/node/bin/node", environment: { PATH: "/usr/bin" }, say: line => said.push(line),
    ensurePage: () => { calls.push("page"); }, update: options => { calls.push("update"); updates.push(options); },
    window: () => { calls.push("fenêtre"); return "ready"; }, terminal: true, handOver: launch => { calls.push("lancement"); launches.push(launch); } };
  assert.equal(runOctave(["--gui", "--port", "4100"], runtime), 0);
  assert.deepEqual(calls, ["fenêtre", "page", "lancement"]);
  assert.deepEqual(launches[0]!.args, ["/opt/octave/desktop/start.mjs", "--port", "4100"]);
  calls.length = 0;
  runOctave([], runtime);
  assert.deepEqual(calls, ["lancement"], "le chat ne construit rien");
  assert.deepEqual(launches[1]!.args, ["/opt/octave/bin/chat.ts"]);
  runOctave(["--effort", "low"], { ...runtime, terminal: false });
  assert.deepEqual(launches.pop()!.args.slice(1), ["/opt/octave/src/cli.ts", "--chat", "--effort", "low"], "sans terminal, chaque ligne reçue reste un message du chat local");
  calls.length = 0;
  runOctave(["update", "--sans-chromium"], runtime);
  assert.deepEqual([calls, updates[0]!.home, updates[0]!.node, updates[0]!.skip], [["update"], "/opt/octave", "/opt/node/bin/node", ["--sans-chromium"]]);
  calls.length = 0;
  runOctave(["doctor", "--sans-gondolin"], runtime);
  assert.deepEqual(calls, ["lancement"], "le bilan seul : ni page ni mise à jour");
  assert.deepEqual([launches[2]!.file, launches[2]!.args], ["/opt/node/bin/node", ["/opt/octave/bin/prepare.ts", "--bilan", "--sans-gondolin"]]);
  assert.deepEqual([launches[2]!.env.OCTAVE_HOME, launches[2]!.env.PATH], ["/opt/octave", "/usr/bin:/opt/node/bin"]);
  calls.length = 0;
  runOctave(["--help"], runtime);
  assert.deepEqual([calls, said], [[], [usage]]);
});

test("octave --gui s’arrête sans lancer de serveur si la fenêtre Electron est indisponible", () => {
  for (const state of ["missing", "skipped", "headless"] as const) {
    const said: string[] = [];
    const runtime: OctaveRuntime = { home: "/Users/a b/octave", node: "/opt/node/bin/node", environment: {}, say: line => said.push(line),
      window: () => state, terminal: true, ensurePage: () => assert.fail("Construction inutile"), update: () => assert.fail(),
      handOver: () => assert.fail("Aucun lancement sans Electron") };
    assert.equal(runOctave(["--gui", "--resume"], runtime), 1);
    assert.match(said.join(" "), state === "headless" ? /graphical display/ : /'\/Users\/a b\/octave'\/scripts\/install.sh/);
    assert.doesNotMatch(said.join(" "), /browser|http:/);
  }
});

test("la fenêtre d'octave --gui : écartée par --sans-bureau retenu, impossible sans affichage sous Linux, prête dès que son binaire est là", t => {
  const home = temporary(t);
  assert.equal(windowState(home, "darwin", {}), "missing", "rien d'installé");
  // Le binaire d'Electron déjà téléchargé : la fenêtre s'ouvre sans réseau.
  mkdirSync(join(home, "desktop/node_modules/electron/dist"), { recursive: true });
  writeFileSync(join(home, "desktop/node_modules/electron/path.txt"), "electron");
  writeFileSync(join(home, "desktop/node_modules/electron/dist/electron"), "");
  assert.equal(windowState(home, "darwin", {}), "ready");
  assert.equal(windowState(home, "linux", {}), "headless", "SSH ou serveur : ni DISPLAY ni WAYLAND_DISPLAY");
  assert.equal(windowState(home, "linux", { DISPLAY: ":0" }), "ready");
  assert.equal(windowState(home, "linux", { WAYLAND_DISPLAY: "wayland-0" }), "ready");
  // L'installation a retenu --sans-bureau : la commande reste en mode terminal.
  mkdirSync(join(home, dirname(CHOICES)), { recursive: true });
  writeFileSync(join(home, CHOICES), JSON.stringify({ skip: ["--sans-chromium", "--sans-bureau"] }));
  assert.equal(windowState(home, "darwin", {}), "skipped");
  writeFileSync(join(home, CHOICES), JSON.stringify({ skip: ["--sans-chromium"] }));
  assert.equal(windowState(home, "darwin", {}), "ready");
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
  assert.deepEqual([builds(), pageState(home), said], [1, "current", ["Web page missing or outdated. Building…"]]);
  assert.match(readFileSync(join(home, "appels-vite"), "utf8"), new RegExp(`^build --config ${join(home, "gui/vite.config.ts")} --logLevel warn`));
  assert.equal(ensurePage(home, line => said.push(line)), "current");
  assert.equal(builds(), 1, "à jour : rien n'est reconstruit");
  ensurePage(home, line => said.push(line), process.execPath, true);
  assert.equal(builds(), 2, "installation et mise à jour reconstruisent toujours");

  writeFileSync(join(home, "gui/src/app/main.tsx"), "export const autre = 1;\n");
  writeFileSync(join(home, "echec"), "");
  assert.throws(() => ensurePage(home, () => {}), /build failed/);
  assert.equal(pageState(home), "stale", "build raté : l'ancien tampon ne couvre pas les nouvelles sources");
  rmSync(join(home, PAGE_STAMP));
  assert.throws(() => buildPage(home), /build failed/);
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
  assert.match(result.stdout, /Offline/);
  assert.match(result.stderr, /is not on PATH/, "~/.local/bin absent du PATH : la ligne à ajouter est donnée");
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
  assert.match(help.stdout, /octave --attach \[.*\]/);
  assert.match(help.stdout, /octave --session UUID/);
  assert.match(help.stdout, /Ctrl\+D/);
  assert.equal(help.stderr, "");
  const sessions = run(["--sessions"], { HARNESS_SESSION_LOG_DIR: "journaux" });
  assert.equal(sessions.status, 0, sessions.stderr);
  assert.equal(sessions.stdout.trim(), `No sessions in ${join(project, "journaux")}`);
  const wrong = run(["update", "maintenant"]);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /octave update only accepts --skip-gondolin, --skip-chromium and --skip-desktop/);
  const doctor = run(["doctor", "--vite"]);
  assert.equal(doctor.status, 2);
  assert.match(doctor.stderr, /octave doctor only accepts/);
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
  assert.match(shadowed.stderr, new RegExp(`another octave command comes first on PATH: ${join(before, "octave")}`));

  const foreign = join(home, "gnu");
  mkdirSync(foreign);
  const gnu = "#!/bin/sh\nexec /usr/local/bin/octave-cli \"$@\"\n";
  writeFileSync(join(foreign, "octave"), gnu, { mode: 0o755 });
  const refused = install(home, { env: { OCTAVE_BIN_DIR: foreign } });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /was not written by this script \(GNU Octave also uses this name\)/);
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
  assert.ok(refused.stderr.includes(`launches another copy of Octave (${other})`), refused.stderr);
  assert.match(refused.stderr, /--force/);
  assert.equal(readFileSync(join(bin, "octave"), "utf8"), otherCommand);
  const forced = install(home, { args: ["--offline", "--force"], env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(forced.status, 0, forced.stderr);
  assert.ok(forced.stdout.includes(`The command used to launch ${other}. It will now launch ${repo}.`), forced.stdout);
  assert.ok(readFileSync(join(bin, "octave"), "utf8").includes(`OCTAVE_HOME='${repo}'`));
  // La même copie atteinte par un lien (laissé après un déplacement) n'est pas une autre copie.
  symlinkSync(repo, join(home, "lien vers octave"));
  writeFileSync(join(bin, "octave"), otherCommand.replace(`'${other.replace("'", "'\\''")}'`, `'${join(home, "lien vers octave")}'`), { mode: 0o755 });
  const linked = install(home, { env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(linked.status, 0, linked.stderr);
  assert.doesNotMatch(linked.stdout, /The command used to launch/);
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
  assert.match(old.stderr, /Node\.js v22\.1\.0 is too old\. Octave requires version 24/);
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
  assert.match(noUv.stderr, /uv not found/);
  assert.ok(!existsSync(bin), "rien d'écrit");
  const unknown = install(home, { args: ["--vite"], env: { OCTAVE_BIN_DIR: bin } });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown option "--vite"/);
});

function fakeInstallation(t: TestContext) {
  // Copie du script dans un faux dépôt : npm à côté du Node et bin/prepare.ts y sont des doublures, rien ne touche le vrai dépôt.
  const root = temporary(t), copy = join(root, "octave"), tools = join(root, "node-bin"), log = join(root, "journal");
  mkdirSync(join(copy, "scripts"), { recursive: true });
  mkdirSync(join(copy, "bin"));
  mkdirSync(join(copy, "src"));
  copyFileSync(installer, join(copy, "scripts/install.sh"));
  copyFileSync(join(repo, "src/discovery-config.ts"), join(copy, "src/discovery-config.ts"));
  writeFileSync(join(copy, "bin/prepare.ts"), `import { appendFileSync } from "node:fs";
appendFileSync(process.env.JOURNAL, "prepare " + JSON.stringify([process.cwd(), ...process.argv.slice(2)]) + "\\n");
console.log("Bilan factice");
process.exitCode = Number(process.env.BILAN ?? 0);
`);
  mkdirSync(tools);
  symlinkSync(process.execPath, join(tools, "node"));
  writeFileSync(join(tools, "npm"), `#!/bin/sh
echo "npm $*" >> "$JOURNAL"
if [ "$1" = ci ] && [ -n "$ENABLED_MEANWHILE" ]; then echo '{"version":1,"enabled":true}' > .harness-state/discovery/enabled.json; fi
if [ "$*" = "run disable:discovery" ]; then
  if [ -n "$DISCOVERY_STATUS" ]; then exit "$DISCOVERY_STATUS"; fi
  mkdir -p .harness-state/discovery && echo '{"version":1,"enabled":false}' > .harness-state/discovery/enabled.json
fi
if [ "$*" = "run setup:discovery" ]; then
  if [ -n "$DISCOVERY_STATUS" ]; then exit "$DISCOVERY_STATUS"; fi
  mkdir -p .harness-state/discovery && echo '{"version":1,"enabled":true}' > .harness-state/discovery/enabled.json
fi
`, { mode: 0o755 });
  writeFileSync(join(tools, "uv"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const options = (env: NodeJS.ProcessEnv) => ({ cwd: root, encoding: "utf8" as const, timeout: 30_000,
    env: { PATH: `${tools}${delimiter}/usr/bin${delimiter}/bin`, HOME: root, OCTAVE_BIN_DIR: join(root, "bin"), JOURNAL: log, ...env } });
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync("/bin/bash", [join(copy, "scripts/install.sh"), ...args], options(env));
  /** La même commande dans un vrai terminal : répond dès que la question s'affiche, sinon laisse faire. */
  const answer = (reply: string, env: NodeJS.ProcessEnv = {}) => spawnSync(join(repo, ".venv/bin/python"), ["-c", `import os, pty, sys
seen, sent = b"", False
def read(fd):
    global seen, sent
    data = os.read(fd, 1024)
    seen += data
    if not sent and b"[y/N]" in seen:
        sent = True
        marker = os.environ.get("ENABLED_AT_PROMPT")
        if marker:
            os.makedirs(os.path.dirname(marker), exist_ok=True)
            open(marker, "w").write('{"version":1,"enabled":true}')
        os.write(fd, sys.argv[1].encode())
    return data
sys.exit(os.waitstatus_to_exitcode(pty.spawn(["/bin/bash", sys.argv[2]], read)))`, reply, join(copy, "scripts/install.sh")], options(env));
  const journal = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];

  return { root, copy, log, run, answer, journal };
}

test("install.sh passe ses options de saut à bin/prepare.ts, en dernier, et sort avec le code de son bilan", { timeout: 30_000 }, t => {
  const { root, copy, log, run, journal } = fakeInstallation(t);
  const ok = run(["--sans-gondolin", "--sans-chromium", "--sans-bureau"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(journal(), ["npm ci --no-audit --no-fund --include=optional",
    `prepare ${JSON.stringify([copy, "--retenir", "--sans-gondolin", "--sans-chromium", "--sans-bureau"])}`],
    "les options sont retenues pour octave update et octave doctor");
  assert.equal(ok.stdout.trim().split("\n").at(-1), "Bilan factice", "le bilan clôture la sortie");

  rmSync(log);
  rmSync(join(root, "bin"), { recursive: true });
  const missing = run([], { BILAN: "1" });
  assert.equal(missing.status, 1, "un élément manque : l'installation échoue");
  assert.ok(readFileSync(join(root, "bin/octave"), "utf8").includes(`OCTAVE_HOME='${copy}'`), "la commande est quand même écrite, pour octave doctor");
  assert.deepEqual(journal().at(-1), `prepare ${JSON.stringify([copy, "--retenir"])}`, "relancée sans option, l'installation les retire");

  rmSync(log);
  const offline = run(["--offline"]);
  assert.equal(offline.status, 0, offline.stderr);
  assert.deepEqual(journal(), [], "ni npm ni préparation");
  assert.match(offline.stdout, /Offline: skipped .*Gondolin, Chromium and desktop window\. Run octave doctor to check for missing components\./);
  // Sans préparation, une option de saut ne serait pas retenue : refusée plutôt qu'ignorée, avant d'écrire quoi que ce soit.
  rmSync(join(root, "bin"), { recursive: true });
  const ignored = run(["--sans-chromium"], { OCTAVE_INSTALL_OFFLINE: "1" });
  assert.equal(ignored.status, 2);
  assert.match(ignored.stderr, /--offline \(or OCTAVE_INSTALL_OFFLINE=1\) only writes the launcher and cannot be combined with --skip-gondolin, --skip-chromium, --skip-desktop or --with-discovery/);
  assert.equal(run(["--sans-bureau"], { OCTAVE_INSTALL_OFFLINE: "1" }).status, 2);
  assert.ok(!existsSync(join(root, "bin")), "rien d'écrit");
});

test("install.sh garde le choix enregistré pour la recherche quand on le relance, activée ou non", { timeout: 30_000 }, t => {
  const { copy, run, answer, journal } = fakeInstallation(t);
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--with-discovery.*off by default/i);
  assert.match(help.stdout, /Ollama.*622 MB/);
  assert.match(help.stdout, /precomputed index/);
  assert.match(help.stdout, /queries locally.*no API key/i);
  assert.deepEqual(journal(), []);

  const directory = join(copy, ".harness-state/discovery");
  mkdirSync(directory, { recursive: true });
  const marker = join(directory, "enabled.json"), index = join(directory, "cached-index.bin");
  writeFileSync(marker, '{"version":1,"enabled":true}');
  writeFileSync(index, "cached");
  assert.equal(run(["--offline"]).status, 0);
  assert.ok(existsSync(marker));
  assert.deepEqual(journal(), []);
  for (const [enabled, message] of [[true, /Discover stays on/], [false, /Discover stays off.*--with-discovery/]] as const) {
    const saved = JSON.stringify({ version: 1, enabled });
    writeFileSync(marker, saved);
    // FORCE_COLOR colore ce que Node affiche : le choix doit rester lisible.
    for (const again of [run([]), answer("y\n"), run([], { FORCE_COLOR: "1" }), answer("\n", { FORCE_COLOR: "1" })]) {
      assert.equal(again.status, 0, again.stderr);
      assert.match(again.stdout, message);
      assert.doesNotMatch(again.stdout, /\[y\/N\]/, "un choix enregistré n'est pas redemandé");
      assert.equal(readFileSync(marker, "utf8"), saved);
    }
  }
  assert.equal(readFileSync(index, "utf8"), "cached");
  assert.ok(!journal().some(line => /discovery/.test(line)), "ni activation ni désactivation");
});

test("install.sh propose la recherche une fois dans un terminal et retient la réponse", { timeout: 60_000 }, t => {
  const { root, copy, log, answer, journal } = fakeInstallation(t);
  const marker = join(copy, ".harness-state/discovery/enabled.json"), launcher = join(root, "bin/octave");
  const accepted = answer("y\n");
  assert.equal(accepted.status, 0, accepted.stdout);
  assert.match(accepted.stdout, /Discover[\s\S]*Ollama[\s\S]*622 MB[\s\S]*\[y\/N\][\s\S]*Installing dependencies/, "la question vient avant tout téléchargement");
  assert.equal(journal().at(-1), "npm run setup:discovery");
  assert.match(answer("n\n").stdout, /Discover stays on/);

  for (const refusal of ["n\n", "\n"]) {
    rmSync(marker);
    rmSync(log);
    const refused = answer(refusal);
    assert.equal(refused.status, 0, refused.stdout);
    assert.ok(!journal().includes("npm run setup:discovery"));
    assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { version: 1, enabled: false });
    assert.match(answer("y\n").stdout, /Discover stays off/);
  }

  // Ollama arrêté : Octave reste installé, et la question reviendra puisque rien n'est enregistré.
  rmSync(marker);
  rmSync(launcher);
  const failed = answer("yes\n", { DISCOVERY_STATUS: "7" });
  assert.equal(failed.status, 0, failed.stdout);
  assert.match(failed.stdout, /Discover was not enabled \(see the error above\)\. Octave works without it\.[\s\S]*npm run setup:discovery/);
  assert.ok(existsSync(launcher) && !existsSync(marker));
  // Un composant manque au bilan : la réponse compte quand même, et l'installation garde son code d'échec.
  assert.equal(answer("n\n", { BILAN: "3" }).status, 3);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { version: 1, enabled: false });
  rmSync(marker);
  assert.equal(answer("y\n", { BILAN: "3" }).status, 3);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { version: 1, enabled: true });
  // Activée ailleurs pendant l'installation : ce choix plus récent l'emporte sur le refus.
  rmSync(marker);
  assert.equal(answer("n\n", { ENABLED_MEANWHILE: "1" }).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { version: 1, enabled: true });
  rmSync(marker);
  // Même chose pendant que la question attend sa réponse.
  assert.equal(answer("\n", { ENABLED_AT_PROMPT: marker }).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { version: 1, enabled: true });
  rmSync(marker);
  // Ctrl+D ferme la saisie sans répondre.
  const closed = answer("\x04");
  assert.equal(closed.status, 0, closed.stdout);
  assert.ok(!existsSync(marker));
});

test("install.sh sans terminal ne pose pas de question et laisse la recherche désactivée", { timeout: 30_000 }, t => {
  const { copy, run, answer, journal } = fakeInstallation(t);
  const silent = run([]);
  assert.equal(silent.status, 0, silent.stderr);
  assert.match(silent.stdout, /Discover is off.*--with-discovery/);
  assert.doesNotMatch(silent.stdout, /\[y\/N\]/);
  assert.ok(!journal().some(line => /discovery/.test(line)));
  // Un terminal simulé par la CI : personne n'est là pour répondre.
  const ci = answer("y\n", { CI: "true" });
  assert.equal(ci.status, 0, ci.stdout);
  assert.doesNotMatch(ci.stdout, /\[y\/N\]/);
  assert.ok(!existsSync(join(copy, ".harness-state/discovery")), "rien n'est retenu sans réponse");
  assert.match(answer("\n", { CI: "false" }).stdout, /\[y\/N\]/, "CI=false n'est pas une CI");
});

test("install.sh prépare la recherche locale sur demande avant de publier la commande", { timeout: 30_000 }, t => {
  const { root, copy, log, run, journal } = fakeInstallation(t);
  const launcher = join(root, "bin/octave");
  const args = ["--with-discovery", "--skip-gondolin"];
  const expected = ["npm ci --no-audit --no-fund --include=optional",
    `prepare ${JSON.stringify([copy, "--retenir", "--sans-gondolin"])}`, "npm run setup:discovery"];

  assert.equal(run(["--offline", "--with-discovery"]).status, 2);
  assert.equal(run(["--with-discovery"], { OCTAVE_INSTALL_OFFLINE: "1" }).status, 2);
  assert.deepEqual(journal(), []);
  assert.ok(!existsSync(launcher));

  const failed = run(args, { DISCOVERY_STATUS: "7" });
  assert.equal(failed.status, 7, failed.stderr);
  assert.match(failed.stdout, /Discover.*Ollama.*622 MB[\s\S]*Installing dependencies/);
  assert.match(failed.stdout, /precomputed index/);
  assert.match(failed.stdout, /queries locally.*no API key/i);
  assert.deepEqual(journal(), expected);
  assert.ok(!existsSync(launcher));

  rmSync(log);
  const installed = run(args);
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(journal(), expected);
  assert.ok(readFileSync(launcher, "utf8").includes(`OCTAVE_HOME='${copy}'`));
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
  git(publisher, "remote", "add", "origin", origin);
  git(publisher, "push", "--quiet", "-u", "origin", "main");
  git(root, "clone", "--quiet", origin, home);
  const calls: string[] = [], lines: string[] = [];
  let dependencies = () => {}, prepared = 0;
  const update = (skip: string[] = []) => updateOctave({ home, environment: gitEnvironment, say: line => lines.push(line), skip, steps: {
    dependencies: () => { calls.push("npm ci"); dependencies(); },
    prepare: options => { calls.push(["prepare", ...options].join(" ")); return prepared; }, service: () => { calls.push("service"); } } });
  const publish = (file: string, content: string, message: string, force = false) => { commit(publisher, file, content, message, force); git(publisher, "push", "--quiet"); };
  return { home, calls, lines, update, publish, head: () => git(home, "rev-parse", "HEAD"),
    setDependencies: (step: () => void) => { dependencies = step; }, setPrepared: (code: number) => { prepared = code; } };
}

test("la mise à jour du bureau vérifie main sans l'installer, puis n'applique que le commit confirmé", t => {
  const copy = copies(t), { home } = copy, before = copy.head();
  const options = { home, environment: gitEnvironment, say: () => {}, steps: {
    dependencies: () => { copy.calls.push("npm ci"); }, prepare: () => 0, service: () => {} } };
  writeFileSync(join(home, "package.json"), JSON.stringify({ version: "1.0.0" }));
  recordInstallation(home);
  assert.equal(installationVersion(home).installed, before);
  assert.throws(() => checkDesktopUpdate(options), /github.com\/DabiK\/octave/i);
  // Le transport de l'essai remplace GitHub, sans contact réseau.
  const local = git(home, "remote", "get-url", "origin");
  git(home, "remote", "set-url", "origin", "https://github.com/DabiK/octave.git");
  const tools = temporary(t);
  // Intercepter uniquement le transport, pas la résolution de l’URL ni la fusion du commit.
  writeFileSync(join(tools, "git"), `#!/bin/sh
PATH="$REAL_PATH"
if [ "$3" = fetch ]; then exec git -C "$2" fetch --quiet --no-tags "$LOCAL" refs/heads/main:refs/remotes/origin/main; fi
exec git "$@"
`, { mode: 0o755 });
  options.environment = { ...gitEnvironment, PATH: tools + delimiter + gitEnvironment.PATH, REAL_PATH: gitEnvironment.PATH, LOCAL: local, GIT_ALLOW_PROTOCOL: "file" };
  const unlock = lockUpdate(home);
  try { assert.throws(copy.update, /already in progress/); } finally { unlock(); }
  assert.deepEqual(checkDesktopUpdate(options), { before, target: before });
  copy.publish("README.md", "nouveau\n", "nouveau");
  const plan = checkDesktopUpdate(options);
  assert.notEqual(plan.target, before);
  assert.equal(copy.head(), before);
  assert.deepEqual(copy.calls, []);
  writeFileSync(join(home, "README.md"), "local");
  assert.equal(installationVersion(home).dirty, true);
  assert.throws(() => updateOctave({ ...options, plan }), /Modified tracked files/);
  git(home, "restore", "README.md");
  copy.publish("README.md", "encore\n", "encore");
  const later = checkDesktopUpdate(options);
  assert.notEqual(later.target, plan.target);
  updateOctave({ ...options, plan });
  assert.equal(copy.head(), plan.target);
  assert.deepEqual(copy.calls, ["npm ci"]);
  writeFileSync(join(home, "package.json"), JSON.stringify({ version: "2.0.0" }));
  assert.equal(installationVersion(home).version, "1.0.0");
  assert.equal(installationVersion(home).installed, before, "seul un bilan réussi pose le tampon");
  recordInstallation(home);
  assert.equal(installationVersion(home).installed, plan.target);
  assert.equal(installationVersion(home).version, "2.0.0");
  assert.throws(() => updateOctave({ ...options, plan: later }), /changed/);
});

test("octave update refuse hors de main, avec un fichier suivi modifié ou une divergence, sans rien toucher", { timeout: 60_000 }, t => {
  const copy = copies(t), start = copy.head();
  copy.publish("README.md", "deux\n", "distant");

  git(copy.home, "switch", "--quiet", "-c", "essai");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /is on branch "essai"/.test(error.message)
    && error.message.includes(`git -C ${copy.home} switch main`));
  git(copy.home, "switch", "--quiet", "main");
  git(copy.home, "checkout", "--quiet", "--detach");
  assert.throws(copy.update, /detached HEAD/);
  git(copy.home, "switch", "--quiet", "main");

  writeFileSync(join(copy.home, "README.md"), "modifié\n");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /Modified tracked files/.test(error.message) && /README\.md/.test(error.message)
    && /git stash/.test(error.message));
  assert.equal(readFileSync(join(copy.home, "README.md"), "utf8"), "modifié\n");
  git(copy.home, "checkout", "--quiet", "--", "README.md");

  commit(copy.home, "local.txt", "local\n", "local");
  const local = copy.head();
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /has diverged from origin\/main \(1 ahead, 1 behind\)/.test(error.message)
    && /pull --rebase/.test(error.message));
  assert.equal(copy.head(), local);
  git(copy.home, "reset", "--quiet", "--hard", start);

  // Un fichier non suivi que l'avance rapide écraserait : git refuse, le fichier reste tel quel.
  copy.publish("notes.txt", "suivi\n", "notes");
  writeFileSync(join(copy.home, "notes.txt"), "à moi\n");
  assert.throws(copy.update, (error: Error) => error instanceof UpdateRefusal && /refused to fast-forward/.test(error.message) && /notes\.txt/.test(error.message));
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
  assert.throws(lost.update, /has no upstream/);
});

test("octave update avance main, garde les fichiers non suivis, puis npm ci et bin/prepare.ts, même après une interruption", { timeout: 60_000 }, t => {
  const copy = copies(t);
  writeFileSync(join(copy.home, "brouillon.txt"), "non suivi\n");
  writeFileSync(join(copy.home, ".env.local"), "CLE=privée\n");
  copy.publish("README.md", "deux\n", "distant");
  copy.update(["--sans-gondolin"]);
  assert.equal(copy.head(), git(copy.home, "rev-parse", "origin/main"));
  assert.equal(readFileSync(join(copy.home, "README.md"), "utf8"), "deux\n");
  assert.equal(readFileSync(join(copy.home, "brouillon.txt"), "utf8"), "non suivi\n");
  assert.equal(readFileSync(join(copy.home, ".env.local"), "utf8"), "CLE=privée\n");
  assert.deepEqual(copy.calls, ["npm ci", "prepare --sans-gondolin", "service"], "les options de saut vont à bin/prepare.ts");
  assert.match(copy.lines.at(-1)!, /^Octave is up to date: [0-9a-f]{7} → [0-9a-f]{7}\.$/);

  // Une mise à jour interrompue après l'avance rapide : la relance refait dépendances et préparation.
  copy.calls.length = 0;
  copy.publish("README.md", "trois\n", "distant");
  copy.setDependencies(() => { throw new Error("npm ci a échoué (code 1)."); });
  assert.throws(() => copy.update(), /npm ci a échoué/);
  copy.setDependencies(() => {});
  copy.update();
  assert.deepEqual(copy.calls, ["npm ci", "npm ci", "prepare", "service"]);
  assert.ok(copy.lines.includes(`Already up to date (${copy.head().slice(0, 7)}).`));
  assert.equal(copy.lines.at(-1), "Octave is up to date.");

  // Le bilan signale un manque : la mise à jour est faite, mais la commande échoue en le disant.
  copy.calls.length = 0;
  copy.setPrepared(1);
  copy.publish("README.md", "quatre\n", "distant");
  assert.throws(() => copy.update(), (error: Error) => error instanceof UpdateIncomplete
    && /^Octave is up to date: [0-9a-f]{7} → [0-9a-f]{7}\. The report shows a missing component/.test(error.message));
  assert.equal(copy.head(), git(copy.home, "rev-parse", "origin/main"));
  copy.setPrepared(0);

  // Des commits locaux en avance, rien de nouveau en amont : rien à récupérer, les étapes passent.
  copy.calls.length = 0;
  commit(copy.home, "local.txt", "local\n", "local");
  const local = copy.head();
  copy.update();
  assert.equal(copy.head(), local);
  assert.ok(copy.lines.includes("main is ahead of origin/main. Nothing to pull."));
  assert.deepEqual(copy.calls, ["npm ci", "prepare", "service"]);
});

test("octave update lance npm ci avec les dépendances facultatives, puis le bin/prepare.ts récupéré, et rend son code", t => {
  const home = temporary(t), tools = join(home, "node-bin"), node = join(tools, "node");
  mkdirSync(tools);
  mkdirSync(join(home, "bin"));
  symlinkSync(process.execPath, node);
  writeFileSync(join(tools, "npm"), "#!/bin/sh\necho \"$*\" > \"$(dirname \"$0\")/npm-appel\"\n", { mode: 0o755 });
  writeFileSync(join(home, "bin/prepare.ts"), "import { writeFileSync } from \"node:fs\";\n"
    + "writeFileSync(\"prepare-appel\", JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 3;\n");
  const steps = defaultSteps(home, node, { PATH: "/usr/bin:/bin" });
  steps.dependencies();
  assert.equal(readFileSync(join(tools, "npm-appel"), "utf8").trim(), "ci --no-audit --no-fund --include=optional", "un omit=optional ne saute pas le moteur de VM");
  assert.equal(steps.prepare(["--sans-chromium"]), 3);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "prepare-appel"), "utf8")), ["--sans-chromium"], "lancé depuis le dépôt, avec les options");
});

// Une machine simulée pour le bilan : les vraies lignes de Réglages → Sandbox (createGondolinSetup), avec des dépendances injectées.
// `missing` liste ce qui manque : project, guest, image, vmm, uv, page, chromium, desktop (dépendances de desktop/ et
// binaire d'Electron), app (app Octave empaquetée, macOS) ou app-stale (périmée).
function machine(platform: string, arch: string, ...missing: string[]) {
  const absent = new Set(missing);
  const setup = createGondolinSetup({ platform, arch,
    exists: path => !(path.endsWith("/dill") && absent.has("project")) && !(path.endsWith("/bin/python3") && absent.has("guest")),
    executable: name => absent.has(name === "uv" ? "uv" : "vmm") ? undefined : `/outils/${name.split("/").at(-1)}`,
    image: async () => absent.has("image") ? undefined : "/images/alpine" });
  const probe: Probe = { platform, arch, sandbox: () => setup.status(), page: () => absent.has("page") ? "missing" : "current",
    chromium: () => !absent.has("chromium"),
    desktop: () => ({ dependencies: !absent.has("desktop"),
      packaged: platform !== "darwin" ? "unsupported" : absent.has("app") ? "absent" : absent.has("app-stale") ? "stale" : "current" }) };
  return { probe, absent };
}

// Étapes notées ; chacune peut réparer un élément de la machine simulée.
function noted(absent: Set<string>, fixes: Partial<Record<keyof PrepareSteps, string>> = {}, failing: (keyof PrepareSteps)[] = []) {
  const calls: string[] = [];
  const step = (name: keyof PrepareSteps) => () => {
    calls.push(name);
    if (failing.includes(name)) throw new Error(`${name} a échoué (code 1).`);
    if (fixes[name]) for (const item of fixes[name]!.split(" ")) absent.delete(item);
  };
  const steps: PrepareSteps = { reinstallRunner: step("reinstallRunner"), pythonReady: () => !absent.has("project"), python: step("python"),
    page: step("page"), gondolin: step("gondolin"), browser: step("browser"), desktop: step("desktop"), packageApp: step("packageApp") };
  return { steps, calls };
}

function pythonHome(t: TestContext): string {
  const home = temporary(t);
  mkdirSync(join(home, "scripts"));
  writeFileSync(join(home, "scripts/setup-python.ts"), "// 3.14.2\n");
  mkdirSync(join(home, ".venv"));
  writeFileSync(join(home, PYTHON_STAMP), `${pythonRecipe(home)}\n`);
  return home;
}

test("le bilan reprend les lignes de Réglages → Sandbox, ajoute la page et Chromium, et dit quoi faire pour chaque manque", async () => {
  const home = "/Users/a b/octave", everything = { gondolin: true, chromium: true, desktop: true };
  const ready = await readiness(home, everything, machine("darwin", "arm64").probe);
  assert.deepEqual(ready.map(line => [line.state, line.label]), [
    ["ready", "Supported platform"], ["ready", "Project Python (dill)"], ["ready", "Guest Linux Python"],
    ["ready", "Alpine image (alpine-base:latest)"], ["ready", "VM runtime (krun)"], ["ready", "uv for setup"],
    ["ready", "Web interface"], ["ready", "Desktop window (Electron)"], ["ready", "Octave app (name and icon in the Dock)"],
    ["ready", "Chromium (web tests and agent browser)"]]);
  assert.equal(readinessFailed(ready), false);
  assert.match(formatReadiness(ready), /^Octave status:\n {2}Ready {4}Supported platform\n[\s\S]*\nEverything is ready\.$/);

  const missing = await readiness(home, everything, machine("darwin", "arm64", "vmm", "guest", "chromium", "page", "uv").probe);
  assert.equal(readinessFailed(missing), true);
  const text = formatReadiness(missing);
  assert.ok(text.includes(`  Missing  VM runtime (krun): run cd '/Users/a b/octave' && npm install --no-save --include=optional ${RUNNER}\n`), text);
  assert.ok(text.includes("  Missing  Guest Linux Python: run cd '/Users/a b/octave' && npm run setup:gondolin"), text);
  assert.ok(text.includes("  Missing  Chromium (web tests and agent browser): run cd '/Users/a b/octave' && npm run setup:browser"), text);
  assert.ok(text.includes("  Missing  Web interface: run octave --gui to build on startup, or rerun '/Users/a b/octave'/scripts/install.sh"), text);
  assert.ok(text.includes("  Missing  uv for setup: install uv (https://docs.astral.sh/uv/)"), text);
  assert.ok(text.includes("  Ready    Alpine image (alpine-base:latest)"), text);
  assert.match(text, /\n5 missing components\. Follow the instructions above, then run octave doctor\.$/);

  // Sous Linux, QEMU n'est pas installé pour vous : la commande à lancer est donnée.
  const linux = formatReadiness(await readiness(home, everything, machine("linux", "x64", "vmm").probe));
  assert.ok(linux.includes("  Missing  VM runtime (QEMU): install QEMU manually using sudo apt install qemu-system-x86 (Debian, Ubuntu)"), linux);
  const arm = formatReadiness(await readiness(home, everything, machine("linux", "arm64", "vmm").probe));
  assert.ok(arm.includes("sudo apt install qemu-system-arm (Debian, Ubuntu) or sudo dnf install qemu-system-aarch64 (Fedora)"), arm);
  // Sur un Mac Intel, Gondolin passe aussi par QEMU, qui vient de Homebrew.
  const intel = formatReadiness(await readiness(home, everything, machine("darwin", "x64", "vmm").probe));
  assert.ok(intel.includes("  Missing  VM runtime (QEMU): install QEMU manually using brew install qemu\n"), intel);
  // Avec Gondolin installé, l'indication donne la version qu'il attend.
  const installed = mkdtempSync(join(tmpdir(), "octave-bilan-"));
  try {
    mkdirSync(join(installed, "node_modules/@earendil-works/gondolin"), { recursive: true });
    writeFileSync(join(installed, "node_modules/@earendil-works/gondolin/package.json"), JSON.stringify({ optionalDependencies: { [RUNNER]: "0.14.0" } }));
    const versioned = formatReadiness(await readiness(installed, everything, machine("darwin", "arm64", "vmm").probe));
    assert.ok(versioned.includes(`npm install --no-save --include=optional ${RUNNER}@0.14.0\n`), versioned);
  } finally { rmSync(installed, { recursive: true, force: true }); }
});

test("une page seulement périmée n'est qu'un avertissement : octave --gui la reconstruit", async () => {
  const { probe } = machine("darwin", "arm64");
  const lines = await readiness("/opt/octave", wantedFrom([]), { ...probe, page: () => "stale" });
  assert.equal(readinessFailed(lines), false);
  assert.ok(formatReadiness(lines).includes("  Warning  Web interface: outdated. Running octave --gui will rebuild it on startup"));
});

test("une page encore périmée après sa reconstruction est manquante : l'installation et la mise à jour échouent", async t => {
  // vite build échoue avant de vider gui/dist : l'ancienne page reste, avec un tampon qui ne correspond plus.
  const home = pythonHome(t), { probe, absent } = machine("darwin", "arm64");
  const { steps } = noted(absent, {}, ["page"]);
  const said: string[] = [];
  const lines = await prepareOctave(home, wantedFrom([]), steps, { ...probe, page: () => "stale" }, line => said.push(line));
  assert.ok(said.includes("Page failed: page a échoué (code 1)."), said.join("\n"));
  assert.equal(readinessFailed(lines), true);
  assert.ok(formatReadiness(lines).includes("  Missing  Web interface: the build failed. Run octave --gui to rebuild and see the error"),
    formatReadiness(lines));
});

test("sur une plateforme que Gondolin ne prend pas en charge, la micro-VM n'est qu'un avertissement", async () => {
  const { probe, absent } = machine("linux", "riscv64", "guest", "image", "vmm");
  const { steps, calls } = noted(absent);
  const said: string[] = [];
  const lines = await prepareOctave("/opt/octave", wantedFrom([]), steps, probe, line => said.push(line));
  assert.deepEqual(lines.filter(line => line.state !== "ready").map(line => [line.state, line.label]), [["warning", "Supported platform"]]);
  assert.ok(!lines.some(line => /Guest|Alpine image|VM runtime/.test(line.label)), "ni invité, ni image, ni moteur de VM");
  assert.equal(readinessFailed(lines), false);
  assert.match(formatReadiness(lines), /Warning {2}Supported platform: Gondolin requires macOS or Linux[^\n]*\n[\s\S]*\nAll required components are ready\.$/);
  assert.ok(!calls.includes("gondolin") && !calls.includes("reinstallRunner"), calls.join());
});

test("moteur de VM absent après npm ci : réinstallation tentée, puis échec clair s'il manque toujours", async t => {
  const home = pythonHome(t);
  const broken = machine("darwin", "arm64", "vmm");
  const failed = noted(broken.absent);
  const said: string[] = [];
  const lines = await prepareOctave(home, wantedFrom([]), failed.steps, broken.probe, line => said.push(line));
  assert.deepEqual(failed.calls, ["reinstallRunner", "page"], "rien d'autre ne manquait");
  assert.deepEqual(said, [`VM runtime missing. Reinstalling ${RUNNER}…`, `VM runtime still missing after reinstalling ${RUNNER}.`]);
  assert.equal(readinessFailed(lines), true);
  assert.ok(formatReadiness(lines).includes("  Missing  VM runtime (krun)"));

  const repaired = machine("darwin", "arm64", "vmm");
  const fixed = noted(repaired.absent, { reinstallRunner: "vmm" });
  const after = await prepareOctave(home, wantedFrom([]), fixed.steps, repaired.probe, () => {});
  assert.equal(readinessFailed(after), false);
  assert.equal(after.find(line => line.label === "VM runtime (krun)")?.state, "ready");

  // Sous Linux, rien à réinstaller : QEMU vient du système.
  const linux = machine("linux", "x64", "vmm");
  const untouched = noted(linux.absent);
  assert.equal(readinessFailed(await prepareOctave(home, wantedFrom([]), untouched.steps, linux.probe, () => {})), true);
  assert.ok(!untouched.calls.includes("reinstallRunner"));
});

test("la version installée n’avance ni sur un bilan seul ni après l’échec de la nouvelle recette Python", async t => {
  const home = pythonHome(t), { probe, absent } = machine("darwin", "arm64");
  git(home, "init", "--quiet", "-b", "main");
  commit(home, "package.json", '{"version":"1.0.0"}', "première version");
  const run = { missing: () => undefined, probe: async () => probe, steps: () => noted(absent).steps, say: () => {}, error: () => {} };
  assert.equal(await runPrepare([], home, run), 0);
  const installed = git(home, "rev-parse", "HEAD");
  assert.equal(installationVersion(home).installed, installed);
  commit(home, "scripts/setup-python.ts", "// nouvelle recette", "seconde version");
  assert.equal(await runPrepare(["--report"], home, run), 0);
  assert.equal(await runPrepare([], home, { ...run, steps: () => noted(absent, {}, ["python"]).steps }), 1);
  assert.equal(installationVersion(home).installed, installed);
});

test("la préparation ne refait Gondolin, Chromium et Python que s'ils manquent, et continue après un échec", async t => {
  const home = pythonHome(t);
  const ready = machine("darwin", "arm64");
  const nothing = noted(ready.absent);
  assert.equal(readinessFailed(await prepareOctave(home, wantedFrom([]), nothing.steps, ready.probe, () => {})), false);
  assert.deepEqual(nothing.calls, ["page"], "tout est prêt : seule la page est reconstruite");

  const empty = machine("darwin", "arm64", "guest", "image", "chromium", "project");
  const all = noted(empty.absent, { python: "project", gondolin: "guest image", browser: "chromium" });
  const said: string[] = [];
  assert.equal(readinessFailed(await prepareOctave(home, wantedFrom([]), all.steps, empty.probe, line => said.push(line))), false);
  assert.deepEqual(all.calls, ["python", "page", "gondolin", "browser"]);
  assert.deepEqual(said, ["Python (npm run setup:python)…", "Gondolin (npm run setup:gondolin)…", "Chromium (npm run setup:browser)…"]);

  // Recette de Python changée depuis le tampon : refaite même si le .venv répond.
  writeFileSync(join(home, "scripts/setup-python.ts"), "// 3.14.3\n");
  const recipe = noted(machine("darwin", "arm64").absent);
  await prepareOctave(home, wantedFrom([]), recipe.steps, machine("darwin", "arm64").probe, () => {});
  assert.deepEqual(recipe.calls, ["python", "page"]);

  // Une étape qui échoue est dite ; les suivantes tournent, et le bilan dit ce qui manque.
  const flaky = machine("darwin", "arm64", "guest", "chromium");
  const failing = noted(flaky.absent, { browser: "chromium" }, ["gondolin"]);
  const messages: string[] = [];
  const lines = await prepareOctave(home, wantedFrom([]), failing.steps, flaky.probe, line => messages.push(line));
  assert.ok(messages.includes("Gondolin failed: gondolin a échoué (code 1)."), messages.join("\n"));
  assert.ok(failing.calls.includes("browser"), "Chromium est quand même préparé");
  assert.deepEqual(lines.filter(line => line.state === "missing").map(line => line.label), ["Guest Linux Python"]);
});

test("--sans-gondolin et --sans-chromium : rien n'est préparé, et le bilan les dit sautés sans échouer", async t => {
  const home = pythonHome(t);
  const { probe, absent } = machine("darwin", "arm64", "vmm", "guest", "image", "chromium");
  const { steps, calls } = noted(absent);
  const lines = await prepareOctave(home, wantedFrom(["--sans-gondolin", "--sans-chromium"]), steps, probe, () => {});
  assert.deepEqual(calls, ["page"]);
  assert.equal(readinessFailed(lines), false);
  const text = formatReadiness(lines);
  assert.ok(text.includes("  Skipped  VM runtime (krun): --skip-gondolin"), text);
  assert.ok(text.includes("  Skipped  Chromium (web tests and agent browser): --skip-chromium"), text);
  assert.match(text, /\nAll required components are ready\.$/);
  // Une seule option : l'autre élément reste exigé.
  const half = await readiness(home, wantedFrom(["--sans-gondolin"]), probe);
  assert.deepEqual(half.filter(line => line.state === "missing").map(line => line.label), ["Chromium (web tests and agent browser)"]);
});

test("la préparation installe la fenêtre de bureau et l'app Octave s'ils manquent ; le bilan dit quoi faire, sauf --sans-bureau", async t => {
  const home = pythonHome(t), where = "'/Users/a b/octave'";
  // Rien de la fenêtre : dépendances et binaire d'Electron, puis l'app empaquetée, une fois les dépendances là.
  const bare = machine("darwin", "arm64", "desktop", "app");
  const fresh = noted(bare.absent, { desktop: "desktop", packageApp: "app" });
  const said: string[] = [];
  const lines = await prepareOctave(home, wantedFrom([]), fresh.steps, bare.probe, line => said.push(line));
  assert.deepEqual(fresh.calls, ["page", "desktop", "packageApp"], "après la page, comme octave --gui");
  assert.deepEqual(said, ["Desktop window (npm --prefix desktop ci, Electron binary)…", "Octave app (npm --prefix desktop run package)…"]);
  assert.equal(readinessFailed(lines), false);

  // Une app périmée (desktop/ mis à jour) est refaite ; les dépendances à jour ne le sont pas.
  const stale = machine("darwin", "arm64", "app-stale");
  const repack = noted(stale.absent, { packageApp: "app-stale" });
  await prepareOctave(home, wantedFrom([]), repack.steps, stale.probe, () => {});
  assert.deepEqual(repack.calls, ["page", "packageApp"]);
  // Sous Linux, pas d'app empaquetée : la fenêtre seule.
  const linux = machine("linux", "x64", "desktop");
  const penguin = noted(linux.absent, { desktop: "desktop" });
  const linuxLines = await prepareOctave(home, wantedFrom([]), penguin.steps, linux.probe, () => {});
  assert.deepEqual(penguin.calls, ["page", "desktop"]);
  assert.ok(!linuxLines.some(line => line.label.startsWith("Octave app")), "ni ligne ni empaquetage");

  // Les dépendances échouent : pas d'empaquetage tenté, et le bilan dit comment les refaire.
  const offline = machine("darwin", "arm64", "desktop", "app");
  const failing = noted(offline.absent, {}, ["desktop"]);
  const messages: string[] = [];
  const failed = await prepareOctave(home, wantedFrom([]), failing.steps, offline.probe, line => messages.push(line));
  assert.deepEqual(failing.calls, ["page", "desktop"]);
  assert.ok(messages.includes("Desktop window failed: desktop a échoué (code 1)."), messages.join("\n"));
  assert.equal(readinessFailed(failed), true);
  const text = formatReadiness(await readiness("/Users/a b/octave", wantedFrom([]), offline.probe));
  assert.ok(text.includes(`  Missing  Desktop window (Electron): run cd ${where} && npm --prefix desktop ci --include=dev && node desktop/node_modules/electron/install.js, or rerun ${where}/scripts/install.sh\n`), text);
  assert.ok(!text.includes("Octave app"), "l'app attend les dépendances : une seule ligne à corriger");

  // L'empaquetage échoue : la fenêtre s'ouvrirait avec Electron de développement, sous le nom « Electron » ; l'installation échoue.
  const unpacked = machine("darwin", "arm64", "app");
  const broken = noted(unpacked.absent, {}, ["packageApp"]);
  const afterPackaging = await prepareOctave(home, wantedFrom([]), broken.steps, unpacked.probe, () => {});
  assert.equal(readinessFailed(afterPackaging), true);
  assert.ok(formatReadiness(afterPackaging).includes("  Missing  Octave app (name and icon in the Dock): packaging failed. To retry, run cd "),
    formatReadiness(afterPackaging));
  // octave doctor, sans rien tenter : un simple avertissement, la fenêtre s'ouvre quand même.
  const doctor = formatReadiness(await readiness("/Users/a b/octave", wantedFrom([]), unpacked.probe));
  assert.ok(doctor.includes(`  Warning  Octave app (name and icon in the Dock): missing. The development build opens as “Electron” in the Dock. To package the app, run cd ${where} && npm --prefix desktop run package\n`), doctor);
  const outdated = formatReadiness(await readiness("/Users/a b/octave", wantedFrom([]), machine("darwin", "arm64", "app-stale").probe));
  assert.ok(outdated.includes("  Warning  Octave app (name and icon in the Dock): outdated. The development build opens as “Electron” in the Dock"), outdated);

  // --sans-bureau : rien n'est installé ni exigé ; l’installation se limite au terminal.
  const skipped = machine("darwin", "arm64", "desktop", "app");
  const none = noted(skipped.absent);
  const skippedLines = await prepareOctave(home, wantedFrom(["--sans-bureau"]), none.steps, skipped.probe, () => {});
  assert.deepEqual(none.calls, ["page"]);
  assert.equal(readinessFailed(skippedLines), false);
  const skippedText = formatReadiness(skippedLines);
  assert.ok(skippedText.includes("  Skipped  Desktop window (Electron): --skip-desktop\n"), skippedText);
  assert.ok(!skippedText.includes("Octave app"), skippedText);
});

test("l’installateur ne choisit Gondolin que pour un premier profil Mac après un essai réussi", async t => {
  const home = pythonHome(t), profile = join(home, "profil"), messages: string[] = [];
  let tests = 0, ready = false;
  const run = async (args: string[], platform = "darwin", environment: NodeJS.ProcessEnv = {}) => {
    const { probe, absent } = machine(platform, "arm64");
    return runPrepare(args, home, { missing: () => undefined, steps: () => noted(absent).steps,
      probe: async () => ({ ...probe, firstSandbox: { profile, environment, test: async () => { tests++; return ready; } } }),
      say: line => messages.push(line), error: assert.fail });
  };
  const install = ["--remember"];
  await run([]);
  await run([...install, "--report"]);
  await run([...install, "--skip-gondolin"]);
  await run(install, "linux");
  for (const environment of [{ OCTAVE_CHILD_SANDBOX: "local" }, { OCTAVE_INSTALL_OFFLINE: "1" }, { OCTAVE_ENV_FILE: "custom" }]) await run(install, "darwin", environment);
  assert.equal(tests, 0);
  assert.equal(await run(install), 0);
  assert.equal(tests, 1);
  assert.equal(existsSync(profile), false);
  assert.match(messages.join("\n"), /Settings.*sandbox/i);
  ready = true;
  await run(install);
  const file = join(profile, "preferences.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { childSandbox: "gondolin" });
  writeFileSync(file, '{"childSandbox":"local"}');
  await run(install);
  assert.equal(tests, 2);
  assert.equal(readFileSync(file, "utf8"), '{"childSandbox":"local"}');
});

test("bin/prepare.ts retient les options de l'installation pour update et doctor, et --bilan n'installe rien", async t => {
  const home = pythonHome(t);
  const { probe } = machine("darwin", "arm64", "vmm", "guest", "chromium");
  const said: string[] = [], errors: string[] = [];
  const calls: string[] = [];
  const step = (name: string) => () => { calls.push(name); };
  const run = { missing: () => undefined, probe: async () => probe, say: (line: string) => said.push(line), error: (line: string) => errors.push(line),
    steps: (): PrepareSteps => ({ reinstallRunner: step("reinstallRunner"), pythonReady: () => true, python: step("python"), page: step("page"),
      gondolin: step("gondolin"), browser: step("browser"), desktop: step("desktop"), packageApp: step("packageApp") }) };

  // L'installation retient ses options : rien de Gondolin ni de Chromium n'est préparé ni exigé.
  assert.equal(await runPrepare(["--retenir", "--sans-gondolin", "--sans-chromium"], home, run), 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home, CHOICES), "utf8")), { skip: ["--sans-gondolin", "--sans-chromium"] });
  assert.deepEqual(calls, ["page"]);
  // octave update, puis octave doctor, sans option : les mêmes choix.
  const marker = join(home, ".harness-state/discovery/enabled.json");
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, '{"version":1,"enabled":true}');
  calls.length = 0;
  assert.equal(await runPrepare([], home, run), 0);
  assert.deepEqual(calls, ["page"], "ni réinstallation du moteur de VM, ni Gondolin, ni Chromium");
  assert.ok(said.includes(`Saved installation options: --skip-gondolin --skip-chromium. To clear them, rerun ${home}/scripts/install.sh without those options.`),
    said.join("\n"));
  calls.length = 0;
  assert.equal(await runPrepare(["--bilan"], home, run), 0);
  assert.deepEqual(calls, [], "le bilan seul n'installe rien");
  assert.match(said.join("\n"), /Discover.*enabled.*npm run disable:discovery/);
  assert.equal(readFileSync(marker, "utf8"), '{"version":1,"enabled":true}');
  writeFileSync(marker, "invalid");
  said.length = 0;
  assert.equal(await runPrepare(["--report"], home, run), 0);
  assert.match(said.join("\n"), /Discover.*off.*npm run setup:discovery/);
  assert.equal(readFileSync(marker, "utf8"), "invalid");
  assert.deepEqual(calls, []);
  // Une installation relancée sans option les retire : le bilan exige de nouveau tout, et échoue.
  assert.equal(await runPrepare(["--retenir"], home, run), 1);
  assert.deepEqual(calls, ["reinstallRunner", "page", "gondolin", "browser"]);
  calls.length = 0;
  said.length = 0;
  assert.equal(await runPrepare(["--bilan"], home, run), 1);
  assert.deepEqual(calls, []);
  assert.match(said.at(-1)!, /3 missing components/);
  // Option inconnue et dépendances absentes : rien n'est lancé.
  assert.equal(await runPrepare(["--sans-python"], home, run), 2);
  assert.match(errors.at(-1)!, /unknown option "--sans-python"/);
  assert.equal(await runPrepare([], home, { ...run, missing: () => "Dépendances absentes" }), 1);
  assert.deepEqual([calls, errors.at(-1)], [[], "Dépendances absentes"]);
});

test("les vérifications web et le navigateur des agents attendent le même Playwright", () => {
  // setup:browser installe le Chromium de @playwright/cli, qui charge playwright-core ; cucumber et le bilan lisent celui
  // de playwright. C'est playwright-core qui fixe la révision de Chromium : une seule copie, de la même version, partout.
  const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8")).packages;
  const version = manifest.devDependencies.playwright;
  for (const name of ["playwright", "playwright-core"]) {
    assert.equal(lock["node_modules/@playwright/cli"].dependencies[name], version, `@playwright/cli → ${name}`);
    assert.equal(lock[`node_modules/${name}`].version, version, name);
    assert.equal(lock[`node_modules/@playwright/cli/node_modules/${name}`], undefined, `une seule copie de ${name}`);
  }
  assert.equal(lock["node_modules/playwright"].dependencies["playwright-core"], version, "playwright → playwright-core");
  assert.equal(lock["node_modules/playwright/node_modules/playwright-core"], undefined);
});

test("les étapes de préparation lancent npm sans toucher au verrou, et interrogent le Python d’Octave isolé", t => {
  const home = temporary(t), elsewhere = temporary(t), node = join(home, "node-bin/node");
  mkdirSync(join(home, "node-bin"));
  // Faux npm à côté du Node : note ses arguments et modifie le verrou, comme le ferait un npm install qui sauvegarde.
  writeFileSync(join(home, "node-bin/npm"), "#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/appels\"\necho modifié >> package-lock.json\n", { mode: 0o755 });
  writeFileSync(join(home, "package.json"), "{}\n");
  writeFileSync(join(home, "package-lock.json"), JSON.stringify({ packages: { [`node_modules/${RUNNER}`]: { version: "0.13.9" } } }));
  assert.equal(runnerVersion(home), "0.13.9", "à défaut du manifeste de Gondolin, le verrou");
  mkdirSync(join(home, "node_modules/@earendil-works/gondolin"), { recursive: true });
  writeFileSync(join(home, "node_modules/@earendil-works/gondolin/package.json"), JSON.stringify({ optionalDependencies: { [RUNNER]: "0.14.0" } }));
  const lock = readFileSync(join(home, "package-lock.json"));
  const steps = defaultPrepareSteps(home, node, { PATH: "/usr/bin:/bin" });
  steps.reinstallRunner();
  steps.gondolin();
  steps.browser();
  assert.deepEqual(readFileSync(join(home, "node-bin/appels"), "utf8").trim().split("\n"), [
    `install --no-save --include=optional --no-audit --no-fund ${RUNNER}@0.14.0`, "run --silent setup:gondolin", "run --silent setup:browser"]);
  assert.ok(readFileSync(join(home, "package-lock.json")).equals(Buffer.concat([lock, Buffer.from("modifié\nmodifié\n")])),
    "la réinstallation remet le verrou tel quel ; les scripts npm n'y sont pas concernés");
  rmSync(join(home, "node_modules"), { recursive: true });
  writeFileSync(join(home, "package-lock.json"), "{}");
  assert.throws(() => runnerVersion(home), /could not find the version of @earendil-works\/gondolin-krun-runner-darwin-arm64/);

  mkdirSync(join(home, ".venv/bin"), { recursive: true });
  // Faux Python : note son dossier et ses arguments. Sans -I et hors du dépôt, un dill.py du dossier courant serait importé.
  writeFileSync(join(home, ".venv/bin/python"), "#!/bin/sh\nprintf '%s\\n' \"$PWD\" \"$@\" > \"$(dirname \"$0\")/appel\"\n", { mode: 0o755 });
  writeFileSync(join(elsewhere, "dill.py"), "raise SystemExit(3)\n");
  const cwd = process.cwd();
  process.chdir(elsewhere);
  try { assert.equal(steps.pythonReady(), true); } finally { process.chdir(cwd); }
  assert.deepEqual(readFileSync(join(home, ".venv/bin/appel"), "utf8").trim().split("\n").slice(0, 3), [home, "-I", "-c"]);
  // Sans uv dans le PATH, la préparation de Python dit quoi faire au lieu de laisser setup:python échouer sur ENOENT.
  assert.throws(() => defaultPrepareSteps(home, node, { PATH: elsewhere }).python(), /uv not found in PATH\. Install it/);
});

test("la fenêtre de bureau s'installe par npm --prefix desktop ci avec les dépendances de développement, puis le binaire d'Electron", t => {
  const home = temporary(t), bin = join(home, "node-bin");
  mkdirSync(bin);
  // Le vrai Node, atteint par un lien : le faux npm placé à côté est celui que les étapes choisissent.
  symlinkSync(process.execPath, join(bin, "node"));
  writeFileSync(join(bin, "npm"), "#!/bin/sh\necho \"$PWD $*\" >> \"$(dirname \"$0\")/appels\"\n", { mode: 0o755 });
  // Faux install.js et package.mjs : ils notent qu'ils ont tourné et sous quel dossier.
  mkdirSync(join(home, "desktop/node_modules/electron"), { recursive: true });
  const note = (name: string) => `require("node:fs").appendFileSync(${JSON.stringify(join(bin, "appels"))}, process.cwd() + " ${name}\\n");\n`;
  writeFileSync(join(home, "desktop/node_modules/electron/install.js"), note("install.js"));
  writeFileSync(join(home, "desktop/package.mjs"), `import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\n${note("package.mjs")}`);
  const steps = defaultPrepareSteps(home, join(bin, "node"), { PATH: "/usr/bin:/bin", NODE_ENV: "production" });
  steps.desktop();
  steps.packageApp();
  assert.deepEqual(readFileSync(join(bin, "appels"), "utf8").trim().split("\n"), [
    `${home} --prefix desktop ci --no-audit --no-fund --include=dev`, `${home} install.js`, `${home} package.mjs`],
    "NODE_ENV=production n'écarte pas Electron, une dépendance de développement");
  writeFileSync(join(home, "desktop/node_modules/electron/install.js"), "process.exit(4);\n");
  assert.throws(() => steps.desktop(), /Electron download failed \(code 4\)/);
});

test("Chromium est prêt quand l'exécutable que Playwright attend, dans le dossier de setup:browser, est complet", t => {
  const home = temporary(t), browsers = join(home, ".harness-state/browsers");
  assert.equal(chromiumReady(home, process.execPath, {}), false, "sans Playwright");
  // Faux Playwright : l'exécutable attendu dépend du dossier des navigateurs qu'il reçoit, comme le vrai.
  mkdirSync(join(home, "node_modules/playwright"), { recursive: true });
  writeFileSync(join(home, "node_modules/playwright/index.mjs"),
    "export const chromium = { executablePath: () => `${process.env.PLAYWRIGHT_BROWSERS_PATH}/chromium-1259/chrome-mac/Chromium` };\n");
  assert.equal(chromiumReady(home, process.execPath, { PLAYWRIGHT_BROWSERS_PATH: "/ailleurs" }), false, "absent");
  mkdirSync(join(browsers, "chromium-1259/chrome-mac"), { recursive: true });
  writeFileSync(join(browsers, "chromium-1259/chrome-mac/Chromium"), "");
  assert.equal(chromiumReady(home, process.execPath, {}), false, "téléchargement interrompu : pas de marqueur");
  writeFileSync(join(browsers, "chromium-1259/INSTALLATION_COMPLETE"), "");
  assert.equal(chromiumReady(home, process.execPath, { PLAYWRIGHT_BROWSERS_PATH: "/ailleurs" }), true);
  // Une nouvelle version de Playwright attend une autre révision : encore absente, elle sera installée.
  writeFileSync(join(home, "node_modules/playwright/index.mjs"),
    "export const chromium = { executablePath: () => `${process.env.PLAYWRIGHT_BROWSERS_PATH}/chromium-1260/chrome-mac/Chromium` };\n");
  assert.equal(chromiumReady(home, process.execPath, {}), false);
});

test("bin/prepare.ts refuse une option inconnue et dit de relancer l'installation sans node_modules", t => {
  const unknown = spawnSync(process.execPath, [join(repo, "bin/prepare.ts"), "--vite"], { encoding: "utf8" });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown option "--vite"/);
  const root = temporary(t);
  for (const file of ["bin/prepare.ts", "bin/page.ts", "bin/update.ts", "bin/bundle.ts", "desktop/rules.mjs", "desktop/state.mjs", "src/discovery-config.ts", "src/infra/platform.ts"]) { mkdirSync(dirname(join(root, file)), { recursive: true }); copyFileSync(join(repo, file), join(root, file)); }
  const bare = spawnSync(process.execPath, [join(root, "bin/prepare.ts"), "--bilan"], { encoding: "utf8" });
  assert.equal(bare.status, 1);
  assert.equal(bare.stderr.trim(), `Missing dependencies (${join(root, "node_modules")}). Rerun ${root}/scripts/install.sh.`);
  // Un npm ci interrompu laisse le dossier sans le fichier que npm écrit en finissant.
  mkdirSync(join(root, "node_modules/ws"), { recursive: true });
  const interrupted = spawnSync(process.execPath, [join(root, "bin/prepare.ts"), "--bilan"], { encoding: "utf8" });
  assert.equal(interrupted.status, 1);
  assert.equal(interrupted.stderr, bare.stderr);
});

test("setup:python garde le Python invité de Gondolin, même interrompu, et tamponne le .venv", { timeout: 30_000 }, t => {
  // Copie de la recette et de ce qu'elle importe, lancée avec un faux uv : le vrai .venv du dépôt n'est pas touché.
  const root = temporary(t), tools = join(root, "outils");
  for (const file of ["scripts/setup-python.ts", "bin/update.ts", "bin/bundle.ts", "desktop/rules.mjs", "src/infra/platform.ts"]) { mkdirSync(dirname(join(root, file)), { recursive: true }); copyFileSync(join(repo, file), join(root, file)); }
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

test("setup:python compile les sources d'Octave, et une source modifiée ensuite est relue", { timeout: 30_000 }, t => {
  const root = temporary(t), tools = join(root, "outils"), source = join(root, "python/rlm/module.py");
  for (const file of ["scripts/setup-python.ts", "bin/update.ts", "bin/bundle.ts", "desktop/rules.mjs", "src/infra/platform.ts"]) { mkdirSync(dirname(join(root, file)), { recursive: true }); copyFileSync(join(repo, file), join(root, file)); }
  for (const path of [tools, dirname(source)]) mkdirSync(path, { recursive: true });
  // Faux uv : son .venv mène au vrai Python du dépôt.
  writeFileSync(join(tools, "uv"), `#!/bin/sh\n[ "$1" = venv ] && mkdir -p .venv/bin && ln -sf ${shellQuote(join(repo, ".venv/bin/python"))} .venv/bin/python\nexit 0\n`, { mode: 0o755 });
  writeFileSync(source, "valeur = 1\n");
  // compileall compare les dates à la seconde : la modification plus bas doit tomber dans une autre, même sur une machine rapide.
  const before = new Date(Date.now() - 60_000);
  utimesSync(source, before, before);
  const setup = spawnSync(process.execPath, [join(root, "scripts/setup-python.ts")], { cwd: root, encoding: "utf8", env: { PATH: [tools, "/usr/bin", "/bin"].join(delimiter) } });
  assert.equal(setup.status, 0, setup.stderr);
  // Comme un kernel : le cache se lit et ne s'écrit jamais. `-v` dit d'où vient le module.
  const load = () => spawnSync(join(root, ".venv/bin/python"), ["-v", "-P", "-s", "-c", "from rlm import module; print(module.valeur)"],
    { encoding: "utf8", env: { PYTHONPATH: join(root, "python"), PYTHONDONTWRITEBYTECODE: "1" } });
  const cached = load();
  assert.equal(cached.stdout.trim(), "1", cached.stderr);
  assert.match(cached.stderr, /code object from '[^']*__pycache__\/module\.[^']*\.pyc'/, "le module vient du cache");
  writeFileSync(source, "valeur = 1234\n");
  assert.equal(load().stdout.trim(), "1234");
  defaultPrepareSteps(root, process.execPath, {}).pythonReady();
  assert.match(load().stderr, /code object from '[^']*__pycache__\/module\.[^']*\.pyc'/, "octave update remet le cache à jour");
});
