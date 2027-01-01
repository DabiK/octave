import assert from "node:assert/strict";
import test from "node:test";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { roughDuration } from "../gui/src/lib/format.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { imagesOf, keysOf, threadPlan } from "../gui/src/store/steps.ts";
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
  assert.deepEqual(live.plan({ live: true }), ["user", "-[1]", "Running checks[]", "assistant"], "le travail se replie quand la suite commence, pas avant");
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
  assert.deepEqual(live.plan({ live: true, opened: { [third]: true } }), ["user", "earlier(-[1] -[2] -[3] -[4])", "-[3]", "-[5]", "-[6]", "-[7]", "-[8]", "-[9]"]);
  live.cells(4);
  assert.deepEqual(live.plan({ live: true, opened: { [third]: true } }), ["user", "earlier(-[1] -[2] -[3] -[4] -[5] -[6] -[7] -[8])", "-[3]", "-[9]", "-[10]", "-[11]", "-[12]", "-[13]"],
    "les étapes fermées se replient de part et d'autre de celle qui est lue");
});

test("pendant le tour, les dernières étapes restent visibles à travers un texte ou une réorientation, et une seule se replie à la fois", () => {
  const live = new Live().ask("Vérifie").cells(4).say("Je passe aux tests.").cells(2).steer("Plus vite").cells(1);
  assert.deepEqual(live.plan({ live: true }), ["user", "earlier(-[1] -[2])", "-[3]", "-[4]", "assistant", "-[5]", "-[6]", "user", "-[7]"]);
  live.cells(2);
  assert.deepEqual(live.plan({ live: true }), ["user", "worked(-[1] -[2] -[3] -[4])", "assistant", "-[5]", "-[6]", "user", "-[7]", "-[8]", "-[9]"]);
  assert.deepEqual(live.plan({ live: true, waiting: true }).slice(3, 5), ["-[5]", "-[6]"], "une étape seule ne se groupe pas");
});

test("la ligne d'attente prend la place d'une étape, et la hauteur du fil ne change pas quand l'étape suivante arrive", () => {
  const live = new Live().ask("Vérifie").cells(8);
  const waiting = live.plan({ live: true, waiting: true });
  assert.deepEqual(waiting, ["user", "earlier(-[1] -[2] -[3] -[4])", "-[5]", "-[6]", "-[7]", "-[8]"]);
  live.cell("suivante", { open: true });
  const next = live.plan({ live: true, waiting: true });
  assert.deepEqual(next, ["user", "earlier(-[1] -[2] -[3] -[4])", "-[5]", "-[6]", "-[7]", "-[8]", "-[9]"]);
  assert.equal(next.length, waiting.length + 1, "la ligne d'attente laisse sa place à l'étape");
});

test("la cellule en cours reste visible quand une délégation, une question, un widget ou un avis arrive pendant qu'elle tourne", () => {
  const during: [string, (live: Live) => unknown][] = [
    ["delegation", live => live.event("worker_created", { name: "relecteur" }, "child:1")],
    ["question", live => live.feed({ type: "user", event: { type: "question", id: "q1", text: "Lequel ?", options: [] } } as unknown as Frame)],
    ["widget", live => live.feed({ type: "widget", op: "open", widget: { id: "w1", agentId: "main", cellId: "c3", title: "Suivi", html: "", data: null, version: 1, pinned: false } } as unknown as Frame)],
    ["note", live => live.event("resume_save_failed", { transcriptSaved: true })],
    ["user", live => live.steer("Plus vite")],
  ];
  for (const [kind, happen] of during) {
    const live = new Live().ask("Vérifie").cells(2).cell("longue", { open: true });
    happen(live);
    assert.deepEqual(live.plan({ live: true }), ["user", "-[1]", "-[2]", "-[3]", kind]);
  }
});

test("un message fait d'une réflexion, d'un texte et d'une cellule ne range pas chaque cellule seule dans un groupe", () => {
  const live = new Live().ask("Vérifie");
  for (const code of ["a", "b", "c"]) live.think("Je regarde.").say("Je continue.").cell(code);
  assert.deepEqual(live.plan({ live: true }), ["user", "-[]", "assistant", "-[1]", "-[]", "assistant", "-[2]", "-[]", "assistant", "-[3]"]);
  live.say("Fini.").done();
  assert.deepEqual(live.plan(), ["user", "worked(-[] assistant -[1] -[] assistant -[2] -[] assistant -[3])", "assistant"]);
});

test("entre deux étapes, une réflexion, un texte ou une coupure ne font ni ressortir ni rentrer une étape", () => {
  const live = new Live().ask("Vérifie").cells(8);
  const folded = ["user", "earlier(-[1] -[2] -[3] -[4])", "-[5]", "-[6]", "-[7]", "-[8]"];
  assert.deepEqual(live.plan({ live: true, waiting: true }), folded);
  live.event("model_started").message("message_start", "").message("message_update", "Je regarde le résultat");
  assert.deepEqual(live.plan({ live: true, waiting: true }), [...folded, "-[]"]);
  live.feed(hello);
  assert.deepEqual(live.plan({ live: true, waiting: true }), [...folded, "-[]"], "la coupure ne change rien");
  live.message("message_end", "Je regarde le résultat").cell("x9");
  assert.deepEqual(live.plan({ live: true, waiting: true }).slice(0, 2), ["user", "earlier(-[1] -[2] -[3] -[4] -[5])"]);
});

