// Essai de bout en bout de la fenêtre : la vraie app Electron, le vrai lanceur, un vrai moteur et son Python.
// Aucun message n'est envoyé : aucun modèle n'est appelé. Prérequis : npm ci à la racine, npm --prefix desktop ci, page construite.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { WindowControls } from "../../features/web/pages/window-controls.ts";
import { readService, serviceDirectory, serviceStatus, stopService } from "../../gui/server/service-client.ts";

const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const electron = String(createRequire(import.meta.url)("electron"));
const start = join(desktop, "start.mjs");
const timeout = { timeout: 120_000 };

/** Dossier de travail, connexions et journaux jetables, sans clé ni modèle imposé : le moteur démarre sans réseau. */
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "octave-fenetre-"));
  const project = join(root, "projet"), auth = join(root, "auth");
  mkdirSync(project);
  mkdirSync(auth, { mode: 0o700 });
  const directory = serviceDirectory(auth);
  // Le service jetable de l'essai, jamais celui de la personne : il ne se trouve que par ce dossier.
  t.after(async () => {
    const info = readService(directory), answered = await serviceStatus(info).catch(() => undefined), rows = answered ? [{ pid: answered.pid }, ...descendants(answered.pid)] : [];
    if (info && answered) await stopService(directory, info, { force: true, timeoutMs: 20_000 }).catch(() => {});
    for (const row of rows) if (alive(row.pid)) process.kill(row.pid, "SIGKILL");
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  // Fichier de clés jetable et absent : ni les clés du dépôt, ni celles du projet.
  const envFile = join(root, "cles.env");
  // Fenêtre cachée : les essais ne s'affichent pas et ne prennent pas le focus sur l'écran de qui travaille.
  const env = { ...process.env, HARNESS_AUTH_DIR: auth, HARNESS_SESSION_LOG_DIR: join(root, "sessions"), PI_MODEL: "",
    OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", GEMINI_API_KEY: "", XAI_API_KEY: "", OLLAMA_HOST: "",
    MISTRAL_API_KEY: "", DEEPSEEK_API_KEY: "", GROQ_API_KEY: "", CEREBRAS_API_KEY: "", FIREWORKS_API_KEY: "", HF_TOKEN: "", AI_GATEWAY_API_KEY: "", MOONSHOT_API_KEY: "", KIMI_API_KEY: "", MINIMAX_API_KEY: "", ZAI_API_KEY: "", XIAOMI_API_KEY: "", OPENCODE_ZEN_API_KEY: "",
    OCTAVE_ENV_FILE: envFile, OCTAVE_DESKTOP_HIDDEN: "1",
    // La fenêtre cherche une mise à jour dès son ouverture : Git ne joint aucun serveur pendant les essais.
    GIT_ALLOW_PROTOCOL: "file" };
  // Sans OCTAVE_NODE ni OCTAVE_HOME, la fenêtre prend node du PATH et le dépôt qui contient desktop/.
  for (const name of ["OCTAVE_NODE", "OCTAVE_HOME", "OCTAVE_DESKTOP_ENTRY", "ELECTRON_RUN_AS_NODE"]) delete env[name];
  return { root, project, env, envFile, profile: join(root, "profil"), directory };
}

/** Lance l'app comme `electron desktop --cwd projet`, avec un profil Chromium jetable. */
async function launch(t, box, extra = []) {
  const app = await _electron.launch({ executablePath: electron, args: [`--user-data-dir=${box.profile}`, desktop, "--cwd", box.project, ...extra], env: box.env, timeout: 60_000 });
  const child = app.process();
  const exited = new Promise(done => child.once("exit", (code, signal) => done({ code, signal })));
  const output = { stderr: "" };
  child.stderr.on("data", chunk => { output.stderr += chunk; });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await Promise.race([app.close().catch(() => {}), sleep(15_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  return { app, child, exited, output };
}

/** Le point d'entrée documenté, comme `octave --gui` l'appellera, avec un profil Chromium jetable. */
function startEntry(box, extra = [], options = {}) {
  const child = spawn(process.execPath, [start, "--cwd", box.project, `--user-data-dir=${box.profile}`, ...extra],
    { env: box.env, stdio: ["ignore", "pipe", "pipe"], ...options });
  const exited = new Promise(done => child.once("exit", (code, signal) => done({ code, signal })));
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", chunk => { output.stdout += chunk; });
  child.stderr.on("data", chunk => { output.stderr += chunk; });
  return { child, exited, output };
}

/** Attend que le moteur ait démarré sous le point d'entrée, puis relève l'arbre de ses processus. */
async function engineStarted(t, { child, output }) {
  await new Promise((done, fail) => {
    const look = () => { if (/Connection file: /.test(output.stderr)) done(); };
    child.stderr.on("data", look);
    child.once("exit", () => fail(new Error(`point d'entrée sorti : ${output.stderr}`)));
    look();
  });
  await sleep(1000);
  const tree = descendants(child.pid);
  assert.equal(tree.filter(row => row.command.includes("gui/server/launch.ts")).length, 1);
  assert.ok(tree.some(row => row.command.includes("src/cli.ts") && row.command.includes("--serve")));
  return tree;
}

/** Serveur d'une autre origine : il note chaque requête que la fenêtre ne doit jamais lui envoyer. */
async function otherOrigin(t) {
  const hits = [];
  const server = createServer((request, response) => { hits.push(request.url); response.end("<p>ailleurs</p>"); });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, port, hits };
}

/** Descendants d'un processus (lanceur, moteur, kernels Python, aides d'Electron), relevés avant l'arrêt. */
function descendants(root) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).trim().split("\n")
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
  const found = [], queue = [root];
  while (queue.length) {
    const parent = queue.shift();
    for (const row of rows) if (row.ppid === parent) { found.push(row); queue.push(row.pid); }
  }
  return found;
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function allGone(pids, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (pids.some(alive) && Date.now() < deadline) await sleep(200);
  return pids.filter(alive);
}

/** Processus de la fenêtre (`tree`, dont son lanceur) et du service (`kept` : lui, ses moteurs et leurs Python), une fois la page ouverte. */
function harnessProcesses(box, child) {
  // Sans les commandes de passage du service (ps), qui finissent d'elles-mêmes.
  const { pid } = readService(box.directory), kept = descendants(pid).filter(row => /src\/cli\.ts|rlm\.repl/.test(row.command));
  const tree = descendants(child.pid).filter(row => row.pid !== pid && !kept.some(item => item.pid === row.pid));
  const launcher = tree.filter(row => row.command.includes("gui/server/launch.ts"));
  const engines = kept.filter(row => row.command.includes("src/cli.ts") && row.command.includes("--serve"));
  assert.equal(launcher.length, 1, "un lanceur sous l'app");
  assert.ok(engines.length >= 1, "au moins un moteur sous le service");
  return { tree, launcher, engines, kept: [{ pid, ppid: 0, command: "service" }, ...kept] };
}

/** La fenêtre est partie sans toucher au service. Un arrêt demandé ne laisse ensuite ni moteur ni Python. */
async function sessionsKept(box, tree, kept) {
  assert.deepEqual(await allGone(tree.map(row => row.pid)), [], "aucun processus de la fenêtre ne survit");
  assert.deepEqual(kept.filter(row => !alive(row.pid)), [], "le service, ses moteurs et leurs Python tournent toujours");
  const info = readService(box.directory);
  assert.equal((await serviceStatus(info)).windows, 0);
  assert.equal(await stopService(box.directory, info), true);
  assert.deepEqual(await allGone(kept.map(row => row.pid)), [], "rien ne reste après l'arrêt demandé");
}

/** État de la fenêtre vu par Electron : affichée, active, dans le Dock (macOS), dessinée (capture non vide), et page qui se croit visible. */
function windowState(app) {
  return app.evaluate(async ({ app, BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    // La visibilité de la page d'abord : une capture la fait passer pour visible.
    const page = await window.webContents.executeJavaScript("document.visibilityState");
    const image = await window.webContents.capturePage();
    return { visible: window.isVisible(), focused: BrowserWindow.getFocusedWindow() !== null, dock: app.dock?.isVisible() ?? false, painted: !image.isEmpty(),
      page, throttled: window.webContents.getBackgroundThrottling() };
  });
}

/** Page du fil d'une session en direct : adresse /sessions/…, clé retirée, zone de saisie présente. */
async function threadPage(app, welcomed = false) {
  const page = await app.firstWindow();
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/sessions\/[0-9a-f-]+$/, { timeout: 60_000 });
  // Le compositeur peut apparaître avant les réglages puis être masqué par l'accueil.
  if (!welcomed) for (const name of ["Get started", "Later"]) await page.getByRole("button", { name, exact: true }).click({ timeout: 15_000 });
  await page.getByRole("alert").getByRole("button", { name: "Connect a provider", exact: true }).waitFor({ timeout: 15_000 });
  await page.getByRole("region", { name: "Composer", exact: true }).waitFor({ timeout: 60_000 });
  return page;
}

async function openUpdates(page) {
  for (const name of ["Settings", "Updates"]) {
    await page.getByRole("button", { name, exact: true }).click({ timeout: 10000 });
  }
}

test("les réglages affichent la version locale du dépôt d'Octave et non celle du projet", timeout, async t => {
  const box = sandbox(t), { app } = await launch(t, box), page = await threadPage(app);
  const head = execFileSync("git", ["-C", desktop, "rev-parse", "HEAD"], { encoding: "utf8" }).slice(0, 10);
  await openUpdates(page);
  await page.getByText(head, { exact: false }).first().waitFor({ timeout: 5000 });
  const frame = await page.evaluate(() => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    return typeof iframe.contentWindow.octaveUpdates;
  });
  assert.equal(frame, "undefined");
});

function disposableHome(box) {
  const home = join(box.root, "octave"), source = dirname(desktop);
  // Copie jetable : vrai lanceur et vrai service, doublures pour l’installation et l’ouverture de la nouvelle app.
  for (const dir of ["desktop", "gui", "bin"]) mkdirSync(join(home, dir), { recursive: true });
  for (const path of ["src", "node_modules", "gui/dist", "gui/session-id.ts", "desktop/rules.mjs", "bin/bundle.ts", "bin/update.ts"])
    symlinkSync(join(source, path), join(home, path));
  cpSync(join(source, "gui/server"), join(home, "gui/server"), { recursive: true });
  writeFileSync(join(home, "package.json"), '{"type":"module"}');
  box.env.OCTAVE_HOME = home;
  return home;
}

test("la mise à jour du bureau attend la sortie de la fenêtre et du service avant l’installation et la relance", timeout, async t => {
  const box = sandbox(t), home = disposableHome(box);
  writeFileSync(join(home, "bin/desktop-update.ts"), `import { writeFileSync, existsSync, readFileSync } from "node:fs";
    const [action, before, target] = process.argv.slice(2);
    const plan = { before: "a".repeat(40), target: "b".repeat(40) };
    if (action === "version") console.log(JSON.stringify({ version: "1.0.0", head: plan.before }));
    if (action === "check") console.log(JSON.stringify(plan));
    if (action === "apply") {
      try { process.kill(Number(readFileSync("pid", "utf8")), 0); process.exit(1); } catch {}
      if (existsSync(process.env.HARNESS_AUTH_DIR + "/service/service.json")) process.exit(1);
      writeFileSync("installed", before + ":" + target);
    }`);
  writeFileSync(join(home, "desktop/start.mjs"), `import { writeFileSync } from "node:fs";
    writeFileSync(process.env.OCTAVE_HOME + "/restarted", process.cwd());`);
  box.env.OCTAVE_HOME = home;
  box.env.OCTAVE_DESKTOP_ANSWER = "Update and restart";
  const { app, child, exited } = await launch(t, box);
  const page = await threadPage(app);
  const badge = page.getByRole("button", { name: "Update Octave", exact: true });
  await badge.waitFor({ timeout: 10000 });
  await openUpdates(page);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page.getByText("Update available · bbbbbbbbbb").waitFor({ timeout: 10000 });
  const other = await launch(t, { ...box, profile: join(box.root, "autre-profil") });
  await other.app.firstWindow();
  await page.getByRole("button", { name: "Update and restart" }).click();
  await page.getByText(/Another window uses/).waitFor({ timeout: 10000 });
  assert.equal(existsSync(join(home, "installed")), false);
  await other.app.close();
  await other.exited;
  writeFileSync(join(home, "pid"), String(child.pid));
  await badge.click();
  assert.equal((await exited).code, 0);
  const marker = join(home, "restarted");
  for (let i = 0; i < 100 && !existsSync(marker); i++) await sleep(100);
  assert.equal(readFileSync(join(home, "installed"), "utf8"), "a".repeat(40) + ":" + "b".repeat(40));
  assert.equal(readFileSync(marker, "utf8"), realpathSync(box.project));
});

test("la fenêtre ouvre le fil, garde ses liens hors d'elle et laisse ses sessions ouvertes à sa fermeture", timeout, async t => {
  const box = sandbox(t);
  const other = await otherOrigin(t);
  const { app, child, exited } = await launch(t, box);
  const page = await threadPage(app);
  const origin = new URL(page.url()).origin;
  assert.equal(await app.evaluate(({ app }) => app.getName()), "Octave");
  const hiddenWindow = { visible: false, focused: false, dock: false, painted: true, page: "visible", throttled: false };
  assert.deepEqual(await windowState(app), hiddenWindow, "fenêtre cachée, mais dessinée");
  const { tree, launcher, engines, kept } = harnessProcesses(box, child);
  assert.doesNotMatch(launcher[0].command, /--link-json|--no-open|#cle=/);
  assert.ok(kept.some(row => row.command.includes("rlm.repl")), "le kernel Python du moteur tourne sous le service");
  assert.ok(engines[0].command.includes(`--env-file-if-exists=${box.envFile} `), "le moteur lit OCTAVE_ENV_FILE, pas le .env.local du projet");

  // Lien target=_blank : le navigateur du système (simulé ici), jamais une fenêtre Electron ; seulement http(s).
  const stubbed = await app.evaluate(({ shell }) => {
    globalThis.opened = [];
    shell.openExternal = async url => { globalThis.opened.push(url); };
    return shell.openExternal.toString().includes("opened");
  });
  assert.equal(stubbed, true, "ouverture externe simulée avant tout clic");
  await page.evaluate(web => {
    const links = [["web", web], ["fichier", "file:///etc/hosts"], ["script", "javascript:void(0)"], ["schema", "vscode://file/etc/hosts"]];
    for (const [index, [id, href]] of links.entries()) {
      const link = Object.assign(document.createElement("a"), { id: `essai-${id}`, href, target: "_blank", rel: "noopener noreferrer", textContent: id });
      link.style.cssText = `position:fixed;top:${8 + 28 * index}px;left:8px;z-index:99999;background:#fff;padding:2px;`;
      document.body.append(link);
    }
  }, `${other.url}/doc`);
  for (const id of ["web", "fichier", "script", "schema"]) { t.diagnostic(`clic ${id}`); await page.click(`#essai-${id}`, { noWaitAfter: true }); }
  await sleep(500);
  assert.deepEqual(await app.evaluate(() => globalThis.opened), [`${other.url}/doc`]);
  assert.equal(app.windows().length, 1);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);

  // Presse-papiers : seule l’écriture est autorisée pour la page (boutons Copier).
  // Le presse-papiers du système est rendu tel qu'il était (tous ses formats), même si l'essai échoue : ses données sont
  // copiées, car les éléments lus peuvent suivre le presse-papiers vivant.
  const clipboardState = () => app.evaluate(async ({ clipboard }) => ({ text: await clipboard.readText(), formats: (await clipboard.read()).flatMap(item => item.types) }));
  const before = await clipboardState();
  await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    const items = await clipboard.read();
    globalThis.savedClipboard = await Promise.all(items.filter(item => item.types.length).map(async item =>
      new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))))));
    globalThis.savedText = await clipboard.readText();
  });
  try {
    t.diagnostic("presse-papiers");
    await page.click("body", { position: { x: 400, y: 300 }, noWaitAfter: true });
    const written = `octave-essai-${process.pid}`;
    await page.evaluate(text => navigator.clipboard.writeText(text), written);
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), written);
  } finally {
    await app.evaluate(async ({ clipboard }) => {
      const saved = globalThis.savedClipboard ?? [];
      // Vider d'abord : un presse-papiers vide se lit comme le seul texte de recherche de macOS, et l'écrire laisserait celui de l'essai.
      clipboard.clear();
      try { if (saved.length) await clipboard.write(saved); }
      catch { await clipboard.writeText(globalThis.savedText ?? ""); }
    });
  }
  // Pour une image, le texte est vide : seuls les formats disent si elle est revenue. macOS peut en ajouter d'équivalents.
  const after = await clipboardState();
  assert.equal(after.text, before.text, "presse-papiers rendu");
  assert.deepEqual(before.formats.filter(format => !after.formats.includes(format)), [], "presse-papiers rendu avec tous ses formats");
  assert.equal(await page.evaluate(() => Notification.requestPermission()), "denied");
  assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: "geolocation" })).state), "denied");
  await assert.rejects(page.evaluate(() => navigator.clipboard.readText()));

  // Navigation hors de l'origine du lanceur : bloquée, que la page la demande ou qu'un lien sans cible la porte.
  // L'autre origine est un vrai serveur local : il ne doit recevoir aucune requête.
  const current = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL());
  const thread = await current();
  t.diagnostic("navigations bloquées");
  for (const target of [`${other.url}/navigation`, `http://localhost:${other.port}/navigation`, "file:///etc/hosts"]) {
    await page.evaluate(url => { location.assign(url); }, target);
    await sleep(400);
    assert.equal(await current(), thread, target);
  }
  await page.evaluate(url => { const link = document.querySelector("#essai-web"); link.href = url; link.removeAttribute("target"); link.click(); }, `${other.url}/lien`);
  await sleep(400);
  assert.equal(await current(), thread);

  // Redirection et cadres : une réponse de l'origine du lanceur réécrite ici en 302 vers l'autre origine, et sa CSP
  // retirée pour qu'un cadre tente vraiment de charger l'autre origine. Seule la fenêtre les arrête.
  await app.evaluate(({ session }, { from, to }) => {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const url = new URL(details.url);
      if (url.origin !== from) return callback({});
      if (url.pathname === "/redirection-essai") return callback({ statusLine: "HTTP/1.1 302 Found", responseHeaders: { Location: [to] } });
      const headers = Object.entries(details.responseHeaders ?? {});
      const kept = headers.filter(([name]) => name.toLowerCase() !== "content-security-policy");
      if (details.resourceType === "mainFrame" && kept.length < headers.length) globalThis.cspRemoved = true;
      callback({ responseHeaders: Object.fromEntries(kept) });
    });
  }, { from: origin, to: `${other.url}/redirection` });
  t.diagnostic("redirection bloquée");
  await page.evaluate(url => { location.assign(url); }, `${origin}/redirection-essai`);
  await sleep(1000);
  assert.equal(await current(), thread, "redirection vers l'autre origine");

  // La page change de moteur en naviguant dans la même origine.
  t.diagnostic("navigation permise");
  await page.evaluate(url => { location.assign(url); }, `${origin}/?moteur=inconnu`);
  const deadline = Date.now() + 10_000;
  while (!(await current()).startsWith(`${origin}/?moteur=inconnu`) && Date.now() < deadline) await sleep(200);
  assert.ok((await current()).startsWith(`${origin}/?moteur=inconnu`), await current());
  await page.waitForLoadState("load");

  assert.equal(await app.evaluate(() => globalThis.cspRemoved), true, "CSP retirée : seule la fenêtre peut arrêter le cadre");
  t.diagnostic("cadre bloqué");
  await page.evaluate(url => { document.body.append(Object.assign(document.createElement("iframe"), { src: url })); }, `${other.url}/cadre`);
  await sleep(1000);
  assert.deepEqual(other.hits, [], "aucune requête vers l'autre origine");
  assert.deepEqual(await windowState(app), hiddenWindow, "toujours cachée après clics, navigations et presse-papiers");

  // Fermer la fenêtre quitte l'app et son lanceur, rien d'autre.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  const { code } = await exited;
  assert.equal(code, 0);
  await sessionsKept(box, tree, kept);
});

