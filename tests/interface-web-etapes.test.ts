import assert from "node:assert/strict";
import test from "node:test";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { roughDuration } from "../gui/src/lib/format.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { threadPlan } from "../gui/src/store/steps.ts";
import type { Entry } from "../gui/src/store/steps.ts";
import type { AppState } from "../gui/src/store/state.ts";
import { createStore } from "../gui/src/store/store.ts";
import { stepTitle } from "../src/step-title.ts";

const excerpt = (text: string) => ({ text, truncated: false, redactedChars: text.length });
const hello = { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "m", activity: "turn" } as unknown as Frame;

/** Session suivie en direct : une seconde de journal par événement, sauf `wait`. */
class Live {
  readonly state: AppState = initialState();
  private seq = 0;
  private clock = Date.UTC(2026, 0, 1);
  private tools = 0;
  turn = "s1:1";

  constructor() {
    this.feed(hello);
    this.feed({ type: "live", seq: 0 } as unknown as Frame);
  }
  feed(frame: Frame) { reduce(this.state, frame); return this; }
  wait(seconds: number) { this.clock += seconds * 1000; return this; }
  event(type: string, data: Record<string, unknown> = {}, agentId = "main") {
    this.clock += 1000;
    return this.feed({ type: "event", event: { schemaVersion: 1, sessionId: "s1", seq: ++this.seq, at: new Date(this.clock).toISOString(), turnId: this.turn, type, agentId, data } } as unknown as Frame);
  }
  ask(text: string) { return this.event("turn_started").event("user_message", { excerpt: excerpt(text) }); }
  steer(text: string) { return this.event("user_message", { excerpt: excerpt(text) }); }
  say(text: string) { return this.event("assistant_message", { excerpt: excerpt(text), stopReason: "toolUse" }); }
  message(type: string, thinking: string, agentId = "main") {
    return this.feed({ type: "agent", agentId, event: { type, message: { role: "assistant", content: thinking ? [{ type: "thinking", thinking }] : [] } } } as unknown as Frame);
  }
  think(thinking: string) { return this.event("model_started").message("message_start", "").message("message_end", thinking); }
  cell(code: string, { seconds = 0, error = false, open = false } = {}) {
    const toolCallId = `t${++this.tools}`, cellId = `c${this.tools}`;
    this.event("tool_started", { toolName: "python_repl", toolCallId, code: excerpt(code) }).event("cell_started", { toolCallId, cellId });
    if (open) return this;
    return this.wait(seconds).event("cell_finished", { cellId, status: error ? "error" : "ok" }).event("tool_finished", { toolCallId, isError: error });
  }
  cells(count: number, from = 1) { for (let n = from; n < from + count; n++) this.cell(`x${n}`); return this; }
  done(text = "Fini.") { return this.feed({ type: "result", turnId: this.turn, ok: true, text } as unknown as Frame); }
  plan(options: Parameters<typeof threadPlan>[2] = {}) { return show(threadPlan(this.state.thread, this.state.cells, options)); }
}

/** Le plan en clair : « titre[cellules] » par étape, « worked(…) » ou « earlier(…) » par groupe, sinon la sorte d'élément. */
function show(entries: Entry[]): string[] {
  return entries.map(entry => entry.kind === "item" ? entry.item.kind
    : entry.kind === "step" ? `${entry.step.title ?? "-"}[${entry.step.cells.map(cell => cell.number).join(",")}]`
    : `${entry.label}(${show(entry.entries).join(" ")})`);
}

test("le titre d'une étape est la dernière ligne en gras de la réflexion, jamais un morceau ni de la prose", () => {
  assert.equal(stepTitle("**Running npm run check**"), "Running npm run check");
  assert.equal(stepTitle("**Reading files**\n\n**Comparing parsers**\n"), "Comparing parsers");
  assert.equal(stepTitle("**Comparing parsers**\n\nThe second one reads less."), "Comparing parsers");
  assert.equal(stepTitle("**Running npm"), undefined, "un titre encore incomplet n'est pas montré");
  assert.equal(stepTitle("The **second** parser is faster."), undefined);
  assert.equal(stepTitle("**a** and **b**"), undefined);
  assert.equal(stepTitle(`**${"long ".repeat(40)}**`), undefined, "une phrase entière en gras n'est pas un titre");
  assert.equal(stepTitle(""), undefined);
});

