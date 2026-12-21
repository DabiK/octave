import assert from "node:assert/strict";
import test from "node:test";
import { ChatCells, CELL_HISTORY_LIMIT, CELL_CODE_LIMIT } from "../src/chat-cells.ts";
import { ChatPanel } from "../src/chat-panel.ts";
import { visibleWidth } from "@earendil-works/pi-tui";

const result = (stdout: string, status = "ok") => ({ status, stdout, stderr: "", result: "", truncated: false });

test("cellules : IDs locaux distincts, tours, fermeture workers et générations /new", () => {
  const cells = new ChatCells();
  cells.beginTurn();
  cells.observe({ type: "cell_start", agentId: "main", cellId: "cell-2", code: "main_value = 1" });
  cells.observe({ type: "child_admitted", agentId: "child:1", name: "lecture" });
  cells.observe({ type: "cell_start", agentId: "child:1", cellId: "cell-2", code: "child_value = 2" });
  cells.observe({ type: "cell_end", agentId: "child:1", cellId: "cell-2", result: result("worker-output") });
  cells.observe({ type: "cell_end", agentId: "main", cellId: "cell-2", result: result("main-output") });
  cells.observe({ type: "agent_settled", agentId: "child:1" });
  const [main, child] = cells.list();
  assert.notEqual(main!.key, child!.key);
  assert.match(cells.detail(main!), /main-output/);
  assert.doesNotMatch(cells.detail(main!), /worker-output/);
  assert.equal(main!.turn, 1);
  assert.equal(main!.closed, false);
  assert.equal(child!.closed, true);
  assert.match(cells.detail(child!), /snapshot, runtime closed/);
  cells.resetSession();
  cells.observe({ type: "cell_start", agentId: "main", cellId: "cell-2", code: "fresh = 3" });
  assert.equal(cells.list().length, 3);
  assert.notEqual(cells.list()[2]!.key, main!.key);
  assert.equal(main!.closed, true);
  assert.equal(cells.list()[2]!.turn, 0);
});

test("cellules : copie bornée, erreurs conservées, aucune cellule inventée avant observation", () => {
  const cells = new ChatCells();
  cells.observe({ type: "cell_end", cellId: "unobserved", result: result("never-started") });
  assert.equal(cells.list().length, 0);
  for (let i = 1; i <= CELL_HISTORY_LIMIT + 1; i++) {
    cells.observe({ type: "cell_start", agentId: "main", cellId: `cell-${i}`, code: "x".repeat(CELL_CODE_LIMIT + 10) });
    const value = { ...result("x".repeat(10_000), "error"), truncated: true, errorType: "ValueError",
      error: { evalue: "preuve-erreur", traceback: ["traceback-visible"] } };
    cells.observe({ type: "cell_end", agentId: "main", cellId: `cell-${i}`, result: value });
    value.error.evalue = "mutated";
  }
  assert.equal(cells.list().length, CELL_HISTORY_LIMIT);
  assert.equal(cells.omitted, 1);
  assert.equal(cells.get(1), undefined);
  const cell = cells.list().at(-1)!;
  assert.match(cells.detail(cell), /preuve-erreur/);
  assert.match(cells.detail(cell), /\[error\]\nValueError/);
  assert.doesNotMatch(cells.detail(cell), /mutated/);
  assert.match(cells.detail(cell), /Host capture truncated \(32,768 UTF-16 units per channel\)/);
  assert.match(cells.detail(cell), /UTF-16 units omitted/);
  assert.ok(cells.detail(cell).length < CELL_CODE_LIMIT + 24000);
});

test("cellules : code long et sortie retenue complets, aperçu outil distinct", () => {
  const cells = new ChatCells(), code = "# code conservé\n" + "x = 1\n".repeat(2000), stdout = "sortie\n".repeat(2000);
  cells.observe({ type: "cell_start", agentId: "main", cellId: "cell-1", code });
  cells.observe({ type: "cell_end", agentId: "main", cellId: "cell-1", result: result(stdout) });
  cells.observe({ type: "repl_end", agentId: "main", cellId: "cell-1", output: { content: [{ type: "text", text: "APERÇU-OUTIL" }] } });
  assert.equal(cells.get(1)!.code, code);
  assert.equal(cells.get(1)!.outputs.stdout, stdout);
  assert.equal(cells.get(1)!.modelPreview, "APERÇU-OUTIL");
});

test("panneau : navigation, largeur/hauteur, détail reste lié à son ID après expiration", () => {
  let entries = [
    { key: "old", label: "ancien", detail: "ancienne cellule\n" + "ligne\n".repeat(50) },
    { key: "new", label: "nouveau", detail: "NEVER-SHOW-WRONG-CELL" },
  ];
  let closed = false, rows = 12;
  const panel = new ChatPanel(() => ({ title: "Cellules", entries }), () => rows, () => {}, () => { closed = true; });
  panel.handleInput("\r");
  assert.match(panel.render(30).join("\n"), /ancienne cellule/);
  panel.handleInput("\x1b[6~"); // page down
  assert.doesNotMatch(panel.render(30).join("\n"), /ancienne cellule/);
  entries = entries.slice(1);
  panel.handleInput("\x1b[H");
  assert.match(panel.render(30).join("\n"), /expired/);
  assert.doesNotMatch(panel.render(30).join("\n"), /NEVER-SHOW/);
  rows = 8;
  assert.ok(panel.render(18).length <= rows);
  assert.ok(panel.render(18).every(line => visibleWidth(line) <= 18));
  panel.handleInput("\x1b");
  assert.equal(closed, true);
});
