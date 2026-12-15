import assert from "node:assert/strict";
import test from "node:test";
import { parseInline, parseMarkdown } from "../gui/src/markdown.ts";
import type { Block, Inline } from "../gui/src/markdown.ts";

/** Texte d'un arbre en ligne, avec ses balises, pour des comparaisons lisibles. */
function show(nodes: Inline[]): string {
  return nodes.map(node => node.type === "text" ? node.text : node.type === "break" ? "⏎" : node.type === "code" ? `\`${node.text}\``
    : node.type === "link" ? `[${show(node.children)}](${node.href})` : `<${node.type}>${show(node.children)}</${node.type}>`).join("");
}

test("le fil met en forme le Markdown d'une réponse sans exécuter de HTML", () => {
  const tree = parseMarkdown([
    "## Résultat **final**", "",
    "Le test `parse()` passe *enfin*.", "Deuxième ligne avec snake_case_name et a_b_c.", "",
    "- un", "- deux", "  - imbriqué **gras**", "- trois", "",
    "3. trois", "4. quatre", "",
    "> une citation", "> sur deux lignes", "",
    "| Fichier | Lignes |", "| :-- | --: |", "| a.ts | 12 |", "| b\\|c | 3 |", "",
    "```python", "print('<b>')", "```", "",
    "---",
    "<script>alert(1)</script> [doc](https://octave.test/doc) [piège](javascript:alert(1)) <mailto:a@b.test> https://octave.test/x.",
  ].join("\n"));
  assert.deepEqual(tree.map(block => block.type), ["heading", "paragraph", "list", "list", "quote", "table", "code", "rule", "paragraph"]);
  const [heading, paragraph, bullets, numbers, quote, table, code, , html] = tree as [Extract<Block, { type: "heading" }>, Extract<Block, { type: "paragraph" }>,
    Extract<Block, { type: "list" }>, Extract<Block, { type: "list" }>, Extract<Block, { type: "quote" }>, Extract<Block, { type: "table" }>, Extract<Block, { type: "code" }>, Block, Extract<Block, { type: "paragraph" }>];
  assert.equal(heading.level, 2);
  assert.equal(show(heading.children), "Résultat <strong>final</strong>");
  assert.equal(show(paragraph.children), "Le test `parse()` passe <em>enfin</em>.⏎Deuxième ligne avec snake_case_name et a_b_c.");
  assert.equal(bullets.items.length, 3);
  const nested = bullets.items[1]![1] as Extract<Block, { type: "list" }>;
  assert.equal(nested.type, "list");
  assert.equal(show((nested.items[0]![0] as Extract<Block, { type: "paragraph" }>).children), "imbriqué <strong>gras</strong>");
  assert.deepEqual([numbers.ordered, numbers.start, numbers.items.length], [true, 3, 2]);
  assert.equal(show((quote.children[0] as Extract<Block, { type: "paragraph" }>).children), "une citation⏎sur deux lignes");
  assert.deepEqual(table.align, ["left", "right"]);
  assert.deepEqual(table.rows.map(row => row.map(show)), [["a.ts", "12"], ["b|c", "3"]]);
  assert.deepEqual([code.lang, code.text], ["python", "print('<b>')"]);
  assert.equal(show(html.children),
    "<script>alert(1)</script> [doc](https://octave.test/doc) piège [a@b.test](mailto:a@b.test) [https://octave.test/x](https://octave.test/x).",
    "le HTML reste du texte ; un lien javascript: perd son adresse");
});

test("le fil garde lisible une réponse coupée en plein flux", () => {
  const tree = parseMarkdown("Voici **le début\n\n```ts\nconst x = 1;");
  assert.deepEqual(tree.map(block => block.type), ["paragraph", "code"]);
  assert.equal(show((tree[0] as Extract<Block, { type: "paragraph" }>).children), "Voici **le début");
  assert.deepEqual(tree[1], { type: "code", lang: "ts", text: "const x = 1;" });
  assert.equal(show(parseInline("un `code non fermé")), "un `code non fermé");
  assert.equal(show(parseInline("\\*pas d'italique\\*")), "*pas d'italique*");
});
