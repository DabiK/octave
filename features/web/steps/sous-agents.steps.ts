// Étapes de sous-agents.feature : agents lancés par la session dans le panneau Agents, délégations et remises du fil,
// conversation d'un worker. Les étapes « j'ouvre l'agent … », « la remise de … dit … » servent aussi à nouvel-essai.feature.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { AgentsView } from "../pages/agents.ts";
import { admitWorker, handIn, settleWorker } from "../support/workers.ts";
import { replyLive, runCell } from "../support/fil.ts";
import type { FakeEngine } from "../support/fake-engine.ts";
import type { OctaveWorld } from "../support/world.ts";

/** Agent lancé pendant le tour scripté, et ce qu'il fait avant la fin de ce tour. */
interface PlannedAgent {
  id: string;
  name: string;
  parent: string;
  kind: "spawn" | "fork";
  model: string;
  instruction?: string;
  cell?: boolean;
  /** Le worker délègue à son tour à `child`, puis répond `answer` et rend la main. */
  work?: { child: string; answer: string };
}

/** Plan du tour du principal : agents lancés dans l'ordre, puis réponse ; sans réponse, le tour reste ouvert. */
class DelegationPlan {
  readonly agents: PlannedAgent[] = [];
  answer?: string;

  constructor(world: OctaveWorld) {
    world.engine.turn = async (_prompt, engine) => {
      for (const agent of this.agents) this.run(engine, agent);
      if (this.reply) replyLive(engine, this.reply);
      if (this.answer !== undefined) return this.answer;
      await engine.wait("fin du tour");
      return "Tour terminé.";
    };
  }

  add(name: string, parent: string, kind: "spawn" | "fork", model: string): PlannedAgent {
    const agent: PlannedAgent = { id: `child:${this.agents.length + 1}`, name, parent, kind, model };
    this.agents.push(agent);
    return agent;
  }

  byName(name: string): PlannedAgent {
    const agent = this.agents.find(item => item.name === name);
    if (!agent) throw new Error(`Agent absent du plan : ${name}`);
    return agent;
  }

  /** Le principal répond sans remise : son tour reste ouvert sur ses agents. */
  reply?: string;

  private depth(agent: PlannedAgent): number {
    return agent.parent === "principal" ? 1 : this.depth(this.byName(agent.parent)) + 1;
  }

  private run(engine: FakeEngine, agent: PlannedAgent): void {
    const parent = agent.parent === "principal" ? "main" : this.byName(agent.parent).id;
    const depth = this.depth(agent);
    admitWorker(engine, { id: agent.id, name: agent.name, parent, depth, kind: agent.kind, model: agent.model, objective: agent.instruction ?? "" });
    if (agent.instruction) engine.userMessage(agent.instruction, agent.id);
    if (agent.cell) engine.cell(`print(${JSON.stringify(agent.name)})`, { stdout: `${agent.name}\n` }, agent.id);
    if (!agent.work) return;
    const child = `${agent.id}/1`;
    admitWorker(engine, { id: child, name: agent.work.child, parent: agent.id, depth: depth + 1 });
    settleWorker(engine, child, { status: "done", durationMs: 800, resultStatus: "done" });
    engine.assistantMessage(agent.work.answer, agent.id);
    settleWorker(engine, agent.id, { status: "done", durationMs: 2400, resultStatus: "done" });
  }
}

const plans = new WeakMap<OctaveWorld, DelegationPlan>();
const plan = (world: OctaveWorld) => {
  let found = plans.get(world);
  if (!found) plans.set(world, found = new DelegationPlan(world));
  return found;
};
const view = (world: OctaveWorld) => new AgentsView(world.app);
export const idOf = (world: OctaveWorld, name: string) => plan(world).byName(name).id;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

Given("un principal qui lance pendant son tour :", function (this: OctaveWorld, table: DataTable) {
  for (const row of table.hashes()) {
    const kind = row["sorte"] === "branche" ? "fork" : "spawn";
    plan(this).add(row["agent"]!, row["lancé par"]!, kind, row["modèle"]!);
  }
});

Given("l'agent {texte} qui exécute une cellule pendant ce tour", function (this: OctaveWorld, name: string) {
  plan(this).byName(name).cell = true;
});

Given("un principal qui délègue à {texte} la consigne {texte}", function (this: OctaveWorld, name: string, instruction: string) {
  plan(this).add(name, "principal", "spawn", "openai/gpt-essai").instruction = instruction;
});

Given("l'agent {texte} qui exécute une cellule, délègue à {texte}, puis répond {texte}", function (this: OctaveWorld, name: string, child: string, answer: string) {
  const agent = plan(this).byName(name);
  agent.cell = true;
  agent.work = { child, answer };
});

