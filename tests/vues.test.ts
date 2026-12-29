// Vues en composants (ui.view) : contrôle en Python, envoi par le chemin de ui.show, dessin du cadre. Aucun réseau, aucun modèle.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import vm from "node:vm";
import { WIDGET_FRAME_HTML } from "../gui/server/widget-frame.ts";
import { VIEW_CSS, viewTree } from "../gui/server/widget-view.ts";
import type { ViewNode, ViewState } from "../gui/server/widget-view.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import type { WidgetFrame } from "../src/widgets.ts";

const timeout = { timeout: 60000 };
const catalog = createModelAccess({ OPENAI_API_KEY: "test" });

async function open(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "octave-vues-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel"); } }, "openai/gpt-6.3-astra", undefined,
    { cwd, resourceDiscovery: "none", widgets: true });
  t.after(() => session.close());
  const frames: WidgetFrame[] = [];
  session.widgets!.connect(frame => frames.push(structuredClone(frame)));
  const run = async (code: string) => {
    const cell = await session.runtime.execute(code);
    assert.equal(cell.status, "ok", cell.error?.traceback.join(""));
    return cell.stdout;
  };
  return { frames, run };
}

const state = (over: Partial<ViewState> = {}): ViewState => ({ width: 680, tabs: {}, open: {}, auto: {}, picked: {}, tip: null, colors: new Map(), rows: {}, serial: 0, version: 0, ...over });
/** Tous les nœuds de l'arbre, dans l'ordre du document. */
const walk = (node: ViewNode): ViewNode[] => [node, ...(node.kids ?? []).flatMap(walk)];
const having = (tree: ViewNode, cls: string) => walk(tree).filter(node => String(node.attrs.class ?? "").split(" ").includes(cls));
const words = (node: ViewNode) => walk(node).flatMap(item => item.text ?? item.md ?? []).join(" ");
const near = (value: unknown, wanted: number) => assert.ok(Math.abs(Number(value) - wanted) < 0.01, `${value} ≠ ${wanted}`);
const style = (node: ViewNode, name: string) => new RegExp(`${name}:([^;]+)`).exec(String(node.attrs.style))?.[1];

const totals = [{ outil: "Octave", cout: 14.69, ok: 13 }, { outil: "Codex", cout: 18.63, ok: 14 }, { outil: "OpenCode", cout: 16.91, ok: 12 }];
const essais = [
  { tache: "opa", outil: "Octave", cout: 0.87, modele: "Sol", ratee: false }, { tache: "opa", outil: "Codex", cout: 1.19, modele: "Sol", ratee: false },
  { tache: "kea", outil: "Octave", cout: 0.68, modele: "Sol", ratee: false }, { tache: "kea", outil: "OpenCode", cout: 0.73, modele: "Sol", ratee: true },
  { tache: "opa", outil: "Codex", cout: 2.89, modele: "Astra", ratee: false },
];
const banc = { view: [
  { title: "Octave coûte {ecart} % de moins" },
  { cards: "totals", label: "outil", value: "cout", note: "{ok} réussites sur 16", unit: "$", digits: 2, color: "outil" },
  { bars: "totals", label: "outil", value: "cout", unit: "$", digits: 2, color: "outil", title: "Coût total" },
  { dots: "essais", label: "tache", value: "cout", color: "outil", hollow: "ratee", tabs: "modele", unit: "$" },
], data: { ecart: 21, totals, essais } };

const fichiers = [{ chemin: "src/session.ts", lignes: 600, zone: "src", par: "Ada", etat: "done", drapeau: null }, { chemin: "src/cli.ts", lignes: 200, zone: "src", par: "Ada", etat: "running", drapeau: null },
  { chemin: "gui/hub.ts", lignes: 200, zone: "gui", par: "Dan", etat: null, drapeau: "1" }];
const constats = [{ titre: "Une file vidée deux fois", texte: "Le second passage **journalise** une erreur.", code: "if (this.closing) return;", avis: null },
  { titre: "Un cas sans test", texte: "Rien ne le couvre.", code: null, avis: "Écarter" }];
const tri = { view: [{ columns: [
  [{ treemap: "fichiers", label: "chemin", value: "lignes", group: "zone", color: "par", state: "etat", badge: "drapeau", emit: "priorite" }],
  [{ list: "constats", label: "titre", choice: "avis", actions: ["Corriger", "Écarter"], emit: "avis", title: "À trier", children: [{ text: "{texte}" }, { code: "{code}" }] }, { button: "Lancer", emit: "lancer" }],
], widths: [2, 1] }], data: { fichiers, constats } };

