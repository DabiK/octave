import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTheme, readTheme, systemMedia } from "../gui/src/preferences/theme.ts";

test("la page suit le thème du système puis garde le thème choisi", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
  const listeners = new Set<() => void>();
  const media = { matches: false, addEventListener: (_: "change", listener: () => void) => { listeners.add(listener); }, removeEventListener: () => {} };
  const root = { dataset: {} as Record<string, string | undefined>, style: { colorScheme: "" } };
  const theme = createTheme(root, storage, media);
  assert.equal(theme.get(), "system");
  assert.equal(root.dataset.theme, "dark");
  media.matches = true;
  for (const listener of listeners) listener();
  assert.deepEqual([root.dataset.theme, root.style.colorScheme], ["light", "light"]);
  theme.set("dark");
  assert.equal(root.dataset.theme, "dark");
  for (const listener of listeners) listener();
  assert.equal(root.dataset.theme, "dark", "le choix l'emporte sur le système");
  assert.equal(readTheme(storage), "dark", "gardé pour la prochaine ouverture");
  saved.set("octave:theme", "violet");
  assert.equal(readTheme(storage), "system", "une valeur inconnue revient au système");
  assert.equal(readTheme({ getItem() { throw new Error("refusé"); }, setItem() {} }), "system");
  // Chaque couleur du thème sombre a sa valeur claire.
  const css = readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8");
  const names = (block: string) => [...block.matchAll(/(--[a-z-]+):\s*#/g)].map(match => match[1]).sort();
  const dark = /:root \{([^}]*)\}/.exec(css)![1]!, light = /:root\[data-theme="light"\] \{([^}]*)\}/.exec(css)![1]!;
  assert.deepEqual(names(light), names(dark));
  // Avant le script, la feuille suit le système avec les mêmes valeurs claires.
  const early = /@media \(prefers-color-scheme: light\) \{\s*:root:not\(\[data-theme="dark"\]\) \{([^}]*)\}/.exec(css)?.[1];
  const values = (block: string) => [...block.matchAll(/(--[a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(match => `${match[1]}=${match[2]}`).sort();
  assert.ok(early, "repli clair avant le script");
  assert.deepEqual(values(early), values(light));
  // Le texte discret reste lisible en clair : au moins 4,5:1 sur les fonds de page, 4:1 sur les éléments surélevés.
  const color = (name: string) => new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(light)![1]!;
  const luminance = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const ratio = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
  for (const text of ["--faint", "--muted", "--text"]) for (const ground of ["--bg", "--panel", "--raised"])
    assert.ok(ratio(color(text), color(ground)) >= (ground === "--raised" ? 4 : 4.5), `${text} sur ${ground}`);
  assert.ok(ratio(color("--off"), color("--bg")) >= 2.3, "pastilles au repos visibles");
  // Sans matchMedia, ou avec un ancien navigateur, la page démarre quand même.
  assert.equal(systemMedia({}), undefined);
  assert.equal(systemMedia({ matchMedia: () => ({ matches: true, addListener() {} }) }), undefined);
  assert.equal(systemMedia({ matchMedia: () => { throw new Error("refusé"); } }), undefined);
});
