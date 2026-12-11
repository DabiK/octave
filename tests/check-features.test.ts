import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkScenarios, scenarios } from "../scripts/check-features.ts";

const FEATURE = "# language: fr\nFonctionnalité: démo\n\n  Scénario: la remise arrive\n    Alors elle arrive\n";

function fixture(t: test.TestContext, testBody: string, feature: string | null = FEATURE) {
  const root = mkdtempSync(join(tmpdir(), "check-features-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "features")); mkdirSync(join(root, "tests"));
  if (feature !== null) writeFileSync(join(root, "features", "demo.feature"), feature);
  writeFileSync(join(root, "tests", "demo.test.ts"), testBody);
  return { features: join(root, "features"), tests: join(root, "tests"), root };
}

test("un scénario sans test est signalé", t => {
  const dirs = fixture(t, 'test("autre chose", () => {});\n');
  assert.deepEqual(scenarios(dirs.features), [{ file: "demo.feature", title: "la remise arrive" }]);
  assert.deepEqual(checkScenarios(dirs.features, dirs.tests).missing, [{ file: "demo.feature", title: "la remise arrive" }]);
});

test("un scénario relié à un test passe la vérification", t => {
  const dirs = fixture(t, "test('la remise arrive', () => {});\n");
  assert.deepEqual(checkScenarios(dirs.features, dirs.tests).missing, []);
  const accent = "Fonctionnalité: x\n  Scénario: déjà livré\n";
  const decomposed = fixture(t, `test("${"déjà livré".normalize("NFD")}", () => {});\n`, accent.normalize("NFC"));
  assert.deepEqual(checkScenarios(decomposed.features, decomposed.tests).missing, []);
});

test("un titre en commentaire, ignoré ou plus long ne relie pas le scénario", t => {
  for (const body of ['// test("la remise arrive")\n', 'test.skip("la remise arrive", () => {});\n', 'test.todo("la remise arrive");\n',
    'test("la remise arrive vite", () => {});\n', '/* test("la remise arrive", () => {}); */\n']) {
    const dirs = fixture(t, body);
    assert.equal(checkScenarios(dirs.features, dirs.tests).missing.length, 1, body);
  }
  const quoted = fixture(t, "test('l\\'arrivée', () => {});\n", "Fonctionnalité: x\n  Scénario: l'arrivée\n");
  assert.deepEqual(checkScenarios(quoted.features, quoted.tests).missing, []);
});

test("un dossier sans scénario fait échouer la vérification", t => {
  const empty = fixture(t, "", null);
  assert.throws(() => checkScenarios(empty.features, empty.tests), /Aucun scénario/);
  assert.throws(() => checkScenarios(join(empty.root, "absent"), empty.tests));
  const docstring = fixture(t, "", 'Fonctionnalité: x\n  """\n  Scénario: dans un docstring\n  """\n');
  assert.throws(() => checkScenarios(docstring.features, docstring.tests), /Aucun scénario/);
});

test("un scénario en double est signalé", t => {
  const dirs = fixture(t, 'test("la remise arrive", () => {});\n', FEATURE + "\n  scénario: la remise arrive\n");
  assert.deepEqual(checkScenarios(dirs.features, dirs.tests).duplicates, [{ file: "demo.feature", title: "la remise arrive" }]);
});
