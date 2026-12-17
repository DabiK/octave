import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SIDEBAR_WIDTH, clampSidebarWidth, createSidebarWidth, readSidebarWidth, sidebarKey } from "../gui/src/sidebar-width.ts";

test("la barre latérale se redimensionne et garde sa largeur", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
  const style = new Map<string, string>();
  const root = { style: { setProperty: (name: string, value: string) => { style.set(name, value); } } };
  let viewport = 1440;
  const width = createSidebarWidth(root, storage, () => viewport);
  assert.deepEqual([width.get(), style.get("--sidebar-width")], [264, "264px"], "largeur d'origine sans choix enregistré");
  const seen: number[] = [];
  width.subscribe(value => seen.push(value));

  // Glissement : la largeur suit le pointeur, puis n'est enregistrée qu'au relâchement.
  width.preview(330.4);
  assert.deepEqual([width.get(), style.get("--sidebar-width"), saved.size], [330, "330px", 0]);
  width.set(width.get());
  assert.equal(readSidebarWidth(storage), 330, "gardée pour la prochaine ouverture");
  assert.equal(createSidebarWidth(root, storage, () => viewport).get(), 330);

  // Bornes : ni trop étroite, ni trop large, et le fil garde sa place dans une fenêtre étroite.
  width.preview(40);
  assert.equal(width.get(), SIDEBAR_WIDTH.min);
  width.preview(2000);
  assert.equal(width.get(), SIDEBAR_WIDTH.max);
  viewport = 800;
  width.preview(2000);
  assert.equal(width.get(), 320, "800 px de fenêtre : 480 px restent au fil");
  viewport = 500;
  assert.equal(clampSidebarWidth(400, viewport), SIDEBAR_WIDTH.min, "jamais sous le minimum, même dans une fenêtre minuscule");
  viewport = 1440;

  // Clavier : les flèches avancent par pas, Début et Fin vont aux bornes, les autres touches ne font rien.
  assert.equal(sidebarKey("ArrowRight", 264), 280);
  assert.equal(sidebarKey("ArrowLeft", 264), 248);
  assert.equal(sidebarKey("Home", 300), SIDEBAR_WIDTH.min);
  assert.equal(sidebarKey("End", 300), SIDEBAR_WIDTH.max);
  assert.equal(sidebarKey("Enter", 300), undefined);

  // Double-clic : retour à la largeur d'origine, choix effacé.
  width.set(400);
  width.reset();
  assert.deepEqual([width.get(), style.get("--sidebar-width"), saved.has("octave:sidebar-width")], [264, "264px", false]);
  assert.deepEqual(seen, [330, 330, 200, 480, 320, 400, 264], "la poignée suit chaque changement");

  // Valeurs enregistrées illisibles ou stockage refusé : largeur d'origine.
  saved.set("octave:sidebar-width", "large");
  assert.equal(readSidebarWidth(storage), 264);
  saved.set("octave:sidebar-width", "");
  assert.equal(readSidebarWidth(storage), 264);
  saved.set("octave:sidebar-width", "9000");
  assert.equal(readSidebarWidth(storage), SIDEBAR_WIDTH.max);
  const refused = { getItem() { throw new Error("refusé"); }, setItem() { throw new Error("refusé"); }, removeItem() { throw new Error("refusé"); } };
  const page = createSidebarWidth(root, refused, () => viewport);
  assert.equal(page.get(), 264);
  page.set(300);
  assert.equal(page.get(), 300, "sans stockage, le choix vaut pour cette page");
  assert.equal(createSidebarWidth(root, undefined, () => viewport).get(), 264);

  // La feuille de style lit la largeur, garde la place du fil si la fenêtre rétrécit, et cache la poignée avec la barre.
  const css = readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.sidebar \{[^}]*width: min\(var\(--sidebar-width, 264px\), max\(200px, 100vw - 480px\)\)/);
  assert.match(/@media \(max-width: 860px\) \{([^}]*\}){1,8}/.exec(css)![0], /\.sidebar, \.sidebar-resizer \{ display: none; \}/);
});