test("une étape réunit un titre et les cellules sans titre qui le suivent ; sans titre, chaque cellule est la sienne", () => {
  const live = new Live().ask("Vérifie").cell("a").cell("b").think("**Running checks**").cell("c").cell("d").think("**Fixing types**").cell("e");
  assert.deepEqual(live.plan({ live: true }), ["user", "-[1]", "-[2]", "Running checks[3,4]", "Fixing types[5]"]);
});

test("un texte écrit entre le titre et la cellule du même message ne prive pas la cellule de son nom", () => {
  const live = new Live().ask("Vérifie").cell("a").think("**Running checks**").say("Je lance la suite.");
  assert.deepEqual(live.plan({ live: true }), ["user", "worked(-[1] Running checks[])", "assistant"]);
  live.cell("b").cell("c");
  assert.deepEqual(live.plan({ live: true }), ["user", "-[1]", "assistant", "Running checks[2,3]"]);
  live.think("**Summing up**").say("Tout passe.").done("Tout passe.");
  assert.deepEqual(live.plan(), ["user", "worked(-[1] assistant Running checks[2,3] Summing up[])", "assistant"]);
});

test("une réflexion sans titre accompagne sa seule cellule, et un titre répété prolonge son étape", () => {
  const live = new Live().ask("Vérifie").think("Je compare les deux parseurs.").cell("a").cell("b").think("**Testing**").cell("c").think("**Testing**").cell("d");
  assert.deepEqual(live.plan({ live: true }), ["user", "-[1]", "-[2]", "Testing[3,4]"]);
});

test("pendant le tour, l'étape en cours et les quatre précédentes restent visibles, les autres se replient", () => {
  const live = new Live().ask("Vérifie").cells(9);
  assert.deepEqual(live.plan({ live: true }), ["user", "earlier(-[1] -[2] -[3] -[4])", "-[5]", "-[6]", "-[7]", "-[8]", "-[9]"]);
  assert.deepEqual(new Live().ask("Vérifie").cells(6).plan({ live: true }), ["user", "-[1]", "-[2]", "-[3]", "-[4]", "-[5]", "-[6]"],
    "une seule étape plus ancienne ne mérite pas un groupe");
});

test("une étape dépliée par la personne ne disparaît pas dans le groupe des précédentes", () => {
  const live = new Live().ask("Vérifie").cells(9);
  const keys = threadPlan(live.state.thread, live.state.cells, { live: true }).flatMap(entry => entry.kind === "fold" ? entry.entries : [entry]);
  const third = keys.flatMap(entry => entry.kind === "step" ? entry.step.cells : []).find(cell => cell.number === 3)!.key;
  assert.deepEqual(live.plan({ live: true, opened: { [third]: true } }), ["user", "earlier(-[1] -[2])", "-[3]", "-[4]", "-[5]", "-[6]", "-[7]", "-[8]", "-[9]"]);
});

test("pendant le tour, un texte de l'agent ou une réorientation replie le travail qui le précède", () => {
  const live = new Live().ask("Vérifie").cells(3).say("Je passe aux tests.").cells(2).steer("Plus vite").cells(1);
  assert.deepEqual(live.plan({ live: true }), ["user", "worked(-[1] -[2] -[3])", "assistant", "worked(-[4] -[5])", "user", "-[6]"]);
});

test("le tour fini ne laisse que les messages, une ligne par bloc de travail et la réponse", () => {
  const live = new Live().ask("Vérifie").cells(3).say("Je passe aux tests.").cells(2).steer("Plus vite").cells(2).say("Fini.").done();
  assert.deepEqual(live.plan(), ["user", "worked(worked(-[1] -[2] -[3]) assistant worked(-[4] -[5]))", "user", "worked(-[6] -[7])", "assistant"]);
});

