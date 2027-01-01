import assert from "node:assert/strict";
import test from "node:test";
import { createModelAccess, thinkingPolicy } from "../src/models.ts";

for (const [id, name] of [["claude-opus-5-6", "Claude Opus 5.6"], ["claude-opus-5-5", "Claude Opus 5.5"], ["claude-sonnet-5-6", "Claude Sonnet 5.6"]] as const) {
  test(`${name} se choisit avec une clé Claude`, () => {
    const selector = `anthropic/${id}`;
    const access = createModelAccess({ ANTHROPIC_API_KEY: "cle-claude-d-essai-0123456789" });
    const model = access.resolve(selector);
    assert.deepEqual([model.provider, model.id, model.name], ["anthropic", id, name]);
    assert.ok(access.list({ configuredOnly: true }).includes(model), "le modèle est proposé dès que la clé est là");
    assert.equal(thinkingPolicy(model, "max").effectiveThinkingLevel, "max");
    assert.equal(thinkingPolicy(model).effectiveThinkingLevel, "medium");
    // Sans clé, c'est l'accès qui manque, pas le modèle.
    assert.throws(() => createModelAccess().resolve(selector), /ANTHROPIC_API_KEY is missing/);
  });
}
