import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startGuiServer } from "../gui/server/static.ts";

const read = (path: string) => readFileSync(new URL(`../gui/${path}`, import.meta.url));
const text = (path: string) => read(path).toString("utf8");

// Signature PNG, puis largeur, hauteur et type de couleur du bloc IHDR (4 et 6 portent un canal alpha).
function png(bytes: Buffer) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(bytes.subarray(12, 16).toString("latin1"), "IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: [4, 6].includes(bytes[25]!) };
}

test("le logo d'Octave accompagne son nom et suit le thème", async t => {
  // Le symbole est carré, transparent, et assez léger pour que Vite l'inclue dans la feuille de style.
  const mark = read("src/assets/octave-mark.png");
  const { width, height, alpha } = png(mark);
  assert.equal(width, height);
  assert.ok(alpha, "fond transparent");
  assert.ok(mark.length < 4096, "inclus en data: sous la limite de Vite");

  // Posé en masque devant le nom, il prend la couleur du texte du thème, claire ou sombre.
  const styles = text("src/styles.css");
  const before = /\.brand::before, \.brand-small::before \{([^}]*)\}/.exec(styles)?.[1];
  assert.ok(before, "symbole devant le nom");
  assert.match(before, /background: currentColor/);
  assert.match(before, /mask: url\("\.\/assets\/octave-mark\.png"\)/);
  // En contraste forcé, le navigateur remplacerait son fond par celui de la page : le symbole sort de cet ajustement.
  // Hors ajustement, currentColor y garderait la couleur du texte du thème : il prend celle que le système impose au texte.
  assert.match(before, /forced-color-adjust: none/);
  assert.match(styles, /@media \(forced-colors: active\) \{ \.brand::before, \.brand-small::before \{ background: CanvasText; \} \}/);
  // Barre latérale, page d'accès et premier lancement portent le nom avec ces classes.
  assert.match(text("src/components/layout/Sidebar.tsx"), /<div class="brand">.*Octave/);
  assert.match(text("src/main.tsx"), /<div class="brand">Octave<\/div>/);
  for (const page of ["onboarding/Welcome", "onboarding/WizardStep", "introduction/Introduction"])
    assert.match(text(`src/pages/${page}.tsx`), /<span class="brand-small">Octave<\/span>/);

  // L'onglet montre l'icône, que le lanceur sert en PNG.
  const icon = /<link rel="icon" type="image\/png" href="\/src\/(assets\/[\w-]+\.png)">/.exec(text("index.html"))?.[1];
  assert.ok(icon, "icône déclarée");
  const bytes = read(`src/${icon}`);
  assert.ok(png(bytes).alpha);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-marque-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Octave</title>");
  writeFileSync(join(root, "assets", "octave-icon.png"), bytes);
  const server = await startGuiServer({ root, engine: () => undefined });
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.port}/assets/octave-icon.png`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
});
