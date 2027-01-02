// App de bureau (desktop/) : canal machine du lanceur et règles pures de la fenêtre Electron, testés sans Electron.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { externalLink, findHome, finderEnvironment, installedCommand, launcherFailure, launcherLink, maskKey, navigationAllowed, nodeCommand, openedFromFinder, outdatedDialog, permissionAllowed, serviceDialog, stopServiceDialog, windowArgs, windowFrame, workFolder } from "../desktop/rules.mjs";
import { APP_FILES, dependenciesReady, electronBinary, packagedApp, windowAvailable } from "../desktop/state.mjs";

const link = `http://127.0.0.1:5123/?moteur=principal#cle=${"a".repeat(64)}`;

test("npm run gui reconstruit la page puis ouvre Electron avec les options demandées", t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-gui-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Seule la commande gui est réelle. Les deux points d'entrée sont inertes, sans moteur ni navigateur.
  const { gui } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { gui, "gui:build": "echo construction" } }));
  mkdirSync(join(cwd, "desktop"));
  mkdirSync(join(cwd, "gui/server"), { recursive: true });
  writeFileSync(join(cwd, "desktop/start.mjs"), 'console.log("Electron", JSON.stringify(process.argv.slice(2)))');
  writeFileSync(join(cwd, "gui/server/launch.ts"), 'console.log("navigateur")');
  const args = ["--cwd", "mon projet", "--resume", "abc"];
  const output = execFileSync("npm", ["--offline", "--silent", "run", "gui", "--", ...args], { cwd, encoding: "utf8" });
  assert.deepEqual(output.trim().split(/\r?\n/), ["construction", `Electron ${JSON.stringify(args)}`]);
});