test("ui.view part par ui.show, garde sa spec et n'envoie que des données à chaque mise à jour", timeout, async t => {
  const { frames, run } = await open(t);
  const out = await run(`import asyncio
rows = [{"outil": "Octave", "cout": 14.69}, {"outil": "Codex", "cout": 18.63}]
view = [{"title": "Octave coûte {ecart} % de moins"}, {"bars": "rows", "label": "outil", "value": "cout"}]
w = await ui.view(view, {"ecart": 21, "rows": rows}, pin=True, wake=["lancer"])
assert type(w).__name__ == "ViewWidget" and w.title == "Octave coûte 21 % de moins", w.title
assert (await ui.list())[0]["wake"] == ["lancer"]
rows[0]["cout"] = 12
assert await w.update({"rows": rows}) == 2
await asyncio.sleep(0.1)
assert await w.redraw([*view, {"cards": "rows", "label": "outil", "value": "cout"}]) == 3
await asyncio.sleep(0.1)
print(repr(w))`);
  assert.match(out, /await w\.update\(\{…\}\).*await w\.redraw\(spec\)/);
  const [first, ...rest] = frames;
  assert.ok(first?.op === "open" && first.widget.pinned);
  assert.match(first.widget.html, /octave\.view\(/);
  assert.ok(first.widget.html.length < 250, "le HTML envoyé ne fait que monter la vue");
  assert.deepEqual(Object.keys(first.widget.data as object), ["view", "data"]);
  const sent = rest.flatMap(frame => frame.op === "data" ? [frame.data as typeof banc] : []);
  assert.deepEqual(sent.map(item => [item.view.length, item.data.ecart, (item.data as unknown as { rows: { cout: number }[] }).rows[0]!.cout]), [[2, 21, 12], [3, 21, 12]],
    "update fusionne par clé, redraw garde les données");
});

test("Une vue fausse est refusée avant l'envoi, en nommant le composant, l'option et les colonnes possibles", timeout, async t => {
  const { frames, run } = await open(t);
  const titles = await run(`from harness_ui import check_view
rows = [{"outil": "Octave", "cout": 14.69, "etat": "fini"}]
data = {"rows": rows, "vide": [], "n": 3}
def one(component, needle, data=data):
    problems = check_view([component], data)
    assert any(needle in p for p in problems), (needle, problems)
one({"bar": "rows"}, "spec[0]: unknown component 'bar'. Expected title, text, code, cards")
one({"bar": "rows", "title": "Coût"}, "unknown component 'bar'")
one({"title": "Coût", "text": "détail"}, "title and text are separate components")
one({"bars": "rows", "dots": "rows"}, "bars and dots are separate components")
one({"bars": "lignes", "label": "outil", "value": "cout"}, "spec[0] bars: 'lignes' is not in data (keys: rows, vide, n)")
one({"bars": "n", "label": "outil", "value": "cout"}, "'n' must be a list of dicts")
one({"bars": "rows", "label": "outil"}, "spec[0] bars: value is required")
one({"bars": "rows", "label": "outil", "value": "prix"}, "value: 'prix' is not a column of 'rows' (columns: outil, cout, etat)")
one({"bars": "rows", "label": "outil", "value": "outil"}, "value: 'outil' must hold numbers of at least 0, found 'Octave' in row 0")
one({"bars": "rows", "label": "outil", "value": "cout"}, "found -1 in row 0", {"rows": [{"outil": "a", "cout": -1}]})
one({"dots": "rows", "label": "outil", "value": "cout"}, "found nan in row 0", {"rows": [{"outil": "a", "cout": float("nan")}]})
one({"cards": "rows", "label": "outil", "value": "cout", "note": "{ok} sur 16"}, "note: 'ok' is not a column")
one({"bars": "rows", "label": "outil", "value": "cout", "children": [{"text": "a"}]}, "unknown option 'children'. Expected label, note, badge")
one({"list": "rows", "label": "outil", "children": {"text": "a"}}, "spec[0].children: expected a nonempty list of components")
one({"list": "rows", "label": "outil", "children": [{"text": "{detail}"}]}, "spec[0].children[0] text: 'detail' is not in data (keys: rows, vide, n, outil, cout, etat) (item 0)")
one({"cards": "deux", "label": "nom", "children": [{"bars": "essais", "label": "t", "value": "s"}]}, "spec[0].children[0] bars: value: 's' must hold numbers of at least 0, found 'x' in row 0 (item 1)",
    {"deux": [{"nom": "a", "essais": [{"t": "u", "s": 1}]}, {"nom": "b", "essais": [{"t": "u", "s": "x"}]}]})
one({"treemap": "rows", "label": "outil", "value": "cout", "state": "etat"}, "state: 'etat' must hold 'running', 'done', 'error' or None, found 'fini' in row 0")
one({"list": "rows", "label": "outil", "actions": ["Oui"]}, "actions need emit")
one({"cards": "rows", "label": "outil", "actions": [], "emit": "x"}, "actions must be a list of 1 to 6 labels")
for bad, needle in (([1], "found list"), ({"a": 1}, "found dict")):
    one({"text": "{ok}"}, "text: {ok} must be text or a number, " + needle, {"ok": bad})
    one({"text": "vaut {ok}"}, "{ok} must be text or a number", {"ok": bad})
    one({"cards": "rows", "label": "a"}, "label: 'a' must hold text or numbers, " + needle + " in row 0", {"rows": [{"a": bad}]})
one({"cards": "rows", "label": "outil", "progress": "cout"}, "progress: 'cout' must hold numbers from 0 to 1, found 14.69 in row 0")
one({"bars": "rows", "label": "outil", "value": "cout", "hollow": "{etat}"}, "hollow: '{etat}' is not a column of 'rows'")
one({"bars": rows, "label": "outil", "value": "cout"}, "spec[0] bars: expected the key of data that holds the rows, found a list")
long = check_view([{"bars": "x" * 5000, "label": "outil", "value": "cout"}], data) + check_view([{"dots": "rows", "label": "a", "value": "a"}], {"rows": [{"a": "z" * 5000}]})
assert len(long) == 2 and all(len(p) < 300 for p in long), [len(p) for p in long]
assert check_view([{"text": "{ok}"}], {"ok": True}) == []
assert check_view([{"code": "const x = f({rows})"}], data) == [], "du code littéral n'est pas un gabarit"
one({"code": "{rows}"}, "code: {rows} must be text or a number, found list")
assert check_view([{"cards": "r", "label": "a", "progress": "p"}], {"r": [{"a": 1, "p": sum([1.1, 2.2]) / 3.3}]}) == [], "un arrondi ne refuse pas une jauge pleine"
one({"button": "Lancer"}, "emit is required")
one({"button": "Lancer", "emit": ""}, "emit must be an event name")
one({"columns": [[{"title": "a"}], [{"bar": 1}]]}, "spec[0].columns[1][0]: unknown component 'bar'")
boucle = [{"list": "rows", "label": "outil"}]
boucle[0]["children"] = boucle
one(boucle[0], "components nest 6 levels deep at most")
one({"columns": [[{"title": "a"}], [{"title": "b"}]], "widths": [1]}, "widths must be 2 positive numbers")
one("titre", "spec[0]: expected a dict")
assert check_view([{"title": "Coût", "label": "outil", "value": "cout", "bars": "rows"}], data) == [], "l'ordre des clés est libre"
assert check_view([], data) == ["spec must be a nonempty list of components"]
assert check_view([{"title": "a"}], [1]) == ["data must be a dict of named values"]
assert check_view([{"bars": "vide", "label": "x", "value": "y"}], data) == [], "une vue en direct peut partir vide"
assert check_view([{"text": "GET /users/{id}"}], {}) == [], "une accolade inconnue reste telle quelle"
assert check_view([{"columns": [[{"columns": [[{"title": "a"}], [{"title": "b"}]]}], [{"title": "c"}]]}], {}) == [], "tout conteneur accepte tout composant"
assert check_view([{"list": "vide", "label": "x", "children": [{"bars": "essais", "label": "t", "value": "s"}, {"code": "{patch}"}]}], data) == []
assert check_view([{"list": "deux", "label": "nom", "children": [{"bars": "essais", "label": "t", "value": "s"}, {"code": "{patch}"}]}],
                  {"deux": [{"nom": "a", "essais": None, "patch": None}, {"nom": "b", "essais": [{"t": "u", "s": 1}], "patch": "x"}]}) == [], "une ligne peut ne pas avoir ce détail"
try:
    await ui.view([{"bars": "rows", "label": "outil", "value": "prix"}], data)
    raise AssertionError("vue acceptée")
except ValueError as error:
    assert str(error).startswith("Invalid view:\\n- spec[0] bars"), error
w = await ui.view([{"bars": "rows", "label": "outil", "value": "cout"}], data)
for change in (w.update({"rows": [{"outil": 1}]}), w.redraw([{"bars": "zut"}])):
    try:
        await change
        raise AssertionError("changement accepté")
    except ValueError:
        pass
assert await w.update({"rows": rows}) == 2, "un refus ne change rien à la vue"
import asyncio, datetime, decimal
class Autre(int): pass
for spec, given, needle in (({"bars": "r", "label": "a", "value": "v"}, {"r": [{"a": "x", "v": 1}, {"a": "y", "v": float("nan")}]}, "spec[0] bars: value: 'v' must hold numbers of at least 0, found nan in row 1"),
                            ({"bars": "r", "label": "a", "value": "v"}, {"r": [{"a": "x", "v": decimal.Decimal(3)}]}, "found Decimal('3') in row 0"),
                            ({"bars": "r", "label": "a", "value": "v"}, {"r": [{"a": "x", "v": 10**400}]}, "'v' must hold numbers of at least 0, found 1000"),
                            (boucle[0], data, "components nest 6 levels deep at most"),
                            ({"bars": "rows", "label": "outil", "value": "cout"}, {**data, "libre": datetime.date(2026, 12, 29)}, "data 'libre' cannot be sent")):
    try:
        await ui.view([spec], given)
        raise AssertionError("vue acceptée")
    except ValueError as error:
        assert str(error).startswith("Invalid view:") and needle in str(error), error
for bad in (datetime.date(2026, 12, 29), float("nan"), {1, 2}):
    try:
        await w.update({"libre": [{"a": bad}]})
        raise AssertionError("donnée acceptée")
    except (TypeError, ValueError):
        pass
v = await ui.view([{"text": "{n} {log}"}], {"n": 1, "log": "début"})
trop = "x" * 3_000_000
faits = await asyncio.gather(v.update({"log": trop}), v.update({"n": 2}), return_exceptions=True)
assert [type(f) is int for f in faits] == [False, True], faits
assert await v.update({"log": "neuf"}) == 3
assert v._values == {"n": 2, "log": "neuf"}, "un envoi refusé par l'hôte ne touche ni aux suivants ni à ce que garde le handle"
assert len({r["a"] for r in (await ui.view([{"list": "r", "label": "a"}], {"r": [{"a": 1234567890123456789}, {"a": 1234567890123456790}]}))._values["r"]}) == 2
rows[0]["outil"] = object()
assert await w.update({"n": 2}) == 3, "un envoi raté ou une ligne modifiée sans envoi ne bloque pas la suite"
from harness_ui import _fill
print("|".join([_fill("Coûte {gain} % sur {n} essais, {taux}, {ok}, {rien}.", {"gain": 21.148238, "n": 12345, "taux": 0.0003, "ok": True, "rien": None}), _fill("{x}", {"x": 3.0}), _fill("{x} {y}", {"x": 1.005, "y": -2.675})]))`);
  const said = words(viewTree({ view: [{ title: "Coûte {gain} % sur {n} essais, {taux}, {ok}, {rien}." }], data: { gain: 21.148238, n: 12345, taux: 0.0003, ok: true, rien: null } }, state()));
  assert.equal(words(viewTree({ view: [{ text: "{x} {y}" }], data: { x: 1.005, y: -2.675 } }, state())).replace(/,/g, "."), "1.01 -2.68");
  assert.equal(titles.trim(), said.replace(/(\d),(\d)/g, "$1.$2") + "|3|1.01 -2.68", "le titre du widget et celui de la vue donnent les mêmes nombres");
  assert.equal(frames.filter(frame => frame.op === "open").length, 3, "seules les trois vues valides sont parties");
});

interface Grammar { components: Record<string, [string, string[]]>; shared: string[]; options: string[] }
const grammar = async (run: (code: string) => Promise<string>) => JSON.parse(await run(`import json
from harness_ui import COMPONENTS, OPTIONS, SHARED
print(json.dumps({"components": {name: [main, [o.rstrip("*") for o in own]] for name, (main, own, _) in COMPONENTS.items()}, "shared": [o.rstrip("*") for o in SHARED], "options": list(OPTIONS)}))`)) as Grammar;
/** Un composant quelconque, prêt à dessiner depuis les lignes de `rows`. */
const sample = (name: string, main: string): Record<string, unknown> => main === "rows" ? { [name]: "rows", label: "nom", value: "n" }
  : main === "views" ? { [name]: [[{ title: "a" }], [{ title: "b" }]] } : { [name]: "Texte", ...(name === "button" ? { emit: "clic" } : {}) };

test("Toute option commune change le dessin de tout composant à lignes, et l'aide nomme chaque composant et chaque option", timeout, async t => {
  const { run } = await open(t);
  const { components, shared, options } = await grammar(run);
  const data = { rows: [{ nom: "x", n: 1, k: "u", etat: "running", vrai: true }, { nom: "y", n: 2, k: "v", etat: "error", vrai: false }] };
  const given: Record<string, unknown> = { label: "k", note: "k", badge: "k", color: "k", state: "etat", hollow: "vrai", group: "k", tabs: "k", emit: "clic", title: "Titre", unit: "$", digits: 3 };
  assert.deepEqual(Object.keys(given), shared);
  const draw = (spec: Record<string, unknown>) => JSON.stringify(viewTree({ view: [spec], data }, state()));
  for (const [name, [main]] of Object.entries(components)) {
    const plain = sample(name, main);
    assert.ok(words(viewTree({ view: [plain], data }, state())), `${name} ne se dessine pas`);
    if (main === "rows") for (const option of shared) assert.notEqual(draw({ ...plain, [option]: given[option] }), draw(plain), `${name} ignore ${option}`);
  }
  const help = await run("print(ui.view.__doc__)");
  for (const name of [...Object.keys(components), ...options]) assert.match(help, new RegExp(`^- ${name}:`, "m"));
  assert.deepEqual([...new Set([...shared, ...Object.values(components).flatMap(([, own]) => own)])].filter(name => name !== "widths").sort(), [...options].sort());
});

test("Une carte et un élément de liste contiennent n'importe quel composant, qui lit d'abord sa ligne", timeout, async t => {
  const { run } = await open(t);
  const { components } = await grammar(run);
  const data = { rows: [{ nom: "global", n: 9 }], unite: "ms", essais: [{ essai: "a", rows: [{ nom: "propre", n: 1 }], detail: null }, { essai: "b", rows: null, detail: "vu" }] };
  for (const holder of ["cards", "list"]) for (const [name, [main]] of Object.entries(components)) {
    const tree = opened({ view: [{ [holder]: "essais", label: "essai", children: [sample(name, main)] }], data }, state());
    const body = having(tree, "o-body")[0]!;
    assert.ok(words(body), `${name} ne se dessine pas dans ${holder}`);
    if (main === "rows") assert.match(JSON.stringify(body), /propre/, `${name} dans ${holder} lit les données générales`);
    assert.doesNotMatch(JSON.stringify(body), /global/);
  }
  const nested = { view: [{ cards: "essais", label: "essai", children: [{ text: "{detail} en {unite}" }, { list: "rows", label: "nom", emit: "voir" }, { button: "Relancer {essai}", emit: "relancer" }] }], data };
  const tree = viewTree(nested, state());
  assert.deepEqual(having(tree, "o-text").map(node => node.md), [" en ms", "vu en ms"], "la ligne, puis les données ; un détail vide n'écrit rien");
  assert.deepEqual(having(tree, "o-item-head").map(node => node.act), [{ do: "emit", name: "voir", value: { index: 0, label: "propre", parent: { index: 0, label: "a" } } }]);
  assert.deepEqual(having(tree, "o-primary").map(node => [node.text, node.act]), [["Relancer a", { do: "emit", name: "relancer", value: { index: 0, label: "a" } }], ["Relancer b", { do: "emit", name: "relancer", value: { index: 1, label: "b" } }]]);
});

test("Le banc se dessine depuis sa spec : chiffres, barres depuis zéro, points par tâche, une couleur par outil", () => {
  const tree = viewTree(banc, state());
  assert.equal(having(tree, "o-title")[0]!.text, "Octave coûte 21 % de moins");
  const figures = having(tree, "o-item-card");
  assert.equal(figures.length, 3);
  const rows = [1, 2, 3, 4].map(n => ({ nom: "f" + n, n }));
  const columns = [686, 460, 200].map(width => /repeat\((\d)/.exec(String(having(viewTree({ view: [{ cards: "rows", label: "nom", value: "n" }], data: { rows } }, state({ width })), "o-cards-row")[0]!.attrs.style))?.[1]);
  assert.deepEqual(columns, ["4", "2", "1"], "quatre chiffres ne laissent jamais le dernier seul sur sa ligne");
  assert.match(words(figures[0]!), /^Octave 14[.,]69\s\$ 13 réussites sur 16$/);
  const bars = having(tree, "o-bars-fill");
  near(style(bars[1]!, "--v"), 1);
  near(style(bars[0]!, "--v"), 14.69 / 18.63);
  assert.deepEqual(having(tree, "o-tab").map(node => [node.text, node.attrs["aria-pressed"]]), [["Sol", "true"], ["Astra", "false"]]);
  assert.deepEqual(having(tree, "o-dots-name").map(node => node.text), ["opa", "kea"]);
  const dots = having(tree, "o-mark");
  assert.equal(dots.length, 4, "seuls les essais de l'onglet choisi");
  assert.deepEqual(dots.map(node => String(node.attrs.class).includes("hollow")), [false, false, false, true]);
  assert.match(String(dots[3]!.attrs["aria-label"]), /^kea, OpenCode, 0[.,]73\s\$, ratee$/);
  assert.deepEqual(having(tree, "o-key").map(node => words(node)), ["Octave", "Codex", "OpenCode", "ratee"], "une seule légende, sous les points");
  const colors = (node: ViewNode) => style(node, "--c");
  assert.equal(colors(figures[1]!), colors(bars[1]!));
  const astra = viewTree(banc, state({ tabs: { 3: "Astra" } }));
  assert.equal(colors(having(astra, "o-mark")[0]!), colors(figures[1]!), "filtrer ne change pas la couleur d'un outil");
});

test("Une septième série passe au gris au lieu de reprendre une couleur", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ nom: "s" + i, n: i + 1 }));
  const bars = having(viewTree({ view: [{ bars: "rows", label: "nom", value: "n", color: "nom" }], data: { rows } }, state()), "o-bars-fill").map(node => style(node, "--c"));
  assert.equal(new Set(bars.slice(0, 6)).size, 6);
  assert.deepEqual(new Set(bars.slice(6)), new Set(["var(--o-s0)"]));
});

