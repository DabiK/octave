import assert from "node:assert/strict";
import test from "node:test";
import { MAX_HIGHLIGHT, highlightCode } from "../gui/src/lib/highlight.ts";
import type { Token } from "../gui/src/lib/highlight.ts";
import { createHighlighter } from "../gui/src/lib/highlight-client.ts";
import type { HighlightWorker } from "../gui/src/lib/highlight-client.ts";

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

test("la coloration résiste aux imbrications profondes sans faire tomber la page", () => {
  // Chaque motif ouvre un niveau de plus dans l'arbre de highlight.js : des milliers de niveaux sous le plafond.
  for (const [lang, motif] of [["bash", "${"], ["shell", "${"], ["typescript", "`${"], ["javascript", "`${"], ["python", "f\"{"],
    ["rust", "/*"], ["swift", "/*"], ["ruby", "\"#{"], ["kotlin", "${\""], ["perl", "${\""]] as const) {
    const text = motif.repeat(Math.floor(MAX_HIGHLIGHT / motif.length));
    const tokens = highlightCode(lang, text);
    if (tokens) assert.equal(joined(tokens), text, `${lang} : texte exact`);
  }
});

/** Faux worker : répond tout de suite, sauf au texte « lent » qu'il ne finit jamais. */
function fakeWorkers() {
  const spawned: { posted: string[]; terminated: boolean }[] = [];
  const spawn = (): HighlightWorker => {
    const record = { posted: [] as string[], terminated: false };
    spawned.push(record);
    const worker: HighlightWorker = {
      onmessage: null,
      postMessage({ id, lang, text }) {
        record.posted.push(text);
        if (text !== "lent") queueMicrotask(() => worker.onmessage?.({ data: { id, tokens: [{ text, kind: `hljs-${lang}` }] } }));
      },
      terminate() { record.terminated = true; },
    };
    return worker;
  };
  return { spawned, spawn };
}
const settled = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("un bloc trop long à colorer reste brut et le worker est remplacé, sans bloquer la page", async () => {
  const { spawned, spawn } = fakeWorkers();
  const highlighter = createHighlighter(spawn, 30);
  const results: [string, Token[] | null][] = [];
  highlighter.request("python", "lent", tokens => results.push(["lent", tokens]));
  highlighter.request("python", "x = 1", tokens => results.push(["x = 1", tokens]));
  await settled(80);
  assert.deepEqual(results, [["lent", null], ["x = 1", [{ text: "x = 1", kind: "hljs-python" }]]]);
  assert.equal(spawned.length, 2, "le worker bloqué est remplacé");
  assert.equal(spawned[0]!.terminated, true);
  assert.deepEqual(spawned[1]!.posted, ["x = 1"]);
  // Le résultat est gardé : un nouveau rendu du même bloc ne redemande rien.
  assert.deepEqual(highlighter.cached("python", "x = 1"), [{ text: "x = 1", kind: "hljs-python" }]);
  assert.equal(highlighter.cached("python", "lent"), null);
});

test("une demande remplacée avant son envoi n'est jamais colorée, et sans worker le code reste brut", async () => {
  const { spawned, spawn } = fakeWorkers();
  const highlighter = createHighlighter(spawn, 30);
  const seen: string[] = [];
  highlighter.request("ts", "lent", () => seen.push("lent"));
  // Un bloc qui grandit pendant le flux : seule sa dernière version part au worker.
  const cancel = highlighter.request("ts", "const a", () => seen.push("const a"));
  cancel();
  highlighter.request("ts", "const ab", () => seen.push("const ab"));
  await settled(80);
  assert.deepEqual(seen, ["lent", "const ab"]);
  assert.deepEqual(spawned.flatMap(worker => worker.posted), ["lent", "const ab"]);
  const none = createHighlighter(() => undefined, 30);
  let plain: Token[] | null | undefined;
  none.request("python", "x = 1", tokens => { plain = tokens; });
  await settled(10);
  assert.equal(plain, null);
});

test("les versions successives d'un bloc en cours n'évincent pas du cache les blocs déjà colorés", async () => {
  const { spawn } = fakeWorkers();
  const highlighter = createHighlighter(spawn, 30);
  highlighter.request("python", "fini = True", () => {});
  await settled(5);
  assert.notEqual(highlighter.cached("python", "fini = True"), undefined);
  // Un bloc qui s'écrit : chaque version remplace la précédente, que plus personne n'attend.
  for (let length = 1; length <= 250; length++) {
    const cancel = highlighter.request("python", "x".repeat(length), () => {});
    cancel();
    await Promise.resolve();
  }
  await settled(5);
  assert.notEqual(highlighter.cached("python", "fini = True"), undefined, "le bloc affiché garde ses jetons");
});

test("un bloc relu à chaque rendu reste en cache pendant que le bloc en cours se colore version après version", async () => {
  const { spawn } = fakeWorkers();
  const highlighter = createHighlighter(spawn, 30);
  highlighter.request("python", "fini = True", () => {});
  await settled(5);
  // Chaque version du bloc en cours est encore attendue quand le worker répond ; le fil redessine aussi le bloc fini.
  for (let length = 1; length <= 250; length++) {
    await new Promise<void>(resolve => highlighter.request("python", "x".repeat(length), () => resolve()));
    assert.notEqual(highlighter.cached("python", "fini = True"), undefined, `bloc fini évincé à la version ${length}`);
  }
});