test("sous macOS, la page occupe toute la fenêtre et laisse la place à ses boutons, même agrandie ou réduite", { ...timeout, skip: process.platform !== "darwin" && "barre de titre du système ailleurs" }, async t => {
  const box = sandbox(t), { app } = await launch(t, box);
  // Le premier lancement aussi a un logo dans ce coin.
  const welcome = await app.firstWindow();
  await welcome.getByRole("button", { name: "Get started", exact: true }).waitFor({ timeout: 60_000 });
  const controls = new WindowControls(welcome);
  await controls.checkClear();
  await controls.checkDragging();
  const page = await threadPage(app);
  const size = () => app.evaluate(({ BrowserWindow }) => { const [window] = BrowserWindow.getAllWindows(); return { window: window.getBounds(), content: window.getContentBounds() }; });
  const { window, content } = await size();
  assert.deepEqual(content, window, "aucune barre au-dessus de la page");
  const check = async aligned => {
    await controls.checkClear();
    await controls.checkDragging();
    if (aligned) await controls.checkAligned();
  };
  await check(true);
  await page.getByRole("button", { name: "Collapse conversations sidebar" }).click();
  await check(true);
  // Cmd+Plus et Cmd+Moins changent la taille de la page, pas celle des boutons : Electron annonce la place qui leur reste.
  for (const zoom of [1.5, 0.5, 1]) {
    await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom);
    await page.waitForFunction(width => Math.abs(innerWidth - width) <= 1, content.width / zoom);
    await controls.checkClear(zoom);
    await controls.checkDragging();
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 480));
  await page.waitForFunction(() => innerWidth === 640);
  // À cette largeur, la barre latérale et sa commande sont masquées.
  await check(false);
});

