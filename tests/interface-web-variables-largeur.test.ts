import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DETAIL_WIDTH, createDetailWidth, detailKey, readDetailWidth } from "../gui/src/preferences/detail-width.ts";

const PROPERTY = "--variables-detail-width";
const KEY = "octave:variables-detail-width";

test("le détail des variables s'élargit vers la gauche et garde sa largeur", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
  const style = new Map<string, string>();
  const root = { style: { setProperty: (name: string, value: string) => { style.set(name, value); }, removeProperty: (name: string) => { style.delete(name); } } };
  const width = createDetailWidth(root, storage);
  let seen = 0;
  width.subscribe(() => { seen++; });

  // Sans choix, la feuille de style garde la largeur d'origine : 420 px, ou 40 % d'une zone étroite, jamais sous 280 px.
  assert.equal(style.has(PROPERTY), false);
  assert.deepEqual([width.get(1600), width.get(800), width.get(620), width.max(1600)], [420, 320, DETAIL_WIDTH.min, 1280]);

  // Un appui sans glissement horizontal ne fige pas la largeur d'origine, qui suit encore la zone.
  width.begin(500, 800);
  width.move(500);
  width.end();
  assert.deepEqual([style.has(PROPERTY), saved.size, seen, width.get(1600)], [false, 0, 0, 420]);
  // Dans une zone étroite, la flèche droite ne peut pas élargir le détail.
  width.set(detailKey("ArrowRight", width.get(620))!, 620);
  assert.equal(width.get(620), DETAIL_WIDTH.min);
  width.reset();
  seen = 0;

  // Glissement : la poignée est sur le bord gauche, le détail s'élargit quand elle part à gauche. Rien n'est gardé avant le relâchement.
  width.begin(1000, 1600);
  width.move(699.6);
  assert.deepEqual([width.get(1600), style.get(PROPERTY), saved.size, seen], [720, "720px", 0, 1]);
  width.end();
  assert.equal(readDetailWidth(storage), 720, "gardée pour la prochaine ouverture");
  assert.equal(createDetailWidth(root, storage).get(1600), 720);

  // Bornes : jamais sous 280 px, et la liste garde au moins 320 px de la zone.
  width.begin(700, 1600);
  width.move(5000);
  assert.equal(width.get(1600), DETAIL_WIDTH.min);
  width.move(-5000);
  assert.equal(width.get(1600), 1280);
  width.end();
  assert.equal(readDetailWidth(storage), 1280);

  // Zone plus étroite (fenêtre ou barre latérale élargie) : l'affichage se réduit, le choix reste.
  assert.deepEqual([width.get(1000), width.max(1000), readDetailWidth(storage)], [680, 680, 1280]);
  width.begin(500, 1000);
  width.end();
  assert.equal(readDetailWidth(storage), 1280, "un clic sans glisser n'enregistre rien");
  width.begin(500, 1000);
  width.move(520);
  width.end();
  assert.deepEqual([width.get(1000), readDetailWidth(storage)], [660, 660], "le glissement part de la largeur affichée");
  assert.deepEqual([width.get(500), width.max(500)], [DETAIL_WIDTH.min, DETAIL_WIDTH.min], "jamais sous le minimum, même dans une zone minuscule");
  width.move(0);
  assert.equal(width.get(1000), 660, "sans glissement en cours, le pointeur ne fait rien");

  // Clavier : la flèche gauche élargit, la droite resserre, Début et Fin vont aux bornes, les autres touches ne font rien.
  assert.equal(detailKey("ArrowLeft", 420), 444);
  assert.equal(detailKey("ArrowRight", 420), 396);
  assert.equal(detailKey("Home", 600), DETAIL_WIDTH.min);
  assert.equal(detailKey("End", 600), DETAIL_WIDTH.max);
  assert.equal(detailKey("Enter", 600), undefined);
  width.set(detailKey("ArrowRight", width.get(1000))!, 1000);
  assert.deepEqual([width.get(1000), readDetailWidth(storage)], [636, 636], "une touche règle et garde la largeur");
  width.set(detailKey("End", width.get(1000))!, 1000);
  assert.deepEqual([width.get(1000), readDetailWidth(storage)], [680, 680], "Fin s'arrête où la liste garde sa place");

  // Double-clic : retour à la largeur d'origine, choix effacé.
  const before = seen;
  width.reset();
  assert.deepEqual([style.has(PROPERTY), saved.has(KEY), width.get(1600), seen], [false, false, 420, before + 1]);

  // Valeurs enregistrées illisibles ou stockage refusé : largeur d'origine.
  for (const value of ["large", "", "0x"]) {
    saved.set(KEY, value);
    assert.equal(readDetailWidth(storage), undefined, value);
  }
  saved.set(KEY, "9000");
  assert.equal(readDetailWidth(storage), DETAIL_WIDTH.max);
  saved.set(KEY, "10");
  assert.equal(readDetailWidth(storage), DETAIL_WIDTH.min);
  const refused = { getItem() { throw new Error("refusé"); }, setItem() { throw new Error("refusé"); }, removeItem() { throw new Error("refusé"); } };
  const page = createDetailWidth(root, refused);
  assert.equal(page.get(1600), 420);
  page.set(500, 1600);
  assert.equal(page.get(1600), 500, "sans stockage, le choix vaut pour cette page");
  page.reset();
  assert.equal(createDetailWidth(root, undefined).get(1600), 420);

  // La feuille de style applique les mêmes bornes que le calcul, sans dépendre de l'ordre des panneaux, et cache la poignée dans le panneau étroit.
  const css = readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.cell-detail\.side \{[^}]*flex: 0 0 min\(var\(--variables-detail-width, max\(280px, min\(420px, 40%\)\)\), max\(280px, 100% - 320px\)\)/);
  const narrow = /@container tools \(max-width: 519px\) \{([\s\S]*?)\n\}/.exec(css)?.[1];
  assert.ok(narrow, "la largeur du panneau, pas celle de la fenêtre, détermine la disposition");
  assert.match(narrow, /\.cell-detail\.side \{ flex: 1; \}\s*\.detail-resizer \{ display: none; \}/);
  assert.doesNotMatch(css, /\.cell-list\.wide \+ \.cell-detail/, "la poignée s'intercale entre la liste et le détail");
  // La vue Variables pose la poignée entre la liste et le détail.
  const view = readFileSync(new URL("../gui/src/pages/session/Variables.tsx", import.meta.url), "utf8");
  assert.match(view, /<\/section>\s*\{detailWidth && <DetailResizer control=\{detailWidth\} \/>\}\s*<section class="cell-detail side"/);
});