test("le lanceur lancé sans Electron refuse de démarrer et ne publie aucun lien", () => {
  const result = spawnSync(process.execPath, ["gui/server/launch.ts"], { cwd: join(import.meta.dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /This launcher is internal to Electron/);
  assert.equal(result.stdout, "");
});

test("la fenêtre ne retient qu'un lien local du lanceur", () => {
  assert.equal(launcherLink(link), link);
  for (const value of [null, 3, { link }, JSON.stringify({ link }), "pas un lien", link.replace("127.0.0.1", "localhost"),
    link.replace("http:", "https:"), link.replace(":5123", ""), link.replace(":5123", ":80"), link.split("#")[0],
    link.replace("http://", "http://moi@"), "file:///Applications/Calculator.app#cle=x"])
    assert.equal(launcherLink(value), undefined);
});

test("la question sur un service d'une autre version dit ce qui se fermerait, et n'interrompt jamais un tour par défaut", () => {
  const idle = outdatedDialog({ type: "outdated", sessions: 2, running: 0, windows: 1 })!;
  assert.equal(idle.buttons[1], "Restart Later");
  assert.match(idle.detail, /previous version\. It has 2 open sessions, in 1 open window\./);
  assert.deepEqual([idle.choices[idle.defaultId], idle.choices[idle.cancelId], idle.buttons.length], ["restart", "cancel", idle.choices.length]);
  const busy = outdatedDialog({ type: "outdated", sessions: 1, running: 1, windows: 0, otherHome: "/ailleurs/octave" })!;
  assert.match(busy.detail, /runs from \/ailleurs\/octave\. It has 1 open session, 1 is running a turn\./);
  assert.match(busy.detail, /interrupts the running work/);
  assert.match(busy.detail, /You can resume them from the sidebar/);
  assert.match(outdatedDialog({ type: "outdated", sessions: 1, running: 0, windows: 0, reopens: true })!.detail, /saves and closes these sessions\. They reopen with the new service\./);
  assert.equal(busy.choices[busy.defaultId], "keep");
  for (const value of [undefined, null, "outdated", link, { type: "status" }]) assert.equal(outdatedDialog(value), undefined);
});

test("le menu montre l'état du service et demande un accord avant de l'arrêter", () => {
  const sessions = [{ folder: "/moi/projet", running: true }, { folder: "/moi/autre", running: false }];
  const state = { pid: 12, startedAt: "2026-12-23T10:00:00.000Z", windows: 2, sessions };
  assert.match(serviceDialog(state).detail, /pid 12\), with 2 open windows\.\n2 open sessions:\n• projet: running a turn\n• autre: idle\n/);
  assert.match(serviceDialog({}).message, /not responding/);
  const stop = stopServiceDialog(state);
  assert.match(stop.detail, /closes 2 open sessions.* 1 session is running a turn, which will be interrupted\.\n\nThis window and 1 other window will close\./);
  assert.equal(stop.defaultId, stop.cancelId, "un tour en cours : Entrée n'arrête rien");
  assert.equal(stop.buttons[0], "Stop Service");
  assert.equal(stopServiceDialog({ ...state, windows: 1, sessions: [] }).defaultId, 0);
});

test("la fenêtre ne navigue que dans l'origine du lanceur et n'ouvre ailleurs que des liens web", () => {
  const origin = "http://127.0.0.1:5123";
  for (const url of [`${origin}/`, `${origin}/sessions/abc#cle=1`, `${origin}/?moteur=m1`]) assert.equal(navigationAllowed(origin, url), true, url);
  for (const url of ["http://127.0.0.1:5124/", "http://localhost:5123/", "https://127.0.0.1:5123/", "https://exemple.test/", "file:///etc/passwd",
    "javascript:alert(1)", "data:text/html,<p>", "about:blank", "chrome://settings", "pas une adresse"])
    assert.equal(navigationAllowed(origin, url), false, url);
  assert.equal(externalLink("https://exemple.test/doc?q=1#x"), "https://exemple.test/doc?q=1#x");
  assert.equal(externalLink("http://exemple.test"), "http://exemple.test/");
  for (const url of ["javascript:alert(1)", "file:///Applications/Calculator.app", "data:text/html,<p>", "mailto:a@exemple.test", "vscode://file/etc",
    "smb://serveur/partage", "about:blank", "https://moi:secret@exemple.test/", "pas une adresse", ""])
    assert.equal(externalLink(url), undefined, url);
});

test("seul le cadre principal du lanceur peut écrire dans le presse-papiers et passer en plein écran", () => {
  const origin = "http://127.0.0.1:5123";
  for (const permission of ["clipboard-sanitized-write", "fullscreen"]) {
    assert.equal(permissionAllowed(origin, permission, `${origin}/sessions/abc`, true), true);
    assert.equal(permissionAllowed(origin, permission, `${origin}/widget-frame.html`, false), false, "un widget, même servi par le lanceur");
    assert.equal(permissionAllowed(origin, permission, "null", true), false, "origine opaque");
    assert.equal(permissionAllowed(origin, permission, "https://exemple.test/", true), false);
    assert.equal(permissionAllowed(undefined, permission, `${origin}/`, true), false, "avant le premier lien, rien");
  }
  for (const permission of ["clipboard-read", "notifications", "media", "geolocation", "automatic-fullscreen", "openExternal", "fileSystem", "pointerLock", "hid"])
    assert.equal(permissionAllowed(origin, permission, `${origin}/`, true), false, permission);
});

test("sous macOS, la fenêtre n'a pas de barre de titre et ses boutons tiennent dans la bande que la page leur laisse ; ailleurs, le système garde son cadre", () => {
  const { titleBarStyle, titleBarOverlay, trafficLightPosition } = windowFrame("darwin");
  assert.equal(titleBarStyle, "hidden");
  assert.ok(titleBarOverlay && trafficLightPosition, "Electron annonce à la page la zone des boutons");
  // Les boutons mesurent 14 pixels de haut ; leur milieu suit celui du titre de la session (10 + 34 / 2).
  assert.equal(trafficLightPosition.y + 14 / 2, 27);
  assert.ok(trafficLightPosition.y + 14 < titleBarOverlay.height);
  for (const platform of ["linux", "win32"] as const) assert.deepEqual(windowFrame(platform), {});
  // Service d'une autre version gardé : sa page peut ne pas laisser de place aux boutons ni déplacer la fenêtre.
  assert.deepEqual(windowFrame("darwin", true), {});
});

test("la fenêtre transmet au lanceur les options de npm run gui et trouve node et le dépôt", () => {
  const app = "/depot/desktop";
  assert.deepEqual(windowArgs(["/Electron", app, "--resume", "abc", "--model", "openai/gpt-4.1"], true), { launcher: ["--resume", "abc", "--model", "openai/gpt-4.1"] });
  assert.deepEqual(windowArgs(["/Electron", "--inspect=0", "--remote-debugging-port=0", app, "--cwd", "/projet", "--effort", "low"], true),
    { folder: "/projet", launcher: ["--effort", "low"] }, "options de Playwright avant le chemin de l'app");
  assert.deepEqual(windowArgs(["/Octave", "-psn_0_1234", "--inspect=0", "--user-data-dir=/tmp/profil", "--compaction", "off"], false), { launcher: ["--compaction", "off"] }, "app empaquetée");
  assert.deepEqual(windowArgs(["/Octave", "--no-sandbox", "--disable-gpu", "--ozone-platform=wayland", "--compaction", "off"], false), { launcher: ["--compaction", "off"] }, "options de Chromium courantes sous Linux");
  assert.deepEqual(windowArgs(["/Octave", "--port", "4100"], false), { launcher: ["--port", "4100"] });
  for (const argv of [["/Octave", "--cwd"], ["/Octave", "--cwd", "--resume"], ["/Octave", "--cwd", "/a", "--cwd", "/b"]])
    assert.throws(() => windowArgs(argv, false), /--cwd/, argv.join(" "));
  for (const option of ["--navigateur", "--no-open", "--link-json"]) assert.throws(() => windowArgs(["/Octave", option], false), /no longer available/, option);

  const repo = new Set(["/depot/gui/server/launch.ts", "/depot/desktop/package.json"]);
  const exists = (path: string) => repo.has(path);
  assert.equal(findHome({}, "/depot/desktop", exists), "/depot");
  assert.equal(findHome({}, "/depot/desktop/out/Octave-darwin-arm64/Octave.app/Contents/Resources/app", exists), "/depot", "app empaquetée dans le dépôt");
  assert.equal(findHome({ OCTAVE_HOME: "/ailleurs" }, "/depot/desktop", () => true), "/ailleurs");
  assert.equal(findHome({ OCTAVE_HOME: " " }, "/depot/desktop", exists), "/depot", "valeur vide ignorée");
  assert.equal(findHome({}, "/Applications/Octave.app/Contents/Resources/app", exists), undefined);
  assert.equal(nodeCommand({}), "node");
  assert.equal(nodeCommand({ OCTAVE_NODE: "/opt/node/bin/node" }), "/opt/node/bin/node");
});

test("la fenêtre n'écrit jamais la clé du lien au terminal", () => {
  const key = "c".repeat(64);
  const warning = `Failed to load URL: http://127.0.0.1:6000/?moteur=principal#cle=${key} with error: ERR_UNSAFE_PORT`;
  assert.equal(maskKey(warning), "Failed to load URL: http://127.0.0.1:6000/?moteur=principal#cle=… with error: ERR_UNSAFE_PORT");
  assert.equal(maskKey(`'${link}' et "${link}"`).includes("a".repeat(8)), false, "entre guillemets aussi");
  assert.equal(maskKey(new Error(`x ${link}`)).includes("#cle=a"), false);
  assert.equal(maskKey("Failed to load URL: http://127.0.0.1:51234/start/test-link"), "Failed to load URL: http://127.0.0.1:51234/start/…");
  assert.equal(maskKey("Rien à masquer."), "Rien à masquer.");
});

test("sans --cwd, la fenêtre travaille dans le dossier courant ; à la racine, elle s'ouvre sans dossier", () => {
  assert.equal(workFolder(undefined, "/projet"), "/projet");
  assert.equal(workFolder("sous/dossier", "/projet"), "/projet/sous/dossier");
  assert.equal(workFolder("/ailleurs", "/"), "/ailleurs", "--cwd vaut même lancé depuis la racine");
  assert.equal(workFolder(undefined, "/"), undefined, "app ouverte depuis le Finder : la page demandera un dossier");
});

test("ouverte depuis le Finder, la fenêtre reprend le dépôt et le Node de la commande octave installée", () => {
  const script = "#!/bin/sh\nOCTAVE_HOME='/Users/moi/l'\\''atelier/octave'\nOCTAVE_NODE='/opt/node 24/bin/node'\nexport OCTAVE_HOME\n";
  assert.deepEqual(installedCommand(script), { home: "/Users/moi/l'atelier/octave", node: "/opt/node 24/bin/node" });
  assert.deepEqual(installedCommand("#!/bin/sh\nexec node\n"), {});
  assert.deepEqual(installedCommand(undefined), {}, "commande absente");

  const launchd = { PATH: "/usr/bin:/bin", LANG: "fr_FR.UTF-8" };
  const found = finderEnvironment(launchd, "/Users/moi", { node: "/opt/node/bin/node" }, () => true);
  assert.deepEqual(found, { LANG: "fr_FR.UTF-8", OCTAVE_NODE: "/opt/node/bin/node",
    PATH: "/opt/node/bin:/Users/moi/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" });
  assert.deepEqual(launchd, { PATH: "/usr/bin:/bin", LANG: "fr_FR.UTF-8" }, "l'environnement reçu ne change pas");
  assert.equal(finderEnvironment({ ...launchd, OCTAVE_NODE: "/mien/node" }, "/Users/moi", { node: "/opt/node/bin/node" }, () => true).OCTAVE_NODE, "/mien/node");
  assert.equal(finderEnvironment({ ...launchd, OCTAVE_NODE: "node" }, "/Users/moi", {}, () => true).PATH, "/Users/moi/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    "un nom nu ne met pas le dossier courant dans le PATH");
  const moved = finderEnvironment(launchd, "/Users/moi", { node: "/disparu/node" }, () => false);
  assert.equal(moved.OCTAVE_NODE, undefined, "un Node désinstallé laisse chercher celui du PATH");
  assert.equal(moved.PATH, "/Users/moi/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");

  const files = (...repos: string[]) => (path: string) => repos.some(repo => [`${repo}/gui/server/launch.ts`, `${repo}/desktop/package.json`].includes(path));
  const repo = files("/depot");
  assert.equal(findHome({}, "/Applications/Octave.app/Contents/Resources/app", repo, "/depot"), "/depot", "app déplacée hors du dépôt");
  assert.equal(findHome({}, "/Applications/Octave.app/Contents/Resources/app", repo, "/disparu"), undefined);
  assert.equal(findHome({}, "/depot/desktop", files("/depot", "/autre"), "/autre"), "/depot", "le dépôt qui contient l'app passe d'abord");
});

test("seule une app ouverte sans son point d'entrée est traitée comme venue du Finder", () => {
  assert.equal(openedFromFinder("/", {}), true);
  assert.equal(openedFromFinder("/projet", {}), false);
  assert.equal(openedFromFinder("/", { OCTAVE_DESKTOP_ENTRY: "1" }), false, "octave --gui lancé depuis la racine garde son PATH et son terminal");
  assert.equal(openedFromFinder("/", { OCTAVE_HOME: "/depot" }), true, "OCTAVE_HOME se règle aussi pour les apps du Finder, avec launchctl setenv");
});

test("un lanceur arrêté sans qu'on le demande a toujours une raison à montrer", () => {
  assert.equal(launcherFailure(0, null, "Ancienne erreur."), undefined, "une fin normale n'est pas un échec");
  assert.equal(launcherFailure(1, null, "Unknown model."), "Unknown model.");
  assert.match(launcherFailure(1, null, undefined)!, /octave --gui/);
  assert.equal(launcherFailure(null, "SIGKILL", "Ancienne erreur."), "The launcher was stopped by SIGKILL.");
});

test("l'état de l'app se lit sans Electron : binaire déjà téléchargé, versions épinglées, app empaquetée à jour", t => {
  const desktop = mkdtempSync(join(tmpdir(), "octave-bureau-"));
  t.after(() => rmSync(desktop, { recursive: true, force: true }));
  const write = (file: string, content: string) => { mkdirSync(dirname(join(desktop, file)), { recursive: true }); writeFileSync(join(desktop, file), content); };
  write("package.json", JSON.stringify({ devDependencies: { electron: "45.8.2", "@electron/packager": "20.3.1" } }));
  for (const file of APP_FILES) write(file, `contenu de ${file}`);
  assert.deepEqual([electronBinary(desktop), dependenciesReady(desktop), windowAvailable(desktop, "darwin", "arm64")], [undefined, false, false], "rien d'installé");

  // npm --prefix desktop ci pose le paquet electron, mais pas son binaire : Electron le télécharge à part.
  write("node_modules/electron/package.json", JSON.stringify({ version: "45.8.2" }));
  write("node_modules/@electron/packager/package.json", JSON.stringify({ version: "20.3.1" }));
  assert.deepEqual([electronBinary(desktop), dependenciesReady(desktop), windowAvailable(desktop, "linux", "x64")], [undefined, false, false],
    "sans binaire, la fenêtre n'est pas disponible : la lancer le téléchargerait");
  write("node_modules/electron/path.txt", "Electron.app/Contents/MacOS/Electron");
  assert.equal(electronBinary(desktop), undefined, "path.txt seul : téléchargement interrompu");
  write("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron", "");
  assert.equal(electronBinary(desktop), join(desktop, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"));
  assert.deepEqual([dependenciesReady(desktop), windowAvailable(desktop, "linux", "x64")], [true, true]);
  // Une version épinglée changée (octave update) : les dépendances sont à refaire.
  write("package.json", JSON.stringify({ devDependencies: { electron: "45.9.0", "@electron/packager": "20.3.1" } }));
  assert.equal(dependenciesReady(desktop), false);
  write("package.json", JSON.stringify({ devDependencies: { electron: "45.8.2", "@electron/packager": "20.3.1" } }));

  // L'app « Octave » : macOS seulement, à jour tant que son code copié et sa version d'Electron sont ceux du dépôt.
  assert.deepEqual(packagedApp(desktop, "linux", "x64"), { state: "unsupported" });
  assert.deepEqual(packagedApp(desktop, "darwin", "arm64"), { state: "absent" });
  const app = "out/Octave-darwin-arm64/Octave.app";
  write(`${app}/Contents/MacOS/Octave`, "");
  for (const file of APP_FILES) write(`${app}/Contents/Resources/app/${file}`, `contenu de ${file}`);
  assert.deepEqual(packagedApp(desktop, "darwin", "arm64"), { state: "stale" }, "sans fichier version");
  write("out/Octave-darwin-arm64/version", "45.8.2\n");
  assert.deepEqual(packagedApp(desktop, "darwin", "arm64"), { state: "current", binary: join(desktop, `${app}/Contents/MacOS/Octave`) });
  assert.deepEqual(packagedApp(desktop, "darwin", "x64"), { state: "absent" }, "l'app d'une autre architecture ne sert pas");
  write("main.mjs", "main.mjs changé");
  assert.deepEqual(packagedApp(desktop, "darwin", "arm64"), { state: "stale" });
  // Une app à jour suffit à la fenêtre, même sans le binaire de développement.
  write(`${app}/Contents/Resources/app/main.mjs`, "main.mjs changé");
  rmSync(join(desktop, "node_modules"), { recursive: true });
  assert.deepEqual([windowAvailable(desktop, "darwin", "arm64"), windowAvailable(desktop, "linux", "x64")], [true, false]);
});