test("La carte donne à chaque fichier une surface proportionnelle, sans chevauchement, et porte son état et son repère", () => {
  const tree = viewTree(tri, state({ width: 900 }));
  const tiles = having(tree, "o-tile");
  const box = (node: ViewNode) => ["left", "top", "width", "height"].map(name => parseFloat(style(node, name)!)) as [number, number, number, number];
  const [session, cli, hub] = tiles.map(box);
  near(session![2] * session![3] / (cli![2] * cli![3]) / 3, 1);
  assert.ok(tiles.map(box).every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= 100.01 && y + h <= 100.01));
  const apart = (a: number[], b: number[]) => a[0]! + a[2]! <= b[0]! + 0.01 || b[0]! + b[2]! <= a[0]! + 0.01 || a[1]! + a[3]! <= b[1]! + 0.01 || b[1]! + b[3]! <= a[1]! + 0.01;
  assert.ok(apart(session!, cli!) && apart(session!, hub!) && apart(cli!, hub!));
  assert.deepEqual(tiles.map(node => node.attrs["data-state"]), ["done", "running", "todo"]);
  assert.equal(having(tiles[0]!, "o-tile-name")[0]!.text, "session.ts", "un chemin se lit par son nom de fichier");
  assert.match(String(tiles[0]!.attrs["aria-label"]), /^src\/session\.ts, Ada, 600, done$/);
  assert.equal(having(tiles[2]!, "o-tag")[0]!.text, "1");
  assert.deepEqual(tiles[2]!.act, { do: "emit", name: "priorite", value: { index: 2, label: "gui/hub.ts" } });
});