test("un bloc d'une seule étape se montre sans groupe", () => {
  assert.deepEqual(new Live().ask("Vérifie").cell("a").say("Fini.").done().plan(), ["user", "-[1]", "assistant"]);
});

test("la dernière réponse reste visible même si un agent rend son travail après elle", () => {
  const live = new Live().ask("Vérifie").cells(2).event("worker_created", { name: "relecteur" }, "child:1").say("Fini.").event("agent_settled", { status: "done" }, "child:1").done();
  assert.deepEqual(live.plan(), ["user", "worked(-[1] -[2] delegation)", "assistant", "handoff"]);
});

test("un échec, un widget et une question ne se replient jamais", () => {
  const live = new Live().ask("Vérifie").cells(2)
    .feed({ type: "widget", op: "open", widget: { id: "w1", agentId: "main", cellId: "c2", title: "Suivi", html: "", data: null, version: 1, pinned: false } } as unknown as Frame)
    .cells(2).feed({ type: "user", event: { type: "question", id: "q1", text: "Lequel ?", options: [] } } as unknown as Frame)
    .cells(2).event("turn_failed", { reason: excerpt("Refus") });
  assert.deepEqual(live.plan(), ["user", "worked(-[1] -[2])", "widget", "worked(-[3] -[4])", "question", "worked(-[5] -[6])", "failure"]);
});

test("l'avis de sauvegarde se range dans le travail en cours, un échec de sauvegarde reste visible", () => {
  const saved = new Live().ask("Vérifie").cells(2).event("resume_save_failed", { transcriptSaved: true }).cells(2).say("Fini.").done();
  assert.deepEqual(saved.plan(), ["user", "worked(-[1] -[2] note -[3] -[4])", "assistant"]);
  const after = new Live().ask("Vérifie").cells(2).say("Fini.").done().event("resume_save_failed", { transcriptSaved: true });
  assert.deepEqual(after.plan(), ["user", "worked(-[1] -[2])", "assistant", "note"]);
  const lost = new Live().ask("Vérifie").cells(2).event("resume_save_failed", { turns: 1 }).cells(2).say("Fini.").done();
  assert.deepEqual(lost.plan(), ["user", "worked(-[1] -[2])", "note", "worked(-[3] -[4])", "assistant"]);
});

test("le groupe compte ses cellules, ses agents, ses échecs et sa durée", () => {
  const live = new Live().ask("Vérifie").cell("a", { seconds: 30 }).cell("b", { error: true })
    .event("worker_created", { name: "relecteur" }, "child:1").event("agent_settled", { status: "done" }, "child:1").cell("c").say("Fini.").done();
  const fold = threadPlan(live.state.thread, live.state.cells).find(entry => entry.kind === "fold");
  assert.ok(fold?.kind === "fold");
  const { ms, ...facts } = fold.facts;
  assert.deepEqual(facts, { cells: 3, agents: 1, failed: 1, running: 0 });
  // Du début de la cellule 1 à la fin de la cellule 3 : 30 s d'attente et douze événements d'une seconde.
  assert.equal(ms, 42_000);
});

test("la page se redessine quand le titre arrive dans une réflexion déjà affichée", () => {
  const store = createStore();
  let drawn = 0;
  store.page.subscribe(() => { drawn++; });
  const update = (thinking: string) => store.receive({ type: "agent", agentId: "main", event: { type: "message_update", message: { role: "assistant", content: [{ type: "thinking", thinking }] } } } as unknown as Frame);
  store.receive(hello);
  update("**Running");
  const before = drawn;
  update("**Running npm");
  assert.equal(drawn, before, "un morceau de plus ne redessine pas toute la page");
  update("**Running npm run check**");
  assert.equal(drawn, before + 1);
});

test("les durées des groupes se lisent d'un coup d'œil", () => {
  assert.deepEqual([400, 1400, 59_400, 60_000, 659_000, 3_900_000].map(roughDuration), ["1 s", "1 s", "59 s", "1 min", "10 min", "1 h 05"]);
});
