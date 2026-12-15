import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTheme, readTheme } from "../gui/src/theme.ts";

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
});
