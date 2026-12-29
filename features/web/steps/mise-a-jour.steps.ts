import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SettingsPage } from "../pages/settings.ts";
import type { OctaveWorld } from "../support/world.ts";

const settings = (world: OctaveWorld) => new SettingsPage(world.app.page);

Given("une fenêtre de bureau avec une mise à jour disponible", function (this: OctaveWorld) {
  this.beforeOpen = async page => {
    await page.addInitScript(() => {
      const before = "a".repeat(40), target = "b".repeat(40);
      Object.defineProperty(window, "octaveUpdates", { value: {
        version: async () => ({ version: "0.1.0", installed: before, head: before }),
        check: async () => ({ before, target }), install: async () => ({ cancelled: true }),
      } });
    });
  };
});

When("j'ouvre les mises à jour dans les réglages", async function (this: OctaveWorld) {
  await this.app.sidebar.settings.click();
  await settings(this).section("Updates").click();
});
Then("la version installée indique {texte}", async function (this: OctaveWorld, version: string) {
  await expect(settings(this).updates).toContainText(version);
});
When("je vérifie les mises à jour d’Octave", async function (this: OctaveWorld) {
  await settings(this).checkUpdates.click();
});
Then("les réglages proposent la mise à jour {texte}", async function (this: OctaveWorld, version: string) {
  await expect(settings(this).updates).toContainText(`Update available · ${version}`);
  await expect(settings(this).restart).toBeEnabled();
});
When("je demande la mise à jour puis annule le redémarrage", async function (this: OctaveWorld) {
  await settings(this).restart.click();
});
Then("les réglages indiquent la commande de mise à jour sans bouton de redémarrage", async function (this: OctaveWorld) {
  await expect(settings(this).updates).toContainText("octave update");
  await expect(settings(this).restart).toHaveCount(0);
});
