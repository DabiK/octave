import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("../scripts/run-tests.ts", import.meta.url));

test("le lanceur démarre les plus gros fichiers d'abord et échoue avec le moindre fichier", { timeout: 30000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "run-tests-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (name: string, body: string, padding = 0) => writeFileSync(join(root, `${name}.test.mjs`), `import test from "node:test"; ${body}\n//${"x".repeat(padding)}`);
  const launch = (pattern: string) => {
    // Avec cette variable, Node se croirait dans un fichier de tests et n'en lancerait aucun.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    return spawnSync(process.execPath, [runner, pattern], { cwd: root, env, encoding: "utf8" });
  };
  file("a", `test("petit", () => {});`);
  file("b", `test("gros", () => {});`, 2000);
  file("c", `test("moyen", () => {});`, 1000);
  const green = launch("*.test.mjs");
  assert.equal(green.status, 0, green.stderr);
  // Le rapport suit l'ordre de départ des fichiers.
  assert.deepEqual([...green.stdout.matchAll(/^✔ (\S+)/gm)].map(match => match[1]), ["gros", "moyen", "petit"]);
  assert.match(green.stdout, /^ℹ pass 3\nℹ fail 0$/m);

  file("rouge", `test("rouge", () => { throw new Error("échec"); });`);
  assert.equal(launch("*.test.mjs").status, 1);
  file("mort", `test("mort", () => process.kill(process.pid, "SIGKILL"));`);
  assert.equal(launch("mort.test.mjs").status, 1);
  assert.equal(launch("absent*.test.mjs").status, 1);
});