test("Le tri ouvre le premier constat sans avis, émet le choix et passe au suivant ; les colonnes s'empilent à l'étroit", () => {
  const wide = viewTree(tri, state({ width: 900 }));
  assert.equal(having(wide, "o-columns")[0]!.attrs.style, "grid-template-columns:minmax(0,2fr) minmax(0,1fr)");
  assert.equal(having(viewTree(tri, state({ width: 420 })), "o-columns")[0]!.attrs.style, undefined);
  assert.equal(having(wide, "o-count")[0]!.text, "1 / 2");
  const items = having(wide, "o-item");
  assert.equal(having(items[0]!, "o-body").length, 1);
  assert.equal(having(items[1]!, "o-body").length, 0);
  assert.equal(walk(items[0]!).find(node => node.md)?.md, constats[0]!.texte);
  const ui = state({ width: 900 });
  const [fix] = having(viewTree(tri, ui), "o-choice");
  assert.deepEqual(fix!.act && "value" in fix!.act && fix!.act.value, { index: 0, label: "Une file vidée deux fois", action: "Corriger" });
  choose(ui, fix!);
  const after = viewTree(tri, ui);
  assert.equal(having(after, "o-count")[0]!.text, "2 / 2");
  assert.equal(having(after, "o-body").length, 0, "tout est trié : rien ne reste ouvert");
  assert.equal(having(viewTree({ ...tri, data: { fichiers, constats: [{ titre: "Autre", avis: null }] } }, ui), "o-count")[0]!.text, "0 / 1", "un choix ne passe pas à une autre ligne");
});

