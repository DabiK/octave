// Vraie fenêtre, vrai service et vrai moteur. OCTAVE_TEST_APP sélectionne l'exécutable empaqueté
// (également depuis une installation avec espaces) ; sans lui, même scénario sur l'app de développement.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { _electron } from "playwright";
import { readService, serviceDirectory, serviceStatus, stopService } from "../../gui/server/service-client.ts";

const desktop = dirname(import.meta.dirname);
const packaged = process.env.OCTAVE_TEST_APP;
const executablePath = packaged || String(createRequire(import.meta.url)("electron"));

test("Electron natif : ouvrir un projet, saisir un brouillon hors ligne et retrouver le même moteur", { timeout: 180_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave desktop "));
  const project = join(root, "projet été"), auth = join(root, "auth"), directory = serviceDirectory(auth);
  mkdirSync(project);
  // Pas d'environnement du fournisseur, de clés locales ni de profil Chromium préexistant.
  const env = { HOME: root, USERPROFILE: root, HARNESS_AUTH_DIR: auth, HARNESS_SESSION_LOG_DIR: join(root, "sessions"),
    OCTAVE_ENV_FILE: join(root, "absent.env"), OCTAVE_DESKTOP_HIDDEN: "1",
    // La fenêtre cherche une mise à jour dès son ouverture : Git ne joint aucun serveur pendant l'essai.
    GIT_ALLOW_PROTOCOL: "file" };
  if (process.platform === "win32") {
    env.APPDATA = join(root, "Roaming");
    env.LOCALAPPDATA = join(root, "Local");
    mkdirSync(env.APPDATA);
    mkdirSync(env.LOCALAPPDATA);
  }
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "ComSpec", "ProgramFiles", "TEMP", "TMP", "TMPDIR", "LANG", "OCTAVE_GIT_BASH",
    "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const args = [`--user-data-dir=${join(root, "profil Chromium")}`, ...(packaged ? [] : [desktop]), "--cwd", project];
  let app;
  async function close() {
    if (!app) return;
    const child = app.process();
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    const exited = once(child, "exit");
    try {
      if (child.exitCode === null && child.signalCode === null) {
        // La vraie commande Quit ; ne pas attendre la fermeture des flux hérités par le service.
        await app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
        await exited;
      }
    } finally { clearTimeout(timer); app = undefined; }
    assert.equal(child.exitCode, 0);
    t.diagnostic("Desktop process exited normally");
  }
  t.after(async () => {
    try { await close(); }
    finally {
      const info = readService(directory);
      if (info) assert.equal(await stopService(directory, info, { force: true, timeoutMs: 30_000 }), true);
      rmSync(root, { recursive: true, force: true, maxRetries: 8 });
    }
  });
  async function launch(firstRun) {
    app = await _electron.launch({ executablePath, env, args, timeout: 60_000,
      // Sous Linux, Playwright retire l'isolation de Chromium d'office. La version installée doit s'ouvrir avec.
      chromiumSandbox: Boolean(packaged) });
    // Sans ses dernières lignes, une fenêtre qui se ferme toute seule ne dit pas pourquoi. La fenêtre y masque déjà la clé de son lien.
    app.process().stderr?.on("data", text => { for (const line of String(text).split("\n")) if (line.trim()) t.diagnostic(`[app] ${line.slice(0, 300)}`); });
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(packaged));
    t.diagnostic("Desktop process started");
    const page = await app.firstWindow({ timeout: 45_000 });
    page.setDefaultTimeout(20_000);
    t.diagnostic("Window opened");
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/sessions\/[0-9a-f-]+$/, { timeout: 60_000 });
    t.diagnostic("Session loaded");
    const start = page.getByRole("button", { name: "Get started", exact: true });
    if (firstRun) {
      await start.click();
      await page.getByRole("button", { name: "Later", exact: true }).click();
    }
    // L’alerte attend les réglages, contrairement au compositeur qui peut précéder la bienvenue.
    await page.getByRole("alert").getByRole("button", { name: "Connect a provider", exact: true }).waitFor();
    assert.equal(await start.count(), 0, "Later ne redemande pas la connexion à la réouverture");
    await page.getByRole("region", { name: "Composer", exact: true }).waitFor();
    t.diagnostic("Composer ready");
    return page;
  }
  const page = await launch(true);
  const address = page.url(), id = new URL(address).pathname.split("/").at(-1);
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Brouillon sans envoi");
  assert.equal(await draft.inputValue(), "Brouillon sans envoi");
  const active = async () => (await serviceStatus(readService(directory)))?.sessions.find(session => session.id === id);
  const engine = await active();
  assert.ok(engine && !engine.running);
  t.diagnostic("Draft and engine verified");
  await close();
  assert.equal((await active())?.pid, engine.pid, "fermer la fenêtre garde la session ouverte");
  const reopened = await launch(false);
  assert.equal(reopened.url(), address);
  assert.equal((await active())?.pid, engine.pid);
});
