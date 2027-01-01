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

/**
 * Page branchée au vrai hub : ses trames passent par le vrai décodage et le vrai réducteur. `cut` : la connexion tombe, la page garde
 * son état. `cutAt` : elle tombe juste avant la première trame qui lui répond vrai.
 */
class Page implements EnginePeer {
  readonly replayJsonl: boolean;
  cutAt?: (json: string) => boolean;
  constructor(replayJsonl = false) { this.replayJsonl = replayJsonl; }
  readonly state: AppState = initialState();
  readonly types: string[] = [];
  raw = "";
  cut = false;
  send(json: string) {
    for (const line of this.replayJsonl ? json.split("\n") : [json]) {
      if (this.cutAt?.(line)) this.cut = true;
      if (this.cut) return;
      this.raw += line;
      const frame = parseFrame(line);
      assert.ok(frame, `trame illisible : ${line.slice(0, 80)}`);
      this.types.push(frame.type);
      reduce(this.state, frame);
    }
  }
  /** La connexion revient : la page reprend là où elle a lu le journal. */
  rejoin(hub: EngineHub) { hub.detach(this); this.cut = false; this.cutAt = undefined; hub.attach(this, this.state.lastSeq); }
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
  let tools = 0, calls = 0;
  return {
    hub, log,
    journal: () => readFileSync(log.path, "utf8"),
    ask: (text: string) => emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } }),
    /** Comme un vrai appel au modèle : il entre au journal avant que son message commence. */
    start: (agentId = "main") => {
      log.onTrace({ type: "model_input", callId: `m${++calls}`, purpose: "agent", agentId } as never);
      emit({ type: "message_start", message: { role: "assistant", content: [] } }, agentId);
    },
    worker: (agentId: string, name: string) => log.onTrace({ type: "child_admitted", agentId, parentAgentId: "main", depth: 1, name, kind: "spawn", model: "openai/gpt-essai", objective: "Relire" } as never),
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
  assert.match(page.raw, /"open":true,"title":null/, "un titre inachevé n'est pas encore un nom");
  assert.equal(page.state.thread.filter(item => item.kind === "thinking").length, 1);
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
  const connected = new Page();
  hub.attach(connected);
  ask("Vérifie");
  start(); end([{ type: "thinking", thinking: "**Comparing parsers**\n\nPensée privée détaillée." }]); cell("a");
  start(); end([{ type: "thinking", thinking: "Seulement de la prose privée." }]); cell("b");
  start(); end([{ type: "thinking", thinking: "**Titre chiffré**", redacted: true }]); cell("c");
  start(); end(named("Using valeur-secrete-123")); cell("d");
  const page = new Page(true);
  hub.attach(page);
  assert.equal(page.types.filter(type => type === "step_title").length, 3);
  assert.deepEqual(page.lines(), connected.lines(), "une réflexion sans titre ouvre son étape, comme en direct");
  assert.deepEqual(page.lines(), ["user", "Comparing parsers[a]", "-[b]", "-[c]", "Using [REDACTED][d]"]);
  assert.doesNotMatch(page.raw, /privée|chiffré|valeur-secrete/);
  assert.doesNotMatch(journal(), /Comparing parsers|Using|privée|chiffré|valeur-secrete/);
});

test("le titre relu passe par le même masque que le direct : même nom, et aucun secret", t => {
  for (const thinking of ["La configuration contient password:\n\n**hunter2-prod**", "**Testing Bearer authentication**", "**Reviewing authorization: middleware**", "**Checking password: rotation rules**\n\nSuite."]) {
    const { hub, ask, start, end, cell } = engine(t);
    const connected = new Page(), reloaded = new Page();
    hub.attach(connected);
    ask("Vérifie"); start(); end([{ type: "thinking", thinking }]); cell("a");
    hub.attach(reloaded);
    assert.deepEqual(reloaded.lines(), connected.lines(), thinking);
    assert.doesNotMatch(reloaded.raw, /hunter2/);
  }
});

test("un titre vu en direct revient même si la fin du message ne le contient plus : arrêt, ou nouvel essai sans réflexion", async t => {
  for (const finish of ["arrêt", "nouvel essai"] as const) {
    const { hub, ask, start, update, end, cell } = engine(t);
    const connected = new Page(), reloaded = new Page();
    hub.attach(connected);
    ask("Vérifie"); start(); end(named("Reading files")); cell("a");
    start(); update(named("Running checks"));
    await new Promise(resolve => setTimeout(resolve, 120));
    if (finish === "nouvel essai") update([{ type: "text", text: "Je lance." }]);
    end([]);
    if (finish === "nouvel essai") cell("b");
    hub.attach(reloaded);
    assert.match(connected.lines().join(), /Running checks/);
    assert.deepEqual(reloaded.lines(), connected.lines(), finish);
  }
});

