// Le vrai bouton « Update and restart » dans l'app installée : elle se ferme, la copie est remplacée, puis elle rouvre le même fil.
// OCTAVE_TEST_APP désigne l'app empaquetée d'une installation jetable. L'essai la met vraiment à jour vers ce que sa source publie
// (OCTAVE_RELEASE_URL pour une version téléchargée, origin/main pour un clone) : jamais dans `npm run check`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron } from "playwright";
import { currentRelease, sameRelease } from "../../gui/server/release.ts";
import { readService, serviceDirectory, serviceStatus, stopService } from "../../gui/server/service-client.ts";

const executablePath = process.env.OCTAVE_TEST_APP, MINUTES = 6;

test("le bouton de mise à jour ferme l'app installée, la remplace et la rouvre sur le même fil", { skip: !executablePath && "demande une installation jetable (OCTAVE_TEST_APP)", timeout: (MINUTES + 5) * 60_000 }, async t => {
  const home = executablePath.replace(/[\\/]desktop[\\/]out[\\/].*$/, ""), stamp = () => JSON.parse(readFileSync(join(home, ".harness-state/octave-version.json"), "utf8")).commit;
  const root = mkdtempSync(join(tmpdir(), "octave bouton ")), project = join(root, "projet été"), auth = join(root, "auth"), directory = serviceDirectory(auth);
  mkdirSync(project);
  // L'app rouverte n'a plus le profil Chromium donné ici : sous macOS, CFFIXED_USER_HOME garde le sien hors du vrai compte.
  const env = { ...process.env, CFFIXED_USER_HOME: root, HARNESS_AUTH_DIR: auth, HARNESS_SESSION_LOG_DIR: join(root, "sessions"), OCTAVE_ENV_FILE: join(root, "absent.env"),
    OCTAVE_DESKTOP_HIDDEN: "1", OCTAVE_DESKTOP_ANSWER: "Update and restart" };
  for (const name of ["OCTAVE_NODE", "OCTAVE_HOME", "NODE_OPTIONS", "NODE_TEST_CONTEXT"]) delete env[name];
  t.after(async () => {
    const info = readService(directory);
    if (info) await stopService(directory, info, { force: true, timeoutMs: 30_000 });
    await sleep(2_000);
    rmSync(root, { recursive: true, force: true, maxRetries: 8 });
  });

  const app = await _electron.launch({ executablePath, env, args: [`--user-data-dir=${join(root, "profil Chromium")}`, "--cwd", project], timeout: 60_000, chromiumSandbox: true });
  const child = app.process(), exited = new Promise(done => child.once("exit", done));
  child.stderr?.on("data", text => { for (const line of String(text).split("\n")) if (line.trim()) t.diagnostic(`[app] ${line.slice(0, 300)}`); });
  const page = await app.firstWindow({ timeout: 45_000 });
  page.setDefaultTimeout(30_000);
  await page.waitForURL(/\/sessions\/[0-9a-f-]+$/, { timeout: 60_000 });
  const id = new URL(page.url()).pathname.split("/").at(-1);
  for (const name of ["Get started", "Later"]) await page.getByRole("button", { name, exact: true }).click();
  for (const name of ["Settings", "Updates"]) await page.getByRole("button", { name, exact: true }).click();
  const before = stamp();
  await page.getByText(before.slice(0, 10), { exact: false }).first().waitFor();
  await page.getByRole("button", { name: "Check for updates" }).click();
  const offer = await page.getByText(/^Update available · [0-9a-f]{10}$/).textContent({ timeout: 60_000 }), target = offer.slice(-10);
  assert.notEqual(target, before.slice(0, 10));
  t.diagnostic(`Update offered: ${before.slice(0, 10)} → ${target}`);
  const install = page.getByRole("button", { name: "Update and restart" }), releases = process.env.OCTAVE_RELEASE_URL;
  if (releases?.startsWith("file:") && existsSync(join(home, "octave-release.json"))) {
    const folder = fileURLToPath(releases), archive = join(folder, readdirSync(folder).find(name => name.endsWith(".tar.gz")));
    renameSync(archive, `${archive}.absent`);
    try {
      await install.click();
      await page.getByRole("alert").getByText(/Could not reach the Octave releases/).waitFor();
      assert.deepEqual([child.exitCode, stamp()], [null, before], "un téléchargement impossible laisse la fenêtre ouverte et la version en place");
    } finally { renameSync(`${archive}.absent`, archive); }
    t.diagnostic("Failed download reported in the open window");
  }
  await install.click();
  assert.equal(await exited, 0, "la fenêtre se ferme d'elle-même");
  t.diagnostic("Window closed for the update");

  const deadline = Date.now() + MINUTES * 60_000;
  let status;
  while (Date.now() < deadline && !(status = await serviceStatus(readService(directory)).catch(() => undefined))?.windows) await sleep(500);
  if (status?.windows !== 1) t.diagnostic(`Not reopened: version ${stamp().slice(0, 10)}, lock ${existsSync(join(home, ".harness-state/octave-update.lock"))}, service ${status ? "running" : "absent"}, files ${readdirSync(home).join(" ")}`);
  assert.equal(status?.windows, 1, "l'app rouvre sa fenêtre");
  assert.equal(stamp().slice(0, 10), target, "la préparation de la nouvelle version a réussi");
  assert.ok(sameRelease(status.release, currentRelease(status.release.home)), "le service rouvert est celui de la nouvelle version");
  const runtime = join(home, "octave-runtime");
  if (existsSync(runtime) && process.platform !== "win32")
    assert.ok(execFileSync("ps", ["-o", "command=", "-p", String(status.pid)], { encoding: "utf8" }).includes(readFileSync(runtime, "utf8").trim()), "avec le Node de la nouvelle version");
  // Le fil d'avant revient, sans tour lancé.
  for (let i = 0; i < 60 && (status = await serviceStatus(readService(directory)))?.view !== id; i++) await sleep(500);
  assert.equal(status?.view, id);
  assert.ok(status.sessions.every(session => !session.running));
  assert.equal(existsSync(join(home, ".harness-state/octave-update.lock")), false);
  t.diagnostic("Reopened on the same thread with the new version");
});