Given("un principal qui répond ensuite {texte}", function (this: OctaveWorld, answer: string) {
  plan(this).answer = answer;
});

Given("un principal qui répond longuement de {texte} à {texte}, puis attend ses agents", function (this: OctaveWorld, start: string, end: string) {
  // Plus long que l'extrait du journal : le texte complet n'arrive que par le direct, le tour n'étant pas fini.
  plan(this).reply = `${start} : ${"chaque agent lit une partie du dépôt. ".repeat(130)}${end}`;
});

When("le modèle du principal est rappelé", function (this: OctaveWorld) {
  this.engine.trace({ type: "model_input", agentId: "main", callId: "rappel", purpose: "agent" } as never);
});

When("le principal répond {texte}", function (this: OctaveWorld, answer: string) {
  replyLive(this.engine, answer);
});

When("je recharge la page pendant le tour", async function (this: OctaveWorld) {
  await this.app.reloadDuringTurn();
});

When("l'agent {texte} exécute une cellule", function (this: OctaveWorld, name: string) {
  void runCell(this.engine, { code: "pytest()", agentId: idOf(this, name), gate: "cellule de l'agent" });
});

When("l'agent {texte} remet un travail complet avec les vérifications {texte} et {texte}, et {texte} à suivre",
  function (this: OctaveWorld, name: string, first: string, second: string, remaining: string) {
    const id = idOf(this, name);
    handIn(this.engine, id, { status: "done", artifact: "ok", checks: [first, second], remaining: [remaining] });
    settleWorker(this.engine, id, { status: "done", durationMs: 4200, resultStatus: "done" });
  });

When("l'agent {texte} échoue", function (this: OctaveWorld, name: string) {
  settleWorker(this.engine, idOf(this, name), { status: "error", durationMs: 600, resultStatus: null });
});

When("j'ouvre l'agent {texte} dans le panneau Agents", async function (this: OctaveWorld, name: string) {
  await view(this).delegation(name).waitFor();
  await view(this).openList();
  await view(this).row(name).click();
});

Then("le panneau liste {texte}, {texte} et {texte}", async function (this: OctaveWorld, a: string, b: string, c: string) {
  await expect(view(this).rowNames).toHaveText([a, b, c]);
});

Then("le panneau indique que {texte} vient de {texte}", async function (this: OctaveWorld, inner: string, outer: string) {
  await expect(view(this).row(inner)).toContainText(`From ${outer}`);
});

Then("le panneau montre {texte} à {texte}", async function (this: OctaveWorld, name: string, state: string) {
  await expect(view(this).rowState(name)).toHaveText(state);
});

Then("le panneau montre une cellule pour {texte}", async function (this: OctaveWorld, name: string) {
  await expect(view(this).row(name)).toContainText("1 cell");
});

Then("le fil montre la délégation à {texte} sur le modèle {texte}", async function (this: OctaveWorld, name: string, model: string) {
  const line = view(this).delegation(name);
  await expect(line).toBeVisible();
  await expect(line).toContainText(model);
});

Then("le fil montre la branche {texte} ouverte", async function (this: OctaveWorld, name: string) {
  await expect(view(this).delegation(name, "branche")).toBeVisible();
});

Then("la remise de {texte} dit {texte}", async function (this: OctaveWorld, name: string, text: string) {
  await expect(view(this).handoff(name)).toContainText(text);
});

Then("le panneau titre la conversation {texte}", async function (this: OctaveWorld, title: string) {
  await expect(view(this).title).toHaveText(title);
});

Then("la conversation de {texte} reste en lecture seule à côté de la saisie", async function (this: OctaveWorld, name: string) {
  await expect(view(this).title).toHaveText(name);
  await expect(view(this).readOnly).toBeVisible();
  await expect(this.app.composer.message).toBeVisible();
});

/** Ce que chaque sorte d'entrée affiche en tête, dans le fil. */
const ENTRY: Record<string, (text: string) => RegExp> = {
  message: text => new RegExp(`^${escape(text)}$`),
  consigne: text => new RegExp(`^${escape(text)}$`),
  cellule: number => new RegExp(`^Cell ${escape(number)}(?!\\d)`),
  "délégation": name => new RegExp(`^Delegated to ${escape(name)}`),
  remise: name => new RegExp(`^${escape(name)} (finished|failed|was cancelled)`),
  "réponse": text => new RegExp(escape(text)),
};

