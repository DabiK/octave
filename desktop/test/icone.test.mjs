// Icône de l'app : le jeu macOS généré par icon/make-icon.mjs, et l'app empaquetée qui le porte à la place de celui d'Electron.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// sips, iconutil et PlistBuddy sont des outils de macOS.
const macOS = { skip: process.platform !== "darwin" && "outils de macOS" };
const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const icns = join(desktop, "icon", "octave.icns"), png = join(desktop, "icon", "octave.png");

const dimensions = path => {
  const out = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", "-g", "hasAlpha", path], { encoding: "utf8" });
  return { width: Number(/pixelWidth: (\d+)/.exec(out)?.[1]), height: Number(/pixelHeight: (\d+)/.exec(out)?.[1]), alpha: /hasAlpha: yes/.test(out) };
};

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), "octave-icone-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("l'icône d'Octave est un jeu macOS complet, de 16 à 1024 px", macOS, t => {
  assert.deepEqual(dimensions(png), { width: 1024, height: 1024, alpha: true });
  const iconset = join(temporary(t), "octave.iconset");
  execFileSync("iconutil", ["--convert", "iconset", icns, "--output", iconset]);
  const expected = [16, 32, 128, 256, 512].flatMap(size => [[`icon_${size}x${size}.png`, size], [`icon_${size}x${size}@2x.png`, size * 2]]);
  assert.deepEqual(readdirSync(iconset).sort(), expected.map(([name]) => name).sort());
  for (const [name, size] of expected) assert.deepEqual(dimensions(join(iconset, name)), { width: size, height: size, alpha: true }, name);
});

test("l'app empaquetée porte l'icône d'Octave et n'emporte que son code, sans réseau", { ...macOS, timeout: 120_000 }, t => {
  const out = temporary(t);
  // Réseau coupé pour l'empaquetage : Electron vient du cache, ses sommes de contrôle du paquet installé.
  const offline = join(temporary(t), "hors-ligne.mjs");
  writeFileSync(offline, "globalThis.fetch = async url => { throw new Error(`Réseau interdit pendant l'essai : ${url}`); };\n");
  execFileSync(process.execPath, ["--import", pathToFileURL(offline).href, join(desktop, "package.mjs"), "--out", out], { stdio: ["ignore", "ignore", "pipe"] });
  const app = join(out, `Octave-darwin-${process.arch}`, "Octave.app", "Contents");
  const icon = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIconFile", join(app, "Info.plist")], { encoding: "utf8" }).trim();
  assert.ok(readFileSync(join(app, "Resources", icon)).equals(readFileSync(icns)), "l'icône du paquet est celle d'Octave, pas celle d'Electron");
  const copied = join(app, "Resources", "app");
  for (const file of ["main.mjs", "rules.mjs", "package.json", "icon/octave.png"]) assert.ok(existsSync(join(copied, file)), file);
  for (const file of ["start.mjs", "package.mjs", "state.mjs", "state.d.mts", "rules.d.mts", "test", "out", "icon/make-icon.mjs", "icon/octave.icns"])
    assert.equal(existsSync(join(copied, file)), false, file);
});
