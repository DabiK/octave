// Empreinte de la version d'Octave : elle décide si la fenêtre propose de remplacer le service après une mise à jour.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { HOME, currentRelease, sameRelease } from "../gui/server/release.ts";

test("l'empreinte change avec le code chargé et la page construite, pas avec ce que le service ne lit pas", t => {
  const home = mkdtempSync(join(tmpdir(), "octave-version-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const write = (file: string, content: string) => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), content); };
  for (const file of ["src/cli.ts", "src/engine/hub.ts", "python/rlm/repl.py", "gui/server/service.ts", "gui/dist/index.html", "package-lock.json"]) write(file, "1");
  const first = currentRelease(home);
  assert.ok(sameRelease(first, currentRelease(home)));
  for (const file of ["src/.DS_Store", "python/rlm/__pycache__/repl.pyc", "docs/guide.md", "tests/x.test.ts", ".env.local"]) write(file, "2");
  assert.ok(sameRelease(first, currentRelease(home)), "ni fichiers cachés, ni caches, ni documentation");
  for (const file of ["src/engine/hub.ts", "python/rlm/repl.py", "gui/server/service.ts", "gui/dist/index.html", "package-lock.json"]) {
    write(file, "2");
    assert.equal(sameRelease(first, currentRelease(home)), false, file);
    write(file, "1");
  }
  write("src/nouveau.ts", "");
  assert.equal(sameRelease(first, currentRelease(home)), false, "fichier ajouté");
  assert.equal(sameRelease(first, { ...first, home: "/autre" }), false, "autre dépôt");
});

test("l'empreinte de ce dépôt couvre ses vrais fichiers", () => {
  const { home, fingerprint } = currentRelease();
  assert.equal(home, HOME);
  assert.notEqual(fingerprint, currentRelease(join(HOME, "docs")).fingerprint, "un dossier sans code donne l'empreinte vide");
});