test("pendant un tour quelconque, une étape repliée ne ressort pas, rien ne se perd et une ligne ouverte reste visible", () => {
  const lines = (entries: Entry[]): string[] => [...new Set(entries.flatMap(entry => entry.kind === "fold" ? lines(entry.entries)
    : entry.kind === "item" ? [entry.key] : [...entry.step.thoughts.map(thought => thought.key), ...entry.step.cells.map(cell => cell.key)]))];
  let seed = 7;
  const draw = (count: number) => (seed = seed * 48271 % 2147483647) % count;
  for (let run = 0; run < 300; run++) {
    const live = new Live().ask("Vérifie"), opened: Record<string, boolean> = {};
    let folded = new Set<string>();
    const look = (moment: string, joins = false) => {
      const plan = threadPlan(live.state.thread, live.state.cells, { live: true, waiting: true, opened });
      assert.deepEqual(lines(plan).sort(), live.state.thread.map(item => item.kind === "cell" ? item.cell : item.key).sort(), moment);
      const shown = new Set(lines(plan.filter(entry => entry.kind !== "fold")));
      for (const key of Object.keys(opened)) assert.ok(shown.has(key), `${moment} : une ligne ouverte disparaît`);
      // Une cellule qui rejoint une étape déjà là retire la ligne d'attente sans en ajouter : la place revient à l'étape d'avant.
      if (!joins) assert.deepEqual([...folded].filter(key => shown.has(key)), [], `${moment} : une étape ressort`);
      folded = new Set(lines(plan.filter(entry => entry.kind === "fold")).filter(key => !shown.has(key)));
    };
    for (let n = 0; n < 14; n++) {
      const kind = draw(6), moment = `tirage ${run}, message ${n}, sorte ${kind}`;
      live.event("model_started").message("message_start", "");
      look(moment);
      const thinking = kind < 2 ? `**Step ${n}**` : kind === 2 ? "Je regarde le résultat" : "";
      if (thinking) { live.message("message_update", thinking); look(moment); }
      if (kind === 3) { live.say(`Texte ${n}`); look(moment); }
      live.message("message_end", thinking);
      if (kind === 4) live.event("worker_created", { name: `agent ${n}` }, `child:${n}`);
      look(moment);
      live.cell(`x${n}`, { open: true });
      look(moment, true);
      const cell = live.state.cellOrder.at(-1)!;
      live.event("cell_finished", { cellId: live.state.cells[cell]!.cellId, status: "ok" });
      look(moment);
      if (draw(8) === 0) opened[cell] = true;
    }
  }
});

/** Clés des lignes que la personne ouvrirait : la cellule n, ou le groupe qui commence à l'étape n. */
const cellKey = (live: Live, number: number) => Object.values(live.state.cells).find(cell => cell.number === number)!.key;
const foldOf = (live: Live, options: Parameters<typeof threadPlan>[2], first: number) =>
  threadPlan(live.state.thread, live.state.cells, options).find(entry => entry.kind === "fold" && keysOf(entry).includes(cellKey(live, first)))!.key;

test("un groupe ne s'ouvre jamais seul : une ligne que la personne lit reste dehors, pendant le tour puis à la fin", () => {
  const live = new Live().ask("Vérifie").cells(5);
  const opened = { [cellKey(live, 3)]: true };
  live.say("Je continue.").cells(5, 6);
  assert.deepEqual(live.plan({ live: true, opened }), ["user", "worked(-[1] -[2] -[3] -[4] -[5])", "-[3]", "assistant", "-[6]", "-[7]", "-[8]", "-[9]", "-[10]"]);
  live.say("Fini.").done();
  assert.deepEqual(live.plan({ opened }), ["user", "worked(worked(-[1] -[2] -[3] -[4] -[5]) -[3] assistant worked(-[6] -[7] -[8] -[9] -[10]))", "-[3]", "assistant"]);
  assert.deepEqual(live.plan(), ["user", "worked(worked(-[1] -[2] -[3] -[4] -[5]) assistant worked(-[6] -[7] -[8] -[9] -[10]))", "assistant"], "refermée, elle rentre dans le groupe");
});

