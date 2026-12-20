import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { scrollAreaOf } from "../pages/scroll-area.ts";
import { ContextPanel } from "../pages/context-panel.ts";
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
