import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { threadPlan } from "../gui/src/store/steps.ts";
import type { AppState } from "../gui/src/store/state.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { SessionLog } from "../src/session-log.ts";

type Block = { type: "thinking"; thinking: string; redacted?: boolean } | { type: "text"; text: string };

/** Page branchée au vrai hub : ses trames passent par le vrai décodage et le vrai réducteur. `cut` : la connexion tombe, la page garde son état. */
class Page implements EnginePeer {
  readonly state: AppState = initialState();
  readonly types: string[] = [];
  raw = "";
  cut = false;
  send(json: string) {
    if (this.cut) return;
    this.raw += json;
    const frame = parseFrame(json);
    assert.ok(frame, `trame illisible : ${json.slice(0, 80)}`);
    this.types.push(frame.type);
    reduce(this.state, frame);
  }
  close() {}
  buffered() { return 0; }
  /** Le fil en clair : « titre[cellules] » par étape, sinon la sorte de l'élément. */
  lines(agentId = "main") {
    const items = agentId === "main" ? this.state.thread : this.state.conversations[agentId] ?? [];
    return threadPlan(items, this.state.cells, { live: true }).map(entry => entry.kind === "item" ? entry.item.kind
      : entry.kind === "step" ? `${entry.step.title ?? "-"}[${entry.step.cells.map(cell => cell.code).join(",")}]` : entry.label);
  }
}

/** Agents simulés, journalisés puis relayés dans l'ordre de la vraie session (`src/cli.ts`). */
function engine(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-titres-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-essai", environment: {}, secrets: ["valeur-secrete-123"] } as never);
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: async () => "" } as never, log);
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const emit = (event: unknown, agentId = "main") => {
    if (!listeners.has(agentId)) {
      const all: ((event: unknown) => void)[] = [];
      listeners.set(agentId, all);
      const agent = { subscribe(listener: (event: unknown) => void) { all.push(listener); return () => {}; } } as never;
      log.onAgent(agent, agentId);
      hub.onAgent(agent, agentId);
    }
    for (const listener of listeners.get(agentId)!) listener(event);
  };
  let tools = 0;
  return {
    hub, log,
    journal: () => readFileSync(log.path, "utf8"),
    ask: (text: string) => emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } }),
    start: (agentId?: string) => emit({ type: "message_start", message: { role: "assistant", content: [] } }, agentId),
    update: (content: Block[], agentId?: string) => emit({ type: "message_update", message: { role: "assistant", content } }, agentId),
    end: (content: Block[], agentId?: string) => emit({ type: "message_end", message: { role: "assistant", content, stopReason: "toolUse" } }, agentId),
    cell(code: string, agentId?: string) {
      const toolCallId = `t${++tools}`;
      emit({ type: "tool_execution_start", toolCallId, toolName: "python_repl", args: { code } }, agentId);
      emit({ type: "tool_execution_end", toolCallId, toolName: "python_repl", isError: false }, agentId);
    },
  };
}
const named = (title: string): Block[] => [{ type: "thinking", thinking: `**${title}**` }];

test("une page ouverte ou rechargée en plein tour retrouve le nom des étapes, même passées sans aucune page", t => {
  const { hub, ask, start, end, cell } = engine(t);
  ask("Vérifie");
  start(); end(named("Reading files")); cell("b"); cell("c");
  start(); end([...named("Running checks"), { type: "text", text: "Je lance la suite." }]); cell("d");
  const page = new Page();
  hub.attach(page);
  assert.deepEqual(page.lines(), ["user", "Reading files[b,c]", "assistant", "Running checks[d]"]);
  start(); end(named("Fixing types")); cell("e");
  const reloaded = new Page();
  hub.attach(reloaded);
  assert.deepEqual(reloaded.lines(), page.lines(), "la page rechargée montre le même fil que celle restée ouverte");
});