test("un groupe ou une délégation ouverts par la personne le restent quand le tour se termine", () => {
  const live = new Live().ask("Vérifie").cell("a").say("Je continue.").cells(9);
  const earlier = foldOf(live, { live: true }, 2);
  live.say("Fini.").done();
  const shown = live.plan({ opened: { [earlier]: true } });
  assert.deepEqual(shown, ["user", "worked(-[1] assistant -[2] -[3] -[4] -[5] -[6] -[7] -[8] -[9] -[10])", "-[2]", "-[3]", "-[4]", "-[5]", "-[6]", "-[7]", "-[8]", "-[9]", "-[10]", "assistant"]);
  const whole = threadPlan(live.state.thread, live.state.cells).find(entry => entry.kind === "fold")!;
  assert.ok(keysOf(whole).includes(earlier), "ouvrir puis refermer le grand groupe oublie l'ouverture du petit");

  const two = new Live().ask("Vérifie").cells(9), first = foldOf(two, { live: true }, 1);
  two.say("Je continue.").cells(7);
  const reading = { [first]: true, [cellKey(two, 3)]: true };
  assert.deepEqual(two.plan({ live: true, opened: reading }).slice(0, 3), ["user", "worked(-[1] -[2] -[3] -[4] -[5] -[6] -[7] -[8] -[9])", "assistant"], "ouvrir une ligne ne coupe pas un groupe ouvert");
  two.say("Fini.").done();
  assert.deepEqual(two.plan({ opened: reading }).at(-2), "worked(-[1] -[2] -[3] -[4] -[5] -[6] -[7] -[8] -[9])", "le groupe ouvert reste sous celui du tour");

  const team = new Live().ask("Délègue").cells(2).event("worker_created", { name: "relecteur" }, "child:1").cells(2);
  const delegation = team.state.thread.find(item => item.kind === "delegation")!;
  team.say("Fini.").done();
  assert.deepEqual(team.plan({ opened: { [delegation.key]: true } }), ["user", "worked(worked(-[1] -[2]) delegation worked(-[3] -[4]))", "delegation", "assistant"]);
});

test("une étape nommée et sa réflexion en prose s'ouvrent séparément", () => {
  const live = new Live().ask("Vérifie").think("**Running checks**\n\nJe lance la suite.").cell("a");
  const keys = threadPlan(live.state.thread, live.state.cells, { live: true }).flatMap(keysOf);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 3, "étape, réflexion et cellule ont chacune leur clé");
});

test("la réponse reste visible si la personne arrête le tour pendant la réflexion suivante", () => {
  const live = new Live().ask("Vérifie").cells(2).event("worker_created", { name: "relecteur" }, "child:1").say("Fini.")
    .event("agent_settled", { status: "done" }, "child:1").think("**Checking the handoff**").event("turn_interrupted");
  assert.deepEqual(live.plan().slice(0, 5), ["user", "worked(-[1] -[2] delegation)", "assistant", "handoff", "Checking the handoff[]"]);
  const stopped = new Live().ask("Vérifie").cells(2).say("Je lance la suite.").cells(2).event("turn_interrupted");
  assert.deepEqual(stopped.plan().slice(0, 4), ["user", "worked(-[1] -[2])", "assistant", "worked(-[3] -[4])"], "le dernier texte aussi, même si du travail le suit");
  const asked = new Live().ask("Vérifie").cells(2).say("Je lance la suite.").cells(2).feed({ type: "user", event: { type: "question", id: "q1", text: "Lequel ?", options: [] } } as unknown as Frame).cells(2).say("Fini.").done();
  assert.deepEqual(asked.plan(), ["user", "worked(worked(-[1] -[2]) assistant worked(-[3] -[4]))", "question", "worked(-[5] -[6])", "assistant"], "un texte du travail se replie aussi avant une question");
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

test("un groupe montre chaque image une fois, dans l'ordre du fil, même celles d'une étape que la personne a ouverte", () => {
  const live = new Live().ask("Vérifie").think("**Drawing**").cell("a").think("**Checking**").cell("b").say("Je compare.").think("**Comparing**").cell("c").think("**Testing**").cell("d").say("Tout passe.").done();
  const show = (cellId: string, ...names: string[]) => { for (const name of names) live.feed({ type: "cell_image", agentId: "main", cellId, id: ++id, name, src: "data:," }); };
  let id = 0;
  show("c1", "1", "2", "3", "4");
  show("c4", "5");
  const images = (opened: Record<string, boolean>) => threadPlan(live.state.thread, live.state.cells, { opened }).flatMap(entry => entry.kind === "fold" ? [imagesOf(entry).map(image => image.name)] : []);
  const drawing = threadPlan(live.state.thread, live.state.cells).flatMap(keysOf).find(key => key.startsWith("step:"))!;
  assert.deepEqual(images({}), [["1", "2", "3", "4", "5"]]);
  assert.deepEqual(images({ [drawing]: true }), [["1", "2", "3", "4", "5"]]);
});

test("la durée d'un groupe va jusqu'à la fin de sa dernière cellule finie, même lancée plus tôt", () => {
  const live = new Live().ask("Vérifie").cell("longue", { open: true }).cell("b").wait(600).event("cell_finished", { cellId: "c1", status: "ok" }).say("Fini.").done();
  const fold = threadPlan(live.state.thread, live.state.cells).find(entry => entry.kind === "fold");
  assert.ok(fold?.kind === "fold" && fold.facts.ms !== undefined && fold.facts.ms > 600_000);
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