test("une coupure entre l'événement du journal et la trame de fin du même message ne perd pas l'étape", t => {
  const { hub, ask, start, end, cell } = engine(t);
  const page = new Page();
  hub.attach(page);
  ask("Vérifie"); start(); end(named("Reading files")); cell("a");
  page.cutAt = json => json.includes('"message_end"');
  start(); end(named("Running checks")); cell("b");
  page.rejoin(hub);
  assert.deepEqual(page.lines(), ["user", "Reading files[a]", "Running checks[b]"]);
});

test("une coupure pendant la relecture ne double pas une étape déjà rendue", t => {
  const { hub, ask, start, end, cell, worker } = engine(t);
  ask("Vérifie"); start(); worker("child:1", "relecteur"); end(named("Running checks")); cell("b");
  const page = new Page(), whole = new Page();
  page.cutAt = json => json.includes('"assistant_message"');
  hub.attach(page);
  assert.equal(page.types.includes("step_title"), true, "le titre est arrivé avant la coupure");
  page.rejoin(hub);
  hub.attach(whole);
  assert.deepEqual(page.lines(), whole.lines());
  assert.equal(page.lines().filter(line => line.startsWith("Running checks")).length, 1);
});

test("une page rechargée pendant un message place son étape où il a commencé, avant ce qui est arrivé depuis", t => {
  const { hub, ask, start, end, cell, worker } = engine(t);
  const connected = new Page(), reloaded = new Page();
  hub.attach(connected);
  ask("Vérifie"); cell("a"); start(); worker("child:1", "relecteur");
  hub.attach(reloaded);
  end([...named("Summing up"), { type: "text", text: "Tout passe." }]);
  assert.deepEqual(connected.lines(), ["user", "-[a]", "Summing up[]", "delegation", "assistant"]);
  assert.deepEqual(reloaded.lines(), connected.lines());
});

test("une page qui arrive pendant un message montre tout de suite son étape, et la garde s'il finit sans sa réflexion", async t => {
  for (const finish of ["arrêt", "nouvel essai"] as const) {
    const { hub, ask, start, update, end, cell } = engine(t);
    const connected = new Page(), reloaded = new Page();
    hub.attach(connected);
    ask("Vérifie"); start(); end(named("Reading files")); cell("a");
    start(); update(named("Running checks"));
    await new Promise(resolve => setTimeout(resolve, 120));
    hub.attach(reloaded);
    assert.deepEqual(reloaded.lines(), ["user", "Reading files[a]", "Running checks[]"], "sans attendre la prochaine mise à jour");
    assert.ok(reloaded.state.thread.some(item => item.kind === "thinking" && item.live), "l'étape est encore en cours");
    if (finish === "nouvel essai") update([]);
    end([]);
    if (finish === "nouvel essai") cell("b");
    assert.deepEqual(reloaded.lines(), connected.lines(), finish);
    assert.match(reloaded.lines().join(), /Running checks/);
  }
});

test("où que tombe la coupure, la page revenue montre les mêmes étapes que celle restée connectée", t => {
  let seed = 11;
  const draw = (count: number) => (seed = seed * 48271 % 2147483647) % count;
  for (let run = 0; run < 120; run++) {
    const { hub, ask, start, update, end, cell, worker } = engine(t);
    const connected = new Page(), broken = new Page(run % 2 === 0);
    hub.attach(connected); hub.attach(broken);
    let frames = 0;
    const stop = draw(45);
    broken.cutAt = () => frames++ === stop;
    const back = 5 + draw(10);
    ask("Vérifie"); worker("child:1", "relecteur");
    for (let n = 0; n < 16; n++) {
      if (n === back) broken.rejoin(hub);
      const agentId = draw(4) ? "main" : "child:1";
      const content: Block[] = [named(`Step ${n}`), [{ type: "thinking", thinking: "Seulement de la prose." }] satisfies Block[], [], [{ type: "text", text: `Texte ${n}` }] satisfies Block[]][draw(4)]!;
      start(agentId); update(content, agentId); end(content, agentId);
      if (draw(3)) cell(`x${n}`, agentId);
    }
    for (const agentId of ["main", "child:1"]) assert.deepEqual(broken.lines(agentId), connected.lines(agentId), `tirage ${run}, trame ${stop}, ${agentId}`);
  }
});