/** Ce que fait le cadre quand la personne clique sur un bouton d'action. */
function choose(ui: ViewState, node: ViewNode) {
  const act = node.act!;
  assert.ok(act.do === "choose");
  (ui.picked[act.id] ??= {})[act.key] = { known: act.known, asked: act.asked, action: act.value.action };
}
/** Ouvre le premier élément comme le ferait un clic, puis redessine. Des cartes, toujours ouvertes, ne changent pas. */
function opened(payload: unknown, ui: ViewState): ViewNode {
  const act = walk(viewTree(payload, ui)).find(node => node.act?.do === "open")?.act;
  if (act?.do === "open") ui.open[act.id] = act.key;
  return viewTree(payload, ui);
}
const counts = (tree: ViewNode) => having(tree, "o-count").map(node => node.text);

test("Un choix ne vaut que pour sa ligne, sa question et la donnée qu'il remplace", () => {
  const ask = { list: "checks", label: "nom", choice: "avis", actions: ["OK", "Non"], emit: "avis" };
  const check = () => [{ nom: "tests", avis: null }, { nom: "docs", avis: null }];
  const view = [{ cards: "fichiers", label: "chemin", children: [ask] }];
  const ui = state();
  choose(ui, having(viewTree({ view, data: { fichiers: [{ chemin: "a.ts", checks: check() }, { chemin: "b.ts", checks: check() }] } }, ui), "o-choice")[0]!);
  assert.deepEqual(counts(viewTree({ view, data: { fichiers: [{ chemin: "b.ts", checks: check() }] } }, ui)), ["0 / 2"], "la réponse donnée dans a.ts ne passe pas à b.ts");

  const flat = (spec: Record<string, unknown>, avis: string | null, extra = {}) => ({ view: [spec], data: { checks: [{ nom: "tests", avis, ...extra }] } });
  const asked = state();
  choose(asked, having(viewTree(flat(ask, null), asked), "o-choice")[0]!);
  assert.deepEqual(counts(viewTree(flat({ ...ask, actions: ["Oui", "Non"] }, null), asked)), ["0 / 1"], "une autre question repart de zéro");

  const back = state();
  choose(back, having(viewTree(flat(ask, null), back), "o-choice")[0]!);
  assert.deepEqual(counts(viewTree(flat(ask, null, { autre: 1 }), back)), ["1 / 1"], "une donnée sans rapport ne défait rien");
  viewTree(flat(ask, "OK"), back);
  assert.deepEqual(counts(viewTree(flat(ask, null), back)), ["0 / 1"], "l'agent peut rouvrir la question");

  const mind = state();
  opened(flat(ask, "OK"), mind);
  choose(mind, having(viewTree(flat(ask, "OK"), mind), "o-choice")[1]!);
  assert.equal(having(viewTree(flat(ask, "OK"), mind), "o-item-choice")[0]!.text, "Non", "changer d'avis se voit tout de suite");
});

