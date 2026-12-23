import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { scrollAreaOf } from "../pages/scroll-area.ts";
import { ContextPanel } from "../pages/context-panel.ts";
import { admitWorker } from "../support/workers.ts";
import type { OctaveWorld } from "../support/world.ts";

When("j'agrandis le panneau de session", async function (this: OctaveWorld) {
  await this.app.expandPanel.click();
});

When("je réduis le panneau de session", async function (this: OctaveWorld) {
  await this.app.restorePanel.click();
});

When("je ferme le panneau de session", async function (this: OctaveWorld) {
  await this.app.closePanel.click();
});

Then("le panneau de session est à droite du fil", async function (this: OctaveWorld) {
  await this.app.checkPanelLayout(false);
});

Then("le panneau de session remplit l'espace à droite des conversations", async function (this: OctaveWorld) {
  await this.app.checkPanelLayout(true);
});

Then("le panneau du contexte tient entre les conversations et le panneau de session", async function (this: OctaveWorld) {
  const context = new ContextPanel(this.app.page);
  await expect(context.root).toBeInViewport({ ratio: 1 });
  await this.app.checkPanelLayout(false);
});

Then("la liste des conversations indique que la session est prête", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.ready).toBeVisible();
});

Then("le fil est défilé jusqu'en bas", async function (this: OctaveWorld) {
  await expect.poll(async () => {
    const area = await scrollAreaOf(this.app.thread.root);
    return area.content - area.height - area.top;
  }).toBeLessThanOrEqual(1);
});

Then("la zone de saisie reste accessible en défilant", async function (this: OctaveWorld) {
  await this.app.composer.message.scrollIntoViewIfNeeded();
  await expect(this.app.composer.message).toBeInViewport({ ratio: 1 });
});

Then("les raccourcis Cells et Workflows ne flottent plus dans le fil", async function (this: OctaveWorld) {
  await this.app.checkNoFloatingTools();
});

/** L'agent démarre, puis la page ouvre seule l'onglet Agents, avant que le geste n'atteigne sa cible. */
async function startAgent(world: OctaveWorld, name: string): Promise<void> {
  admitWorker(world.engine, { id: "child:1", name });
  await expect(world.app.tab("Agents")).toBeVisible();
}

Given("un agent {texte} qui démarre à l'instant où je vais ouvrir le panneau", async function (this: OctaveWorld, name: string) {
  await this.app.beforeNextGesture(this.app.openPanel, () => startAgent(this, name));
});

Given("un agent {texte} qui démarre à l'instant où je vais choisir la carte {texte}", async function (this: OctaveWorld, name: string, card: string) {
  await this.app.beforeNextGesture(this.app.card(card), () => startAgent(this, name));
});

When("j'ouvre le panneau de session", async function (this: OctaveWorld) {
  await this.app.openPanel.click();
});

When("je demande un nouvel onglet du panneau", async function (this: OctaveWorld) {
  await this.app.newTab.click();
});

When("je choisis la carte {texte}", async function (this: OctaveWorld, name: string) {
  await this.app.card(name).click();
});

When("je ferme l'onglet {texte} du panneau", async function (this: OctaveWorld, name: string) {
  await this.app.closeTab(name).click();
});

Then("le panneau propose ses cartes sans onglet ouvert", async function (this: OctaveWorld) {
  await this.app.checkCards();
});

Then("le panneau contient {int} onglet(s)", async function (this: OctaveWorld, count: number) {
  await expect(this.app.openTabs).toHaveCount(count);
});

Then("l'onglet actif du panneau est {texte}", async function (this: OctaveWorld, name: string) {
  await expect(this.app.tab(name)).toHaveAttribute("aria-current", "page");
});

When("je reviens à l'onglet précédent du panneau avec la flèche gauche", async function (this: OctaveWorld) {
  await this.app.previousTab();
});

When("je prépare la question {texte} dans l'aparté", async function (this: OctaveWorld, text: string) {
  await this.app.btwInput.fill(text);
});

Then("le brouillon de l'aparté contient {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.btwInput).toHaveValue(text);
});
