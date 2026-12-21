import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { WorkerSettings } from "../pages/settings-workers.ts";
import type { OctaveWorld } from "../support/world.ts";

const workers = (world: OctaveWorld) => new WorkerSettings(world.app.page);
const deepseek = "opencode-go/deepseek-v4.1-flash";
When("j'ouvre la sélection des modèles des workers", async function (this: OctaveWorld) {
  await workers(this).open(this.app);
});
Then("les trois modèles connectés sont autorisés par défaut", async function (this: OctaveWorld) {
  const page = workers(this);
  await expect(page.panel).toContainText("3 of 3 selected");
  await expect(page.model(deepseek)).toBeChecked();
  await expect(page.save).toBeDisabled();
});
When("j'exclus DeepSeek de la sélection automatique et j'enregistre globalement", async function (this: OctaveWorld) {
  const page = workers(this);
  await page.search.fill("deepseek");
  await expect(page.model("openai/gpt-essai")).toHaveCount(0);
  await page.model(deepseek).uncheck();
  await page.save.click();
});
Then("le filtre global des workers est enregistré", async function (this: OctaveWorld) {
  await expect(workers(this).status).toHaveText("Saved globally");
});
When("je quitte puis rouvre la sélection des modèles des workers", async function (this: OctaveWorld) {
  await workers(this).reopen();
});
Then("les deux modèles ChatGPT restent cochés et DeepSeek reste exclu", async function (this: OctaveWorld) {
  const page = workers(this);
  for (const id of ["openai/gpt-essai", "openai/gpt-essai-pro"]) await expect(page.model(id)).toBeChecked();
  await expect(page.model(deepseek)).not.toBeChecked();
  await expect(page.save).toBeDisabled();
});
When("je vide la sélection des modèles des workers", async function (this: OctaveWorld) {
  await workers(this).clear.click();
});
Then("le filtre des workers annonce l'héritage du parent", async function (this: OctaveWorld) {
  await expect(workers(this).panel).toContainText("Workers will inherit the parent.");
});
When("je rétablis tous les modèles des workers et j'enregistre globalement", async function (this: OctaveWorld) {
  const page=workers(this);
  await page.all.click();
  await page.save.click();
  await expect(page.status).toHaveText("Saved globally");
});

When("j’autorise les autres fournisseurs puis prépare une exclusion de modèle", async function (this: OctaveWorld) {
  const page = workers(this);
  await page.otherProviders.check();
  await page.save.click();
  await expect(page.status).toHaveText("Saved globally");
  await page.model(deepseek).uncheck();
});
When("je révoque cette autorisation dans une autre fenêtre", async function (this: OctaveWorld) {
  const second = await WorkerSettings.secondWindow(this.context!, this.gui!.mintLink("principal"));
  await expect(second.otherProviders).toBeChecked();
  await second.otherProviders.uncheck();
  await second.save.click();
  await expect(second.status).toHaveText("Saved globally");
});
Then("la première fenêtre refuse d’écraser les nouveaux réglages", async function (this: OctaveWorld) {
  const page = workers(this);
  await expect(page.status).toContainText("changed elsewhere", {timeout:3000});
  await expect(page.save).toBeDisabled();
});
When("j’abandonne mes modifications du filtre", async function (this: OctaveWorld) {
  await workers(this).discard.click();
});
Then("les autres fournisseurs restent désactivés et les trois modèles sont cochés", async function (this: OctaveWorld) {
  const page = workers(this);
  await expect(page.otherProviders).not.toBeChecked();
  await expect(page.panel).toContainText("3 of 3 selected");
  await expect(page.model(deepseek)).toBeChecked();
});
