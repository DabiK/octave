import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { DiscoverySettings } from "../pages/settings-discovery.ts";
import { controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const discovery = (world: OctaveWorld) => new DiscoverySettings(world.app.page);

Given("Ollama indisponible à la première tentative", function (this: OctaveWorld) {
  controlOf(this).failDiscoveryOnce = true;
});
When("j'ouvre les réglages de Discover", async function (this: OctaveWorld) {
  await discovery(this).open(this.app);
});
Then("Discover annonce son modèle local facultatif avant toute activation", async function (this: OctaveWorld) {
  const { panel, status, action } = discovery(this);
  await expect(status).toHaveText("Off");
  await expect(panel).toContainText("Ollama");
  await expect(panel).toContainText("EmbeddingGemma 300M");
  await expect(panel).toContainText("622 MB");
  await expect(action).toHaveText("Install and enable");
});
When("je lance l'installation de Discover", async function (this: OctaveWorld) {
  await discovery(this).action.click();
});
Then("Discover montre une installation en cours sans permettre de la relancer", async function (this: OctaveWorld) {
  const { status, action } = discovery(this);
  await expect(status).toHaveText("Installing…");
  await expect(action).toBeDisabled();
});
When("le moteur termine l'installation de Discover", function (this: OctaveWorld) {
  this.engine.open("Discover");
});
Then("Discover est activé pour les prochaines sessions", async function (this: OctaveWorld) {
  const { panel, status, action, error } = discovery(this);
  await expect(status).toHaveText("On");
  await expect(panel).toContainText("new and resumed sessions");
  await expect(action).toHaveText("Disable");
  await expect(error).toHaveCount(0);
});
When("je désactive Discover", async function (this: OctaveWorld) {
  await discovery(this).action.click();
});
Then("Discover est désactivé et indique que le modèle local est conservé", async function (this: OctaveWorld) {
  const { panel, status, action } = discovery(this);
  await expect(status).toHaveText("Off");
  await expect(panel).toContainText("keeps the model");
  await expect(action).toBeEnabled();
});
Then("Discover reste désactivé et indique comment relancer Ollama", async function (this: OctaveWorld) {
  const { status, error, action } = discovery(this);
  await expect(error).toContainText("Start Ollama");
  await expect(status).toHaveText("Off");
  await expect(action).toHaveText("Retry installation");
});
When("je réessaie l'installation de Discover", async function (this: OctaveWorld) {
  await discovery(this).action.click();
});
When("je quitte la rubrique Discover", async function (this: OctaveWorld) {
  await discovery(this).section("Appearance").click();
});
When("Discover est activé depuis une autre session", function (this: OctaveWorld) {
  controlOf(this).discoveryEnabled = true;
});
When("je reviens dans la rubrique Discover", async function (this: OctaveWorld) {
  await discovery(this).section("Discover").click();
});