test("une coupure ne double ni ne perd une étape, qu'elle tombe avant, pendant ou après son message", t => {
  for (const moment of ["avant", "pendant", "après"] as const) {
    const { hub, log, ask, start, update, end, cell } = engine(t);
    const page = new Page();
    hub.attach(page);
    ask("Vérifie"); start(); end(named("Reading files")); cell("a");
    const cut = () => { page.cut = true; hub.detach(page); };
    if (moment === "avant") cut();
    start(); update([{ type: "thinking", thinking: "**Running" }]);
    if (moment === "pendant") cut();
    end(named("Running checks"));
    if (moment === "après") cut();
    cell("b");
    page.cut = false;
    hub.attach(page, page.state.lastSeq);
    assert.equal(page.state.lastSeq, log.lastSeq);
    assert.deepEqual(page.lines(), ["user", "Reading files[a]", "Running checks[b]"], `coupure ${moment} le message`);
  }
});

test("un message repris en direct après la coupure garde une seule étape", t => {
  const { hub, ask, start, update, end, cell } = engine(t);
  const page = new Page();
  hub.attach(page);
  ask("Vérifie"); start(); update([{ type: "thinking", thinking: "**Running" }]);
  hub.detach(page);
  hub.attach(page, page.state.lastSeq);
  assert.equal(page.types.includes("step_title"), false, "un message en cours n'a pas encore de nom à rendre");
  end(named("Running checks")); cell("a");
  assert.deepEqual(page.lines(), ["user", "Running checks[a]"]);
});

test("la prose lue avant la coupure reste, marquée incomplète, sous le nom retrouvé", t => {
  const { hub, ask, start, update, end, cell } = engine(t);
  const page = new Page();
  hub.attach(page);
  ask("Vérifie"); start(); update([{ type: "thinking", thinking: "Je lis le module.\n\n**Running" }]);
  page.cut = true; hub.detach(page);
  end([{ type: "thinking", thinking: "Je lis le module.\n\n**Running checks**\n\nSuite non vue." }]); cell("a");
  page.cut = false;
  hub.attach(page, page.state.lastSeq);
  assert.deepEqual(page.lines(), ["user", "Running checks[a]"]);
  const thought = page.state.thread.find(item => item.kind === "thinking");
  assert.ok(thought?.kind === "thinking");
  assert.deepEqual([thought.text, thought.partial, thought.live], ["Je lis le module.\n\n**Running checks**", true, false]);
});

test("le nom d'une étape de sous-agent revient dans sa conversation, à sa place", t => {
  const { hub, ask, start, end, cell } = engine(t);
  ask("Délègue");
  start(); start("child:1"); end(named("Waiting for the worker")); cell("m"); end(named("Reading the module"), "child:1"); cell("w", "child:1");
  const page = new Page();
  hub.attach(page);
  assert.deepEqual(page.lines(), ["user", "Waiting for the worker[m]"]);
  assert.deepEqual(page.lines("child:1"), ["Reading the module[w]"]);
});

test("le moteur ne garde que le titre, masqué : ni prose, ni bloc chiffré, et rien au journal", t => {
  const { hub, journal, ask, start, end, cell } = engine(t);
  ask("Vérifie");
  start(); end([{ type: "thinking", thinking: "**Comparing parsers**\n\nPensée privée détaillée." }]); cell("a");
  start(); end([{ type: "thinking", thinking: "Seulement de la prose privée." }]); cell("b");
  start(); end([{ type: "thinking", thinking: "**Titre chiffré**", redacted: true }]); cell("c");
  start(); end(named("Using valeur-secrete-123")); cell("d");
  const page = new Page();
  hub.attach(page);
  assert.equal(page.types.filter(type => type === "step_title").length, 2);
  assert.deepEqual(page.lines(), ["user", "Comparing parsers[a,b,c]", "Using [REDACTED][d]"]);
  assert.doesNotMatch(page.raw, /privée|chiffré|valeur-secrete/);
  assert.doesNotMatch(journal(), /Comparing parsers|Using|privée|chiffré|valeur-secrete/);
});
