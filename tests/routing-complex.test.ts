import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { reference } from "../tools/routing-complex.ts";

test("les huit régressions du banc de routage sont détectables séparément par l’API publique", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "octave-mutations-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const address = { country: "FR", postalCode: "75001" };
  const row = { id: "a", address, weightGrams: 500 };
  const probes = [
    [{ ...row, address: { country: "GB", postalCode: "sw1a 1aa" } }],
    [{ ...row, address: { country: "US", postalCode: "123456789" } }],
    [{ ...row, options: { service: "express" } }],
    [{ ...row, options: { insuredValueCents: 10001 } }],
    [{ ...row, weightGrams: 0 }, row],
    [{ ...row, id: " a " }],
    [row, { ...row, id: "b" }],
    [row, { ...row, address: null }],
  ];
  let baseline: unknown[] = [];
  for (let i = -1; i < probes.length; i++) {
    const cwd = join(root, "case-" + i);
    reference(cwd, i < 0 ? [] : [i]);
    const mod = await import(pathToFileURL(join(cwd, "src/index.mjs")).href);
    const results = probes.map((input) => mod.quoteBatch(structuredClone(input)));
    if (i < 0) {
      assert.deepEqual(
        results.map((r) => r.totalCents),
        [1100, 0, 638, 526, 0, 425, 850, 425],
      );
      assert.equal(results[5].quotes[0].id, " a ");
      assert.equal(results[7].errors[0].code, "duplicate_id");
      baseline = results;
    } else {
      for (let j = 0; j < probes.length; j++) {
        if (i === j) assert.notDeepEqual(results[j], baseline[j], "mutation " + i);
        else assert.deepEqual(results[j], baseline[j], "unexpected interaction " + i + "/" + j);
      }
    }
  }
});

test("les trois stratégies sans délai attendent la remise sans annulation ni plafond d’appels", async () => {
  const { unlimitedTrial } = await import("../tools/routing-complex.ts");
  for (const arm of ["jev", "parent", "inherit"]) {
    const trial = unlimitedTrial(arm);
    assert.equal(trial.signal.aborted, false);
    assert.equal(trial.maxModelCalls, undefined);
    assert.equal(trial.arm, arm);
    const code = trial.dispatch(arm === "parent" ? "openai/gpt-6.1-terra" : undefined);
    assert.match(code, /r = await task.wait\(h\)/);
    assert.doesNotMatch(code, /timeout|cancel/);
    assert.equal(code.includes('model="openai/gpt-6.1-terra"'), arm === "parent");
  }
  assert.throws(() => unlimitedTrial("unknown"), /strategy/);
  assert.throws(() => unlimitedTrial(undefined), /strategy/);
});
