import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SIDEBAR_WIDTH, clampSidebarWidth, createSidebarWidth, readSidebarWidth, sidebarKey } from "../gui/src/preferences/sidebar-width.ts";

test("la barre latérale se redimensionne et garde sa largeur", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
  const style = new Map<string, string>();
  const root = { style: { setProperty: (name: string, value: string) => { style.set(name, value); } } };
  let viewport = 1440;
  const width = createSidebarWidth(root, storage, () => viewport);
  assert.deepEqual([width.get(), width.max(), style.get("--sidebar-width")], [264, SIDEBAR_WIDTH.max, "264px"], "largeur d'origine sans choix enregistré");
  let seen = 0;
  width.subscribe(value => { seen = value; });

  // Glissement : la barre suit le pointeur, puis la largeur n'est gardée qu'au relâchement.
  width.begin(264);
  width.move(330.4);
  assert.deepEqual([width.get(), style.get("--sidebar-width"), saved.size, seen], [330, "330px", 0, 330]);
  width.end();
  assert.equal(readSidebarWidth(storage), 330, "gardée pour la prochaine ouverture");
  assert.equal(createSidebarWidth(root, storage, () => viewport).get(), 330);

  // Bornes : ni trop étroite, ni trop large.
  width.begin(330);
  width.move(-1000);
  assert.equal(width.get(), SIDEBAR_WIDTH.min);
  width.move(5000);
  assert.equal(width.get(), SIDEBAR_WIDTH.max);
  width.end();
  assert.equal(readSidebarWidth(storage), SIDEBAR_WIDTH.max);

  // Fenêtre étroite : le fil garde 480 px, la largeur choisie reste et revient quand la fenêtre s'élargit.
  viewport = 900;
  width.refit();
  assert.deepEqual([width.get(), width.max(), seen, readSidebarWidth(storage)], [420, 420, 420, 480]);
  width.begin(420);
  width.end();
  assert.equal(readSidebarWidth(storage), 480, "un clic sans glisser n'enregistre rien");
  viewport = 1440;
  width.refit();
  assert.deepEqual([width.get(), width.max(), seen], [480, 480, 480]);
  viewport = 900;
  width.begin(420);
  width.move(400);
  width.end();
  assert.deepEqual([width.get(), readSidebarWidth(storage)], [400, 400], "le glissement part de la largeur affichée");
  viewport = 500;
  assert.deepEqual([clampSidebarWidth(400, viewport), width.max()], [SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.min], "jamais sous le minimum, même dans une fenêtre minuscule");
  viewport = 1440;
  width.move(1000);
  assert.equal(width.get(), 400, "sans glissement en cours, le pointeur ne fait rien");

  // Clavier : les flèches avancent par pas, Début et Fin vont aux bornes, les autres touches ne font rien.
  assert.equal(sidebarKey("ArrowRight", 264), 280);
  assert.equal(sidebarKey("ArrowLeft", 264), 248);
  assert.equal(sidebarKey("Home", 300), SIDEBAR_WIDTH.min);
  assert.equal(sidebarKey("End", 300), SIDEBAR_WIDTH.max);
  assert.equal(sidebarKey("Enter", 300), undefined);
  width.set(sidebarKey("ArrowRight", width.get())!);
  assert.deepEqual([width.get(), readSidebarWidth(storage)], [416, 416], "une touche règle et garde la largeur");

  // Double-clic : retour à la largeur d'origine, choix effacé.
  width.reset();
  assert.deepEqual([width.get(), style.get("--sidebar-width"), saved.has("octave:sidebar-width"), seen], [264, "264px", false, 264]);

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
  assert.match(/@media \(max-width: 860px\) \{([^}]*\}){1,8}/.exec(css)![0], /\.sidebar-frame, \.sidebar-resizer \{ display: none; \}/);
});