/** L'environnement que launchd donne à une app : PATH du système, et la commande octave installée pour retrouver Node. */
function finderSandbox(box) {
  mkdirSync(join(box.root, ".local", "bin"), { recursive: true });
  writeFileSync(join(box.root, ".local", "bin", "octave"), `#!/bin/sh\nOCTAVE_HOME='${dirname(desktop)}'\nOCTAVE_NODE='${process.execPath}'\n`);
  return { ...box.env, HOME: box.root, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
}

/** Sous macOS, l'app empaquetée hors du dépôt, comme copiée dans /Applications : seule la commande installée la ramène au dépôt. */
function copiedApp(box) {
  if (process.platform !== "darwin") return [electron, desktop];
  execFileSync(process.execPath, [join(desktop, "package.mjs"), "--out", join(box.root, "Applications")], { stdio: ["ignore", "ignore", "pipe"] });
  return [join(box.root, "Applications", `Octave-darwin-${process.arch}`, "Octave.app", "Contents", "MacOS", "Octave")];
}

test("ouverte comme depuis le Finder, l'app demande un dossier puis y lance la première session", timeout, async t => {
  const box = sandbox(t);
  // Dossier courant `/`, sans le node d'un gestionnaire de versions. La commande octave installée le connaît.
  const env = finderSandbox(box);
  const [executablePath, ...entry] = copiedApp(box);
  const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${box.profile}`, ...entry], cwd: "/", env, timeout: 60_000 });
  const child = app.process();
  const exited = new Promise(done => child.once("exit", code => done(code)));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  const page = await app.firstWindow();
  await page.waitForURL(/\/sessions\/new\?moteur=principal$/, { timeout: 60_000 });
  // Aucun fournisseur dans ces réglages jetables : la bienvenue vient d'abord, sans attendre de projet.
  await page.getByRole("button", { name: "Get started", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("button", { name: "Later", exact: true }).click();
  await page.getByRole("button", { name: "Choose a folder", exact: true }).waitFor({ timeout: 15_000 });
  await page.getByRole("button", { name: "Enter a path…", exact: true }).click();
  await page.getByRole("textbox", { name: "Folder path", exact: true }).fill(box.project);
  await page.getByRole("button", { name: `Folder: ${basename(box.project)}`, exact: true }).waitFor();
  await page.getByRole("region", { name: "Home", exact: true }).getByRole("button", { name: "New session", exact: true }).click();
  await threadPage(app, true);
  const { tree, engines, kept } = harnessProcesses(box, child);
  assert.equal(engines.length, 2, "le moteur d'attente et celui du projet");
  await app.evaluate(({ app }) => app.quit());
  assert.equal(await exited, 0);
  await sessionsKept(box, tree, kept);
});

test("sans terminal, toute fermeture en échec s'explique dans une boîte du système", timeout, async t => {
  const box = sandbox(t), env = finderSandbox(box);
  const open = (args, more = {}) => {
    const child = spawn(electron, [`--user-data-dir=${box.profile}`, desktop, ...args], { cwd: "/", env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"] });
    const output = { stderr: "" }, exited = new Promise(done => child.once("exit", code => done(code)));
    child.stderr.on("data", chunk => { output.stderr += chunk; });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
    return { child, output, exited };
  };
  const failed = open(["--model", "openai/modele-inexistant"]);
  assert.notEqual(await failed.exited, 0);
  assert.match(failed.output.stderr, /\[dialog\] Octave stopped: .*openai\/modele-inexistant/);

  const unreachable = open(["--port", String(await unsafePort())]);
  assert.equal(await unreachable.exited, 1);
  assert.match(unreachable.output.stderr, /\[dialog\] Octave could not start: Could not reach the launcher page \(ERR_UNSAFE_PORT\)\./);
  // OCTAVE_HOME réglé pour les apps du Finder (launchctl setenv) ne les prive ni de Node ni de la boîte.
  const refused = open([], { OCTAVE_HOME: fakeHome(box, REFUSED_LINK_LAUNCHER) });
  assert.equal(await refused.exited, 1);
  assert.match(refused.output.stderr, /\[dialog\] Octave could not start: The window rejected the link supplied by the launcher\./);
  assert.doesNotMatch(unreachable.output.stderr + refused.output.stderr, /#cle=[^…]|secret-essai/);

  const killed = open([]);
  const tree = await engineStarted(t, killed);
  process.kill(tree.find(row => row.command.includes("gui/server/launch.ts")).pid, "SIGKILL");
  assert.equal(await killed.exited, 1);
  assert.match(killed.output.stderr, /\[dialog\] Octave stopped: The launcher was stopped by SIGKILL\./);
});

test("Cmd+Q laisse la session ouverte ; l'app rouverte la retrouve avec le même moteur", timeout, async t => {
  const box = sandbox(t);
  const { app, child, exited, output } = await launch(t, box, ["--compaction", "off"]);
  const address = (await threadPage(app)).url();
  const { tree, engines, kept } = harnessProcesses(box, child);
  assert.ok(engines[0].command.includes("--compaction off"), "options transmises au moteur");
  await app.evaluate(({ app }) => app.quit());
  assert.equal((await exited).code, 0);
  assert.match(output.stderr, /Octave keeps running in the background with 1 open session\./);
  const again = await launch(t, box);
  assert.equal((await threadPage(again.app, true)).url(), address, "même service, même session");
  assert.deepEqual(harnessProcesses(box, again.child).engines.map(row => row.pid), engines.map(row => row.pid));
  await again.app.evaluate(({ app }) => app.quit());
  await again.exited;
  await sessionsKept(box, tree, kept);
});

/** Clique une entrée du menu de l'app, comme la personne. */
const menu = (app, id) => app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
async function printed(output, text) {
  for (const deadline = Date.now() + 20_000; !text.test(output.stderr); await sleep(100)) assert.ok(Date.now() < deadline, output.stderr);
}

test("le menu montre l'état du service ; son arrêt, une fois accepté, ferme la fenêtre et tout le reste", timeout, async t => {
  const box = sandbox(t), refusing = await launch(t, box);
  await threadPage(refusing.app);
  const { kept } = harnessProcesses(box, refusing.child);
  await menu(refusing.app, "service-status");
  await printed(refusing.output, /\[dialog\] Octave runs in the background: Since .* 1 open session: • projet: idle/);
  await menu(refusing.app, "service-stop");
  await printed(refusing.output, /\[dialog\] Stop the background service\?: This saves and closes 1 open session\./);
  await sleep(1000);
  assert.equal((await serviceStatus(readService(box.directory))).stopping, false, "Annuler ne fait rien");
  await refusing.app.evaluate(({ app }) => app.quit());
  await refusing.exited;

  box.env.OCTAVE_DESKTOP_ANSWER = "Stop Service";
  const { app, child, exited } = await launch(t, box);
  await threadPage(app, true);
  const { tree } = harnessProcesses(box, child);
  await menu(app, "service-stop").catch(() => { /* L'app a déjà quitté. */ });
  assert.equal((await exited).code, 0);
  assert.deepEqual(await allGone([...tree, ...kept].map(row => row.pid)), []);
  assert.equal(readService(box.directory), undefined);
});

test("après une mise à jour, l'app demande avant de remplacer un service qui a des sessions", timeout, async t => {
  const box = sandbox(t), home = disposableHome(box), first = await launch(t, box), address = (await threadPage(first.app)).url();
  const { kept } = harnessProcesses(box, first.child);
  await first.app.evaluate(({ app }) => app.quit());
  await first.exited;
  // Le service annonce la version qu’il a chargée, pas celle du fichier de connexion.
  const info = readService(box.directory);
  writeFileSync(join(home, "gui/server/version-test.ts"), "export {};\n");

  const cancelled = startEntry(box);
  assert.deepEqual(await cancelled.exited, { code: 0, signal: null }, cancelled.output.stderr);
  assert.match(cancelled.output.stderr, /\[dialog\] Octave was updated while running in the background: .* It has 1 open session\./);
  assert.deepEqual(kept.filter(row => !alive(row.pid)), []);

  box.env.OCTAVE_DESKTOP_ANSWER = "Restart Later";
  const keeping = await launch(t, box);
  assert.equal((await threadPage(keeping.app, true)).url(), address);
  // La page vient de l'ancien service : sous macOS, la fenêtre garde la barre de titre du système.
  if (process.platform === "darwin") assert.ok(await keeping.app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    return window.getContentBounds().y > window.getBounds().y;
  }), "barre de titre du système");
  await keeping.app.evaluate(({ app }) => app.quit());
  await keeping.exited;

  box.env.OCTAVE_DESKTOP_ANSWER = "Restart Service";
  const restarted = await launch(t, box);
  const journal = await restarted.app.firstWindow();
  await journal.getByRole("main", { name: "Past session" }).waitFor({ timeout: 30_000 });
  assert.equal(new URL(journal.url()).pathname, new URL(address).pathname);
  assert.deepEqual((await serviceStatus(readService(box.directory))).sessions.map(item => item.waiting), [true]);
  assert.notEqual(readService(box.directory).instance, info.instance);
  assert.deepEqual(await allGone(kept.map(row => row.pid)), []);
});

test("une app tuée sans prévenir ne laisse pas de lanceur, et garde ses sessions ouvertes", timeout, async t => {
  const box = sandbox(t);
  const { app, child, exited } = await launch(t, box);
  await threadPage(app);
  const { tree, kept } = harnessProcesses(box, child);
  t.after(() => { for (const row of tree) if (alive(row.pid)) process.kill(row.pid, "SIGKILL"); });
  process.kill(child.pid, "SIGKILL");
  await exited;
  await sessionsKept(box, tree, kept);
});

test("un signal au seul point d'entrée ferme la fenêtre et garde les sessions", timeout, async t => {
  // ELECTRON_RUN_AS_NODE, héritée d'un hôte bâti sur Electron, ne doit pas faire tourner l'app comme un simple Node.
  const box = sandbox(t);
  box.env.ELECTRON_RUN_AS_NODE = "1";
  // Comme `octave --gui` l'appellera : le signal vise ce PID, pas le groupe du terminal.
  const entry = startEntry(box);
  await engineStarted(t, entry);
  const { tree, kept } = harnessProcesses(box, entry.child);
  entry.child.kill("SIGINT");
  assert.deepEqual(await entry.exited, { code: 0, signal: null });
  await sessionsKept(box, tree, kept);
  assert.doesNotMatch(entry.output.stderr, /#cle=/, "la clé du lien ne s'affiche jamais");
});

test("Ctrl+C au terminal ferme la fenêtre sans atteindre le service", timeout, async t => {
  const box = sandbox(t);
  // Ctrl+C atteint tout le groupe du terminal, ici celui du point d'entrée : l'app, dans son propre groupe, ne reçoit que
  // le signal relayé. Deux SIGINT la tueraient : Electron ne prend que le premier en douceur.
  const entry = startEntry(box, [], { detached: true });
  await engineStarted(t, entry);
  const { tree, kept } = harnessProcesses(box, entry.child);
  process.kill(-entry.child.pid, "SIGINT");
  assert.deepEqual(await entry.exited, { code: 0, signal: null });
  assert.doesNotMatch(entry.output.stderr, /\[error\]/);
  await sessionsKept(box, tree, kept);
});

test("si le lanceur échoue, l'app quitte, l'erreur reste au terminal et aucun service vide ne reste", timeout, async t => {
  const box = sandbox(t);
  const entry = startEntry(box, ["--model", "openai/modele-inexistant"]);
  const { code } = await entry.exited;
  assert.notEqual(code, 0);
  assert.match(entry.output.stderr, /\[error\] Unknown model in the Pi catalog: openai\/modele-inexistant/);
  assert.doesNotMatch(entry.output.stderr, /#cle=/, "la clé du lien ne s'affiche jamais");
  assert.equal(readService(box.directory), undefined);
});

test("si le lanceur meurt fenêtre ouverte, l'app se ferme en échec et le dit ; les sessions restent", timeout, async t => {
  const box = sandbox(t);
  const { app, child, exited, output } = await launch(t, box);
  await threadPage(app);
  const { tree, launcher, kept } = harnessProcesses(box, child);
  process.kill(launcher[0].pid, "SIGKILL");
  assert.deepEqual(await exited, { code: 1, signal: null });
  assert.match(output.stderr, /\[error\] Launcher stopped by SIGKILL\./);
  await sessionsKept(box, tree, kept);
});

/** Un port que Chromium refuse de charger (ERR_UNSAFE_PORT) et que le lanceur peut ouvrir. */
async function unsafePort() {
  for (const port of [6000, 6665, 6666, 6667, 6668, 6669, 10080]) {
    const server = createServer();
    const free = await new Promise(done => server.once("error", () => done(false)).listen(port, "127.0.0.1", () => done(true)));
    if (free) { await new Promise(done => server.close(done)); return port; }
  }
  throw new Error("Aucun port refusé par Chromium n'est libre.");
}

test("si la page ne se charge pas, l'app arrête tout en échec sans afficher la clé", timeout, async t => {
  const box = sandbox(t);
  const port = await unsafePort();
  const entry = startEntry(box, ["--port", String(port)]);
  // L'app quitte vite : son arbre est relevé tant qu'elle tourne.
  const seen = new Map();
  // Un processus qui naît ou s'éteint s'affiche « (node) » : on garde sa vraie commande.
  const watch = setInterval(() => {
    for (const row of descendants(entry.child.pid)) if (!seen.has(row.pid) || seen.get(row.pid).command.startsWith("(")) seen.set(row.pid, row);
  }, 100);
  t.after(() => { clearInterval(watch); for (const pid of seen.keys()) if (alive(pid)) process.kill(pid, "SIGKILL"); });
  const { code } = await entry.exited;
  clearInterval(watch);
  assert.notEqual(code, 0);
  assert.match(entry.output.stderr, /\[error\] Could not reach the launcher page \(ERR_UNSAFE_PORT\)\./);
  assert.doesNotMatch(entry.output.stderr, /#cle=[^…]/, "la clé du lien ne s'affiche jamais");
  assert.ok([...seen.values()].some(row => row.command.includes("src/cli.ts") && row.command.includes("--serve")), "le moteur avait démarré");
  assert.deepEqual(await allGone([...seen.keys()]), [], "lanceur, moteur et kernel arrêtés, avec le service lancé pour cette fenêtre");
});

/** Dépôt de remplacement dont le lanceur est `source` : la fenêtre le lance comme le vrai, avec OCTAVE_HOME. */
function fakeHome(box, source) {
  const home = join(box.root, "octave");
  mkdirSync(join(home, "gui", "server"), { recursive: true });
  writeFileSync(join(home, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(home, "gui", "server", "launch.ts"), source);
  return home;
}

/** Lanceur de remplacement qui écrit ce qu'il reçoit de l'environnement, puis s'arrête avec le code 3. */
const ENV_LAUNCHER = `const names = ["OCTAVE_NODE", "OCTAVE_HOME", "OCTAVE_ENV_FILE", "OCTAVE_DESKTOP_ENTRY", "ELECTRON_RUN_AS_NODE"];
process.stderr.write("ENV " + JSON.stringify(Object.fromEntries(names.map(name => [name, process.env[name] ?? null]))) + "\\n");
process.exit(3);
`;

test("le point d'entrée donne au lanceur le Node, le dépôt et ses clés, et rend son code", timeout, async t => {
  const box = sandbox(t);
  box.env.OCTAVE_HOME = fakeHome(box, ENV_LAUNCHER);
  box.env.ELECTRON_RUN_AS_NODE = "1";
  delete box.env.OCTAVE_ENV_FILE;
  // Depuis la racine, comme une app du Finder : le point d'entrée dit qu'un terminal est là, et sa marque ne va pas plus loin.
  const entry = startEntry(box, [], { cwd: "/" });
  assert.deepEqual(await entry.exited, { code: 3, signal: null }, entry.output.stderr);
  const line = entry.output.stderr.split("\n").find(text => text.startsWith("ENV "));
  assert.deepEqual(JSON.parse(line.slice(4)), { OCTAVE_NODE: process.execPath, OCTAVE_HOME: box.env.OCTAVE_HOME,
    OCTAVE_ENV_FILE: join(box.env.OCTAVE_HOME, ".env.local"), OCTAVE_DESKTOP_ENTRY: null, ELECTRON_RUN_AS_NODE: null }, "les clés du dépôt, jamais celles du projet");
  assert.doesNotMatch(entry.output.stderr, /\[dialog\]/, "l'erreur reste au terminal");
});

test("le point d'entrée résout OCTAVE_NODE, OCTAVE_HOME et OCTAVE_ENV_FILE depuis le dossier de la commande", timeout, async t => {
  const box = sandbox(t);
  fakeHome(box, ENV_LAUNCHER);
  mkdirSync(join(box.root, "bin"));
  symlinkSync(process.execPath, join(box.root, "bin", "node"));
  // Chemins relatifs au dossier de la commande ; le lanceur tourne, lui, dans le projet.
  Object.assign(box.env, { OCTAVE_NODE: "./bin/node", OCTAVE_HOME: "octave", OCTAVE_ENV_FILE: "cles.env" });
  const entry = startEntry(box, [], { cwd: box.root });
  assert.deepEqual(await entry.exited, { code: 3, signal: null }, entry.output.stderr);
  const line = entry.output.stderr.split("\n").find(text => text.startsWith("ENV "));
  const root = realpathSync(box.root);
  const received = JSON.parse(line.slice(4));
  assert.equal(received.OCTAVE_NODE, join(root, "bin", "node"));
  assert.equal(received.OCTAVE_HOME, join(root, "octave"));
  assert.equal(received.OCTAVE_ENV_FILE, join(root, "cles.env"), "jamais <projet>/cles.env");
});

/** Le lien au port implicite (80) doit être refusé sans apparaître au terminal. */
const REFUSED_LINK_LAUNCHER = `process.send("http://127.0.0.1:80/?moteur=principal#cle=secret-essai");
process.once("disconnect", () => process.exit(0));
`;

test("un lien refusé arrête l'app en échec sans afficher la clé", timeout, async t => {
  const box = sandbox(t);
  box.env.OCTAVE_HOME = fakeHome(box, REFUSED_LINK_LAUNCHER);
  const entry = startEntry(box);
  assert.deepEqual(await entry.exited, { code: 1, signal: null }, entry.output.stderr);
  assert.match(entry.output.stderr, /\[error\] The window rejected the link supplied by the launcher\./);
  assert.doesNotMatch(entry.output.stdout + entry.output.stderr, /secret-essai/, "la clé ne s'affiche jamais");
});

/** Lanceur de remplacement qui sert une page, le dit quand la fenêtre la charge, et s'arrête sur SIGTERM. */
const SERVING_LAUNCHER = `import { createServer } from "node:http";
const server = createServer((_request, response) => {
  process.stderr.write("PAGE servie\\n");
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end("<!doctype html><title>essai</title><p>Lanceur d'essai</p>");
});
server.listen(0, "127.0.0.1", () => process.send("http://127.0.0.1:" + server.address().port + "/#cle=essai"));
process.on("SIGTERM", () => process.exit(0));
process.once("disconnect", () => process.exit(0));
`;

/** Sous macOS, ce que LaunchServices dit d'un processus : son type d'app (Foreground : dans le Dock) et s'il est au premier plan. */
function launchServices(pid) {
  const read = (...args) => execFileSync("lsappinfo", args, { encoding: "utf8" }).trim();
  const asn = read("find", `pid=${pid}`);
  const type = asn ? /"ApplicationType"="([^"]*)"/.exec(read("info", "-only", "ApplicationType", asn))?.[1] : undefined;
  const front = Number(/"pid"=(\d+)/.exec(read("info", "-only", "pid", read("front")))?.[1]);
  return { type, front: front === pid };
}

test("cachée, l'app quitte le Dock dès son démarrage et ne passe jamais au premier plan", { ...timeout, skip: process.platform !== "darwin" && "LaunchServices de macOS" }, async t => {
  const box = sandbox(t);
  box.env.OCTAVE_HOME = fakeHome(box, SERVING_LAUNCHER);
  box.env.OCTAVE_NODE = process.execPath;
  // L'app lancée directement : son PID est connu dès le départ, avant toute connexion de Playwright.
  const child = spawn(electron, [`--user-data-dir=${box.profile}`, desktop, "--cwd", box.project], { env: box.env, stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise(done => child.once("exit", (code, signal) => done({ code, signal })));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  // Relevé toutes les 50 ms, du lancement jusqu'à une seconde après le chargement de la page dans la fenêtre.
  const samples = [];
  const started = Date.now(), deadline = started + 30_000;
  let loadedAt;
  while (Date.now() < deadline && (loadedAt === undefined || Date.now() - loadedAt < 1000) && child.exitCode === null) {
    samples.push({ at: Date.now() - started, page: loadedAt !== undefined, ...launchServices(child.pid) });
    if (loadedAt === undefined && stderr.includes("PAGE servie")) loadedAt = Date.now();
    await sleep(50);
  }
  assert.ok(loadedAt, `page chargée dans la fenêtre : ${stderr}`);
  const known = samples.filter(sample => sample.type);
  assert.ok(known.length > 0, "l'app est connue de LaunchServices");
  t.diagnostic(`relevés : ${known.map(sample => `${sample.at} ms ${sample.type}${sample.page ? " (page)" : ""}`).join(", ")}`);
  assert.equal(samples.some(sample => sample.front), false, "jamais au premier plan");
  // Le binaire d'Electron se déclare d'abord comme une app du Dock, avant que main.mjs ne tourne : un instant au lancement, jamais ensuite.
  const firstAccessory = known.findIndex(sample => sample.type === "UIElement");
  assert.ok(firstAccessory >= 0, "hors du Dock une fois main.mjs lancé");
  assert.equal(known.slice(firstAccessory).some(sample => sample.type !== "UIElement"), false, "jamais de retour dans le Dock");
  assert.equal(known.some(sample => sample.page && sample.type !== "UIElement"), false, "hors du Dock quand la fenêtre charge sa page");
  child.kill("SIGTERM");
  assert.deepEqual(await exited, { code: 0, signal: null });
});

/** Lanceur de remplacement qui ignore SIGTERM : il sert une page et ne s'arrête qu'à la fermeture du canal IPC. */
const FROZEN_LAUNCHER = `import { createServer } from "node:http";
process.on("SIGTERM", () => {});
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end("<!doctype html><title>essai</title><p>Lanceur figé</p>");
});
server.listen(0, "127.0.0.1", () => process.send("http://127.0.0.1:" + server.address().port + "/#cle=essai"));
process.once("disconnect", () => process.exit(0));
`;

test("un second Cmd+Q quitte sans attendre un lanceur figé, qui s'arrête à la fermeture du canal IPC", timeout, async t => {
  const box = sandbox(t);
  const home = fakeHome(box, FROZEN_LAUNCHER);
  const { app, child, exited, output } = await launch(t, { ...box, env: { ...box.env, OCTAVE_HOME: home, OCTAVE_NODE: process.execPath } });
  await (await app.firstWindow()).getByText("Lanceur figé").waitFor({ timeout: 30_000 });
  const [launcher] = descendants(child.pid).filter(row => row.command.includes("gui/server/launch.ts"));
  t.after(() => { if (alive(launcher.pid)) process.kill(launcher.pid, "SIGKILL"); });
  await app.evaluate(({ app }) => app.quit());
  await sleep(2500);
  assert.equal(alive(launcher.pid), true, "SIGTERM ignoré : le lanceur tourne encore");
  assert.equal(child.exitCode, null, "l'app l'attend");
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  assert.deepEqual(await Promise.race([exited, sleep(10_000).then(() => "toujours ouverte")]), { code: 1, signal: null });
  assert.match(output.stderr, /\[error\] The launcher is still closing/);
  assert.deepEqual(await allGone([launcher.pid], 10_000), [], "canal IPC fermé : le lanceur s'arrête");
});

// À la main seulement (npm --prefix desktop run essai:visible) : la vraie fenêtre, pour regarder l'icône d'Octave dans le Dock.
test("à la main : la fenêtre s'affiche et l'icône d'Octave est dans le Dock", { ...timeout, skip: process.env.OCTAVE_ESSAI_VISIBLE !== "1" && "à lancer à la main : npm --prefix desktop run essai:visible" }, async t => {
  const box = sandbox(t);
  delete box.env.OCTAVE_DESKTOP_HIDDEN;
  const { app, exited } = await launch(t, box);
  await threadPage(app);
  const { visible, dock, painted, page, throttled } = await windowState(app);
  assert.deepEqual({ visible, dock, painted, page, throttled }, { visible: true, dock: process.platform === "darwin", painted: true, page: "visible", throttled: true });
  t.diagnostic("Regardez le Dock : l'icône d'Octave y est. La fenêtre se ferme dans 10 secondes.");
  await sleep(10_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  assert.equal((await exited).code, 0);
});
