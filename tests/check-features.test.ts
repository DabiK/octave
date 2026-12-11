import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingScenarios, scenarios } from "../scripts/check-features.ts";

function fixture(t: test.TestContext, testBody: string) {
  const root = mkdtempSync(join(tmpdir(), "check-features-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "features")); mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "features", "demo.feature"), "# language: fr\nFonctionnalité: démo\n\n  Scénario: la remise arrive\n    Alors elle arrive\n");
  writeFileSync(join(root, "tests", "demo.test.ts"), testBody);
  return root;
}

test("un scénario sans test est signalé", t => {
  const root = fixture(t, 'test("autre chose", () => {});\n');
  assert.deepEqual(scenarios(join(root, "features")), [{ file: "demo.feature", title: "la remise arrive" }]);
  assert.deepEqual(missingScenarios(join(root, "features"), join(root, "tests")), [{ file: "demo.feature", title: "la remise arrive" }]);
});

test("un scénario relié à un test passe la vérification", t => {
  const root = fixture(t, 'test("la remise arrive", () => {});\n');
  assert.deepEqual(missingScenarios(join(root, "features"), join(root, "tests")), []);
});