test("Un nombre qui nomme une ligne reste entier, un nombre mesuré se lit dans la langue de la personne", () => {
  const tree = (spec: Record<string, unknown>, rows: unknown[], data = {}) => viewTree({ view: [spec], data: { rows, ...data } }, state());
  const rates = tree({ dots: "rows", label: "taux", value: "n", color: "taux" }, [{ taux: 0.001, n: 1 }, { taux: 0.0003, n: 2 }, { taux: 0.0001, n: 3 }]);
  assert.deepEqual(having(rates, "o-dots-name").map(node => node.text), ["0.001", "0.0003", "0.0001"]);
  assert.equal(new Set(having(rates, "o-mark").map(node => style(node, "--c"))).size, 3);
  const [year] = having(tree({ list: "rows", label: "an", emit: "voir" }, [{ an: 2026 }]), "o-item-head");
  assert.equal(words(year!), "2026");
  assert.deepEqual(year!.act, { do: "emit", name: "voir", value: { index: 0, label: "2026" } });
  assert.equal(words(tree({ text: "PR {pr}, {gain} %, {taux}" }, [], { pr: 12345, gain: 21.148238, taux: 0.0003 })).replace(",", ".").replace(/(\d),(\d)/g, "$1.$2"), "PR 12345. 21.15 %, 0.0003");
  const axis = (rows: unknown[], more = {}) => having(tree({ dots: "rows", label: "a", value: "n", ...more }, rows), "o-axis")[0]!.kids!.map(node => node.text!.replace(",", "."));
  assert.deepEqual(axis([{ a: "x", n: 0.012 }, { a: "x", n: 0.018 }], { digits: 4 }), ["0", "0.005", "0.01", "0.015", "0.02"]);
  assert.deepEqual(axis([{ a: "x", n: 0.004 }]), ["0", "0.001", "0.002", "0.003", "0.004"]);
});

test("Aucune ligne ne disparaît, aucun repère ne ment", () => {
  const draw = (spec: Record<string, unknown>, rows: unknown[], ui = state(), data = {}) => viewTree({ view: [spec], data: { rows, ...data } }, ui);
  const rows = [{ a: "un", t: "x" }, { a: "deux", t: null }];
  assert.deepEqual(having(draw({ list: "rows", label: "a", tabs: "t" }, rows), "o-tab").map(node => node.text), ["x", "–"], "une ligne sans onglet garde le sien");
  assert.deepEqual(having(draw({ list: "rows", label: "a", tabs: "t" }, rows, state({ tabs: { 0: "" } })), "o-item-name").map(node => node.text), ["deux"]);
  const names = having(draw({ treemap: "rows", label: "a", value: "n" }, ["CI/CD", "12/03/2026", "openai/gpt-5.5", "release/2.1", "src/session.ts"].map(a => ({ a, n: 1 }))), "o-tile-name").map(node => node.text);
  assert.deepEqual(names, ["CI/CD", "12/03/2026", "openai/gpt-5.5", "release/2.1", "session.ts"], "seul un chemin de fichier se raccourcit");
  assert.match(words(draw({ bars: "rows", label: "a", value: "n", unit: "/16" }, [{ a: "x", n: 13 }], state())), /13\/16/, "une fraction se lit d'un bloc");
  assert.match(words(draw({ bars: "rows", label: "a", value: "n", unit: "{devise}" }, [{ a: "x", n: 2 }], state(), { devise: "€" })), /2\s€/);
  const code = (text: string) => having(draw({ code: text }, [], state(), { rows: [1], n: 3, patch: "if (a) { b(); }" }), "o-code")[0]!.text;
  assert.deepEqual([code("f({rows}, {n})"), code("{patch}")], ["f({rows}, {n})", "if (a) { b(); }"], "du code littéral reste tel quel");
  assert.match(words(draw({ cards: "rows", label: "a", choice: "c" }, [{ a: "x", c: "Gardé" }])), /Gardé/, "un choix sans boutons se lit quand même");
  const ui = state(), series = (order: string[]) => having(draw({ bars: "rows", label: "o", value: "n", color: "o" }, order.map((o, n) => ({ o, n: n + 1 })), ui), "o-bars-fill").map(node => style(node, "--c"));
  const [octave, codex] = series(["Octave", "Codex"]);
  assert.deepEqual(series(["Codex", "Octave"]), [codex, octave], "reclasser les lignes ne change la couleur de personne");
  assert.deepEqual(series(["Codex", "OpenCode"]), [codex, octave], "une couleur libérée resert");
});