Then("le fil affiché montre dans l'ordre :", async function (this: OctaveWorld, table: DataTable) {
  const expected = table.hashes().map(row => {
    const pattern = ENTRY[row["entrée"]!];
    if (!pattern) throw new Error(`Sorte d'entrée inconnue : ${row["entrée"]}`);
    return pattern(row["texte"]!);
  });
  await expect(view(this).entries(table.hashes()[0]?.["entrée"] === "consigne")).toHaveText(expected);
  // Message, consigne et remise s'affichent par leur texte ; un lecteur d'écran les distingue par leur nom.
  for (const row of table.hashes()) {
    const text = row["texte"]!;
    if (row["entrée"] === "message") await expect(this.app.thread.userMessage(text)).toHaveCount(1);
    if (row["entrée"] === "consigne") await expect(view(this).instruction(text)).toHaveCount(1);
    if (row["entrée"] === "remise") await expect(view(this).handoff(text)).toHaveCount(1);
  }
});

Then("la capsule affiche en entier le nom du premier agent", async function (this: OctaveWorld) {
  const name = plan(this).agents[0]!.name;
  await expect(view(this).capsule).toContainText(name);
  expect(await view(this).fits(name)).toBe(true);
  await expect(this.app.sidebar.root).not.toContainText(name);
});

When("je clique sur la capsule des agents", async function (this: OctaveWorld) {
  await view(this).capsule.click();
});

When("je choisis la vue Agents", async function (this: OctaveWorld) {
  await view(this).openList();
});

When("je consulte le premier agent du panneau", async function (this: OctaveWorld) {
  await view(this).row(plan(this).agents[0]!.name).click();
});

When("je garde le brouillon {texte} dans la session", async function (this: OctaveWorld, draft: string) {
  await this.app.composer.message.fill(draft);
});

When("le premier agent remet un résultat partiel structuré", function (this: OctaveWorld) {
  const id = plan(this).agents[0]!.id;
  handIn(this.engine, id, { status: "partial", artifact: { answer: "**Une réservation** confirmée.", requests: 100 }, checks: ["pytest"], remaining: ["Timeout"] });
  settleWorker(this.engine, id, { status: "done", durationMs: 4200, resultStatus: "partial" });
});

Then("la conversation de l'agent affiche le résultat partiel mis en forme", async function (this: OctaveWorld) {
  const result = view(this).result;
  await expect(result).toContainText("Partial");
  await expect(view(this).emphasis).toHaveText("Une réservation");
  for (const part of ["requests", "100", "pytest", "Timeout"]) await expect(result).toContainText(part);
});

Then("la capsule des agents disparaît et le brouillon {texte} reste disponible", async function (this: OctaveWorld, draft: string) {
  await expect(view(this).capsule).toBeHidden();
  await expect(this.app.composer.message).toHaveValue(draft);
});

When("je ferme le panneau des agents", async function (this: OctaveWorld) {
  await this.app.closePanel.click();
});

When("le premier agent remet du texte en Markdown", function (this: OctaveWorld) {
  const id = plan(this).agents[0]!.id;
  handIn(this.engine, id, { status: "done", artifact: "**Installation terminée**", checks: [], remaining: [] });
  settleWorker(this.engine, id, { status: "done", resultStatus: "done" });
  this.engine.open("fin du tour");
});

When("j'ouvre la conversation depuis la remise de {texte}", async function (this: OctaveWorld, name: string) {
  await view(this).openHandoff(name);
});

Then("le résultat affiche en gras {texte}", async function (this: OctaveWorld, text: string) {
  await expect(view(this).emphasis).toHaveText(text);
});

When("le premier agent remet {texte} en restant disponible", function (this: OctaveWorld, answer: string) {
  handIn(this.engine, plan(this).agents[0]!.id, { status: "done", artifact: `**${answer}**`, checks: [], remaining: [] });
});

When("le premier agent reçoit une nouvelle consigne {texte}", async function (this: OctaveWorld, text: string) {
  this.engine.userMessage(text, plan(this).agents[0]!.id);
  await expect(view(this).instruction(text)).toBeVisible();
});

Then("le chat conserve les deux remises {texte} et {texte} dans cet ordre", async function (this: OctaveWorld, first: string, second: string) {
  await expect(view(this).emphasis).toHaveText([first, second]);
});

When("un sous-agent démarre dans la session en arrière-plan", function (this: OctaveWorld) {
  admitWorker(this.engine, { id: "child:1", name: "tests" });
});

Then("ses seuls sous-agents sont {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string) {
  await expect(view(this).childNames).toHaveText([first, second]);
});

Then("son sous-agent {texte} est à {texte}", async function (this: OctaveWorld, name: string, status: string) {
  await expect(view(this).child(name)).toContainText(status);
});

When("je descends dans la conversation du sous-agent {texte}", async function (this: OctaveWorld, name: string) {
  await view(this).child(name).click();
});

Then("le chemin des agents indique {texte} comme parent", async function (this: OctaveWorld, name: string) {
  await expect(view(this).parent(name)).toBeVisible();
});

When("je remonte à l'agent {texte}", async function (this: OctaveWorld, name: string) {
  await view(this).parent(name).click();
});
