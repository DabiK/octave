import assert from "node:assert/strict";
import test from "node:test";
import { MAX_HIGHLIGHT, highlightCode } from "../gui/src/highlight.ts";
import type { Token } from "../gui/src/highlight.ts";

const joined = (tokens: Token[]) => tokens.map(token => token.text).join("");
const kinds = (tokens: Token[], text: string) => tokens.filter(token => token.text === text).map(token => token.kind);

test("la coloration découpe le code en jetons qui redonnent le texte exact", () => {
  const python = "def total(prix):  # somme\n    return sum(prix) + 1 if prix else \"vide\"\n";
  const tokens = highlightCode("python", python)!;
  assert.equal(joined(tokens), python, "aucun caractère ajouté ni perdu");
  assert.deepEqual(kinds(tokens, "def"), ["hljs-keyword"]);
  assert.deepEqual(kinds(tokens, "# somme"), ["hljs-comment"]);
  assert.deepEqual(kinds(tokens, "1"), ["hljs-number"]);
  assert.deepEqual(kinds(tokens, "\"vide\""), ["hljs-string"]);
  // Les alias courants des modèles désignent le même langage.
  assert.deepEqual(highlightCode("py", python), tokens);
  const typescript = highlightCode("ts", "const x: number = `a${b}`;")!;
  assert.equal(joined(typescript), "const x: number = `a${b}`;");
  assert.deepEqual(kinds(typescript, "const"), ["hljs-keyword"]);
  // Une interpolation garde sa propre classe : le texte de la chaîne et celui du code ne se confondent pas.
  assert.ok(typescript.some(token => token.kind === "hljs-subst"));
});

test("la coloration laisse en texte brut un langage absent, inconnu ou un code trop long", () => {
  assert.equal(highlightCode("", "def f(): pass"), undefined);
  assert.equal(highlightCode("langage-inconnu", "def f(): pass"), undefined);
  assert.equal(highlightCode("python", "x = 1\n".repeat(MAX_HIGHLIGHT / 6 + 1)), undefined);
  // Un HTML dans le code reste du texte de jeton, jamais une balise.
  const html = highlightCode("html", "<script>alert(1)</script>")!;
  assert.equal(joined(html), "<script>alert(1)</script>");
  for (const hostile of ["\"".repeat(MAX_HIGHLIGHT), "'''".repeat(MAX_HIGHLIGHT / 3), "(".repeat(MAX_HIGHLIGHT), "/*".repeat(MAX_HIGHLIGHT / 2)]) {
    for (const lang of ["python", "typescript", "bash"]) {
      const started = performance.now();
      const tokens = highlightCode(lang, hostile);
      assert.ok(performance.now() - started < 1000, `${lang} trop lent sur ${hostile.slice(0, 4)}…`);
      if (tokens) assert.equal(joined(tokens), hostile);
    }
  }
});