test("Ce qui s'ouvre tout seul reste ouvert, et deux lignes de même nom ne se confondent pas", () => {
  const ask = { list: "rows", label: "a", choice: "c", actions: ["Oui", "Non"], emit: "avis", children: [{ text: "détail de {a} {ligne}" }] };
  const draw = (rows: unknown[], ui: ViewState, spec: Record<string, unknown> = ask) => viewTree({ view: [spec], data: { rows, autres: rows } }, ui);
  const texts = (tree: ViewNode) => having(tree, "o-text").map(node => node.md);
  const ui = state();
  assert.deepEqual(texts(draw([{ a: "A", c: null }, { a: "B", c: null }], ui)), ["détail de A {ligne}"]);
  assert.deepEqual(texts(draw([{ a: "NEUF", c: null }, { a: "A", c: null }, { a: "B", c: null }], ui)), ["détail de A {ligne}"], "la personne lisait A");
  assert.deepEqual(texts(draw([{ a: "NEUF", c: null }, { a: "A", c: "Oui" }, { a: "B", c: null }], ui)), ["détail de NEUF {ligne}"], "tranché par l'agent, il cède la place");

  const tabs = { list: "rows", label: "a", tabs: "m" }, first = state();
  const shown = (rows: unknown[]) => having(viewTree({ view: [tabs], data: { rows } }, first), "o-item-name").map(node => node.text);
  assert.deepEqual(shown([{ a: "x", m: "Sol" }, { a: "y", m: "Astra" }]), ["x"]);
  assert.deepEqual(shown([{ a: "y", m: "Astra" }, { a: "x", m: "Sol" }]), ["x"], "reclasser les lignes ne change pas d'onglet");

  const same = state(), twins = [{ a: "Import inutile", ligne: 3, c: null }, { a: "Import inutile", ligne: 9, c: null }];
  choose(same, having(draw(twins, same), "o-choice")[0]!);
  assert.deepEqual(counts(draw(twins, same)), ["1 / 2"]);
  assert.deepEqual(counts(draw([twins[1]], same)), ["0 / 1"], "la réponse part avec sa ligne");
  // Ce que la personne lit reste ouvert quand une ligne de même nom arrive, ou quand un compteur bouge.
  const reading = (from: unknown[], to: unknown[]) => { const seen = state(); draw(from, seen); return texts(draw(to, seen)); };
  const x = (ligne: number, fichier: string, vues = 1) => ({ a: "X", ligne, fichier, vues, c: null });
  assert.deepEqual(reading([x(1, "a.ts")], [x(2, "b.ts"), x(1, "a.ts")]), ["détail de X 1"], "ajoutée au-dessus");
  assert.deepEqual(reading([x(1, "a.ts")], [x(1, "a.ts"), x(2, "b.ts")]), ["détail de X 1"], "ajoutée en dessous");
  assert.deepEqual(reading([x(1, "a.ts"), x(2, "b.ts")], [x(1, "a.ts", 7), x(2, "b.ts")]), ["détail de X 1"], "un compteur bouge");
  assert.deepEqual(reading([x(1, "a.ts", 5)], [x(2, "b.ts", 5), x(1, "a.ts", 6)]), ["détail de X 1"], "le texte compte plus qu'un nombre");
  const clones = state(), clone = () => ({ a: "Import inutile", c: null });
  choose(clones, having(draw([clone(), clone()], clones), "o-choice")[0]!);
  assert.deepEqual(counts(draw([clone()], clones)), ["0 / 1"], "dans le doute, la question est reposée");
  const refused = state();
  choose(refused, having(draw([{ a: "A", c: null }], refused), "o-choice")[0]!);
  assert.deepEqual(counts(draw([{ a: "A", c: null, vu: 1 }], refused)), ["1 / 1"]);
  assert.deepEqual(counts(draw([{ a: "A", c: "" }], refused)), ["0 / 1"], "l'agent refuse une réponse en renvoyant un texte vide");
  const step = state(), ask2 = (ligne: string) => [{ a: "On valide ?", ligne, c: null }];
  choose(step, having(draw(ask2("migrer"), step), "o-choice")[0]!);
  assert.deepEqual([counts(draw(ask2("migrer"), step)), counts(draw(ask2("déployer"), step))], [["1 / 1"], ["0 / 1"]], "le même intitulé pour une autre étape se repose");
  const line = state(), unused = (...lines: number[]) => lines.map(ligne => ({ a: "Import inutile", ligne, vu_a: "12:00", c: null }));
  choose(line, having(draw(unused(3, 9), line), "o-choice")[0]!);
  assert.deepEqual(counts(draw(unused(3, 9).map(row => ({ ...row, vu_a: "12:01" })), line)), ["1 / 2"], "une colonne que la vue ne montre pas ne défait rien");
  assert.deepEqual(counts(draw(unused(9, 15), line)), ["0 / 2"], "une autre ligne du fichier se tranche à son tour");
  const crowd = state(), forty = () => Array.from({ length: 40 }, (_, ligne) => ({ a: "Sans docstring", ligne, c: null }));
  choose(crowd, having(draw(forty(), crowd), "o-choice")[0]!);
  crowd.open[0] = having(draw(forty(), crowd), "o-item-head").map(node => node.act).flatMap(act => act?.do === "open" ? act.key : [])[6]!;
  const later = draw(forty(), crowd);
  assert.deepEqual([counts(later), texts(later)], [["1 / 40"], ["détail de Sans docstring 6"]], "quarante lignes de même nom se suivent aussi");
  const command = state(), run = (ligne: string) => having(draw([{ a: "Lancer ?", ligne, c: null }], command), "o-choice")[0]!.key;
  assert.ok(run("ls") && run("ls") !== run("rm -r build"), "un bouton ne sert pas à une autre question : le focus le quitte");
  // Un compteur qui bouge n'enlève ni le bouton sous le doigt, ni la réponse déjà donnée.
  const job = state(), tick = (n: number) => viewTree({ view: [{ cards: "rows", label: "a", value: "{n} / {total}", progress: "part", choice: "c", actions: ["Stop"], emit: "stop" }],
    data: { rows: [{ a: "Import", n, total: 100, part: n / 100, c: null }] } }, job);
  const stop = having(tick(30), "o-choice")[0]!;
  assert.equal(having(tick(31), "o-choice")[0]!.key, stop.key);
  choose(job, stop);
  assert.equal(having(tick(32), "o-choice")[0]!.attrs["aria-pressed"], "true");
  const starting = state(), count = (n: number | null) => viewTree({ view: [{ cards: "rows", label: "a", value: "n", choice: "c", actions: ["Stop"], emit: "stop" }],
    data: { rows: [{ a: "Import", n, c: null }] } }, starting);
  choose(starting, having(count(null), "o-choice")[0]!);
  assert.equal(having(count(30), "o-choice")[0]!.attrs["aria-pressed"], "true", "le premier chiffre d'un compteur ne défait pas la réponse");
  // Un texte montré comme valeur fait partie de la question : une autre version se demande à nouveau.
  const release = state(), offer = (version: string) => viewTree({ view: [{ cards: "rows", label: "a", value: "version", choice: "c", actions: ["Déployer"], emit: "go" }],
    data: { rows: [{ a: "On déploie ?", version, c: null }] } }, release);
  const deploy = having(offer("2.3.1"), "o-choice")[0]!;
  choose(release, deploy);
  assert.equal(having(offer("2.3.1"), "o-choice")[0]!.attrs["aria-pressed"], "true");
  const next = having(offer("2.4.0"), "o-choice")[0]!;
  assert.deepEqual([next.attrs["aria-pressed"], next.key === deploy.key], ["false", false]);
  // Beaucoup de points de même nom : le survol garde ses repères et une mise à jour reste rapide.
  const many = { view: [{ dots: "rows", label: "a", value: "n" }], data: { rows: Array.from({ length: 2000 }, (_, n) => ({ a: "x", n })) } }, wide = state();
  const keys = (tree: ViewNode) => having(tree, "o-mark").map(node => node.key).join();
  assert.equal(keys(viewTree(many, wide)), keys(viewTree(many, wide)), "redessiner la même donnée ne recrée aucun point");
  const from = performance.now();
  viewTree(structuredClone(many), wide);
  assert.ok(performance.now() - from < 1000, `${performance.now() - from} ms`);
  const live = [{ a: "un", c: null }], pushed = state();
  draw(live, pushed);
  live.push({ a: "deux", c: null });
  pushed.version++;
  assert.deepEqual(counts(draw(live, pushed)), ["0 / 2"], "un tableau modifié sur place puis renvoyé se relit");
  const moved = state(), one = [{ a: "A", c: null }];
  choose(moved, having(draw(one, moved), "o-choice")[0]!);
  assert.deepEqual(counts(draw(one, moved, { ...ask, list: "autres" })), ["0 / 1"], "d'autres données posent une autre question");
});

