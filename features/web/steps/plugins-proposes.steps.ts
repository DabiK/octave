// Étapes de plugins-proposes.feature : la carte d'un serveur proposé par l'agent et la réponse qu'il reçoit. La fenêtre d'ajout passe par plugins.steps.ts.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { stdioFixture } from "../../../tools/plugins/fixtures.ts";
import { PluginsPage } from "../pages/plugins.ts";
import { QuestionsPanel } from "../pages/questions.ts";
import { questionDesk } from "../support/questions.ts";
import { realBots } from "../support/real-bots.ts";
import type { OctaveWorld } from "../support/world.ts";

const panel = (world: OctaveWorld) => new QuestionsPanel(world.app.page);
/** Ce que l'agent a reçu en réponse à ses propositions, dans l'ordre. */
const heard = new WeakMap<OctaveWorld, string[]>();

function proposes(world: OctaveWorld, prefix: string, server: string | (() => Promise<string>), reason?: string): void {
  const desk = questionDesk(world), answers: string[] = [];
  heard.set(world, answers);
  world.engine.turn = async () => {
    const answer = await desk.wait(desk.propose(typeof server === "string" ? server : await server(), reason));
    answers.push(answer);
    return `${prefix} ${answer}`;
  };
}
const address = (world: OctaveWorld) => async () => (await realBots(world).simulateVendor()).url;

Given("un agent qui propose cet éditeur pour {texte}, puis répond {texte} suivi de ma décision",
  function (this: OctaveWorld, reason: string, prefix: string) { proposes(this, prefix, address(this), reason); });
Given("un agent qui propose cet éditeur avec une clé à remplir, puis répond {texte} suivi de ma décision", function (this: OctaveWorld, prefix: string) {
  proposes(this, prefix, async () => JSON.stringify({ mcpServers: { acme: { url: await address(this)(), headers: { "X-API-Key": "${ACME_KEY}" } } } }));
});
Given("un agent qui propose cet éditeur avec un réglage {texte} à {texte}, puis répond {texte} suivi de ma décision", function (this: OctaveWorld, header: string, value: string, prefix: string) {
  proposes(this, prefix, async () => JSON.stringify({ mcpServers: { acme: { url: await address(this)(), headers: { "X-API-Key": "${ACME_KEY}", [header]: value } } } }));
});
Given("mes plugins enregistrés sont illisibles", function (this: OctaveWorld) { realBots(this).damage(); });
Given("un agent qui propose un programme de notes, puis répond {texte} suivi de ma décision",
  function (this: OctaveWorld, prefix: string) { proposes(this, prefix, JSON.stringify({ mcpServers: { "city-notes": { ...stdioFixture, allowedTools: undefined } } })); });
Given("un agent qui propose {texte}, puis répond {texte} suivi de ma décision", function (this: OctaveWorld, server: string, prefix: string) { proposes(this, prefix, server); });
Given("un agent qui propose cet éditeur, puis attend la fin de son tour", function (this: OctaveWorld) {
  const desk = questionDesk(this);
  this.engine.turn = async (_prompt, engine) => {
    desk.propose(await address(this)());
    await engine.wait("fin du tour");
    desk.expireAll();
    return "Tour terminé.";
  };
});
Given("un agent qui propose {texte}, puis {texte} à une autre adresse", function (this: OctaveWorld, server: string, name: string) {
  const desk = questionDesk(this);
  this.engine.turn = async (_prompt, engine) => {
    desk.propose(server);
    desk.propose(JSON.stringify({ mcpServers: { [name]: { url: "https://mcp.ailleurs.example/mcp" } } }));
    await engine.wait("fin du tour");
    return "Tour terminé.";
  };
});

Then("la conversation propose {texte}", async function (this: OctaveWorld, title: string) { await expect(panel(this).question(title)).toBeVisible(); });
Then("la conversation propose {texte} pour {texte}", async function (this: OctaveWorld, title: string, reason: string) {
  await expect(panel(this).question(title)).toContainText(reason);
});
Then("la proposition montre l'adresse de cet éditeur", async function (this: OctaveWorld) { await expect(panel(this).proposal).toContainText(await address(this)()); });
Then("la proposition prévient {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).proposal).toContainText(text); });
Then("la proposition n'a pas de bouton {texte}", async function (this: OctaveWorld, name: string) { await expect(panel(this).option(name)).toHaveCount(0); });
When("je réponds {texte} à la proposition", async function (this: OctaveWorld, name: string) { await panel(this).option(name).click(); });
When("j'écris {texte} à la place", async function (this: OctaveWorld, text: string) { await panel(this).answerFreely(text); });
Then("l'agent n'a jamais reçu ma clé", async function (this: OctaveWorld) {
  expect(heard.get(this)).toEqual(["Connected as server."]);
  await expect(new PluginsPage(this.app.page).page.locator("body")).not.toContainText("demo-local");
});
When("je retire {texte} à la session ouverte", async function (this: OctaveWorld, name: string) { await new PluginsPage(this.app.page).thisSession(name).click(); });
Then("la session ouverte peut utiliser {texte}", async function (this: OctaveWorld, name: string) {
  const page = new PluginsPage(this.app.page);
  await page.open(name);
  await expect(page.thisSession(name)).toBeChecked();
});
Then("la fenêtre propose d'ajouter la session ouverte à celles déjà autorisées", async function (this: OctaveWorld) {
  const page = new PluginsPage(this.app.page);
  await expect(page.scope("“Voyage” and the sessions already allowed")).toBeChecked();
  await expect(page.scope(/^The sessions already allowed/)).toHaveCount(0);
});
Then("aucun plugin n'est enregistré", async function (this: OctaveWorld) { await expect.poll(() => realBots(this).saved()).toEqual([]); });
Then("{int} plugin(s) est/sont enregistré(s)", async function (this: OctaveWorld, count: number) { expect(await realBots(this).saved()).toHaveLength(count); });