test("Deux nœuds voisins n'ont jamais la même clé, même quand les noms se ressemblent", () => {
  const rows = [{ g: "GPT", a: "5 mini", c: "x", n: 1 }, { g: "GPT 5", a: "mini", c: "y", n: 2 }, { g: "g", a: "group g", c: "y", n: 2 }, { g: "x#0", a: "group x", c: "x", n: 3 }, { g: "GPT", a: "5 mini", c: "x", n: 1 }];
  for (const name of ["cards", "list", "bars", "dots", "treemap"]) for (const node of walk(viewTree({ view: [{ [name]: "rows", label: "a", value: "n", color: "c", group: "g" }], data: { rows } }, state()))) {
    const keys = (node.kids ?? []).flatMap(kid => kid.key ?? []);
    assert.equal(new Set(keys).size, keys.length, `${name} : ${keys.join(" | ")}`);
  }
  const cards = having(viewTree({ view: [{ cards: "rows", label: "a", group: "g" }], data: { rows } }, state()), "o-cards-row");
  assert.ok(cards.every(node => node.key), "un groupe de cartes garde ses éléments quand un autre disparaît");
});

test("Les couleurs de série restent lisibles sur le fond du widget et sur celui d'une carte", () => {
  const luminance = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const contrast = (a: string, b: string) => { const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y); return (high! + 0.05) / (low! + 0.05); };
  const read = (css: string, name: string) => new RegExp(`${name}: (#[0-9A-Fa-f]{6})`).exec(css)![1]!;
  // La page donne au cadre les couleurs de son thème clair.
  const css = WIDGET_FRAME_HTML + readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8");
  const theme = (marker: string) => css.slice(css.indexOf(marker));
  for (const [mode, marker, series] of [["sombre", ":root { --bg:", ":root { --o-s0"], ["clair", ':root[data-theme="light"] {\n', ':root[data-theme="light"] { --o-s0']] as const) {
    for (const ground of ["--panel", "--raised"]) for (let slot = 1; slot <= 6; slot++) {
      const ratio = contrast(read(theme(series), "--o-s" + slot), read(theme(marker), ground));
      assert.ok(ratio >= 3, `${mode}, couleur ${slot} sur ${ground} : ${ratio.toFixed(2)}`);
    }
  }
});

test("Un élément ouvert, un survol et un bloc suivent leur ligne quand l'agent en ajoute une", () => {
  const spec = { list: "rows", label: "a", children: [{ text: "détail de {a}" }] };
  const ui = state(), before = viewTree({ view: [spec], data: { rows: [{ a: "A" }, { a: "B" }] } }, ui);
  const act = having(before, "o-item-head")[0]!.act!;
  assert.ok(act.do === "open");
  ui.open[act.id] = act.key;
  assert.deepEqual(having(viewTree({ view: [spec], data: { rows: [{ a: "NEUF" }, { a: "A" }, { a: "B" }] } }, ui), "o-text").map(node => node.md), ["détail de A"]);
  const map = { treemap: "rows", label: "a", value: "n" }, over = state();
  over.tip = having(viewTree({ view: [map], data: { rows: [{ a: "x", n: 5 }] } }, over), "o-tile")[0]!.tip!;
  assert.equal(having(viewTree({ view: [map], data: { rows: [{ a: "y", n: 1 }, { a: "x", n: 7 }] } }, over), "o-tip")[0]!.text, "x, 7", "le survol relit la donnée");
  assert.equal(having(viewTree({ view: [map], data: { rows: [{ a: "y", n: 1 }] } }, over), "o-tip").length, 0);
});

test("Le cadre exécute la même fonction que les tests et offre octave.view à côté d'octave.flow", () => {
  const copied = vm.runInNewContext("(" + viewTree.toString() + ")") as typeof viewTree;
  for (const payload of [banc, tri]) assert.deepEqual(JSON.parse(JSON.stringify(copied(payload, state()))), JSON.parse(JSON.stringify(viewTree(payload, state()))));
  // Les briques du kit (.o-card, .o-tag…) servent aux deux : une vue ne change pas l'allure d'un widget écrit en HTML.
  const outside = VIEW_CSS.slice(0, VIEW_CSS.indexOf(".o-view {"));
  assert.doesNotMatch(outside, /^\s*(?!:root|@keyframes)\S/m);
  let depth = 0;
  for (const char of VIEW_CSS.slice(outside.length).trimEnd().slice(0, -1)) { depth += char === "{" ? 1 : char === "}" ? -1 : 0; assert.ok(depth >= 0); }
  assert.equal(depth, 1, "tous les styles des composants vivent sous .o-view");
  assert.match(WIDGET_FRAME_HTML, /view\(target, payload\) \{ return createView\(target, payload\); \}/);
  assert.equal(viewTree({ view: "x" }, state()).kids?.length, 0, "une donnée inattendue ne casse pas le cadre");
});
