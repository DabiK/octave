import assert from "node:assert/strict";
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SettingsPage } from "../pages/settings.ts";
import { SidebarPanel } from "../pages/sidebar.ts";
import { FakeUpdates } from "../support/fake-updates.ts";
import type { OctaveWorld } from "../support/world.ts";

const settings = (world: OctaveWorld) => new SettingsPage(world.app.page);

const desktops = new WeakMap<OctaveWorld, FakeUpdates>();

/** Ouvre la page dans une fenêtre de bureau simulée, avec le pont que la vraie expose. */
function desktop(world: OctaveWorld, updates: FakeUpdates, clock = false): void {
  desktops.set(world, updates);
  world.beforeOpen = async page => {
    if (clock) await SidebarPanel.prepareClock(page);
    await updates.prepare(page);
  };
}

Given("une fenêtre de bureau avec une mise à jour disponible", function (this: OctaveWorld) { desktop(this, new FakeUpdates(true)); });
Given("une fenêtre de bureau à jour dont on peut avancer l'horloge", function (this: OctaveWorld) { desktop(this, new FakeUpdates(false), true); });
Given("une fenêtre de bureau téléchargée avec une nouvelle version publiée", function (this: OctaveWorld) {
  const updates = new FakeUpdates(true);
  updates.release = true;
  desktop(this, updates);
});
Given("une fenêtre de bureau qui ne joint pas GitHub", function (this: OctaveWorld) {
  const updates = new FakeUpdates(true);
  updates.refusal = "Could not fetch main from GitHub.";
  desktop(this, updates);
});

When("j'ouvre les mises à jour dans les réglages", async function (this: OctaveWorld) {
  await this.app.sidebar.settings.click();
  await settings(this).section("Updates").click();
});
Then("la version installée indique {texte}", async function (this: OctaveWorld, version: string) {
  await expect(settings(this).updates).toContainText(version);
});
Then("les réglages suivent les versions publiées, sans parler de branche ni de copie Git", async function (this: OctaveWorld) {
  await expect(settings(this).updates).toContainText("Published versions.");
  await expect(settings(this).updates).not.toContainText(/main branch|checkout/);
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
Then("les réglages ne signalent aucun échec de mise à jour", async function (this: OctaveWorld) {
  await expect(settings(this).updatesFailure).toHaveCount(0);
});
Then("les réglages signalent l'échec {texte}", async function (this: OctaveWorld, reason: string) {
  await expect(settings(this).updatesFailure).toHaveText(reason);
});

When("une nouvelle version d’Octave est publiée", function (this: OctaveWorld) { desktops.get(this)!.publish(); });
When("une heure passe dans la fenêtre", async function (this: OctaveWorld) { await this.app.sidebar.elapse(3600); });
When("je demande la mise à jour depuis la barre latérale", async function (this: OctaveWorld) { await this.app.sidebar.update.click(); });
When("je demande la mise à jour depuis la barre latérale puis annule le redémarrage", async function (this: OctaveWorld) {
  const updates = desktops.get(this)!, before = updates.confirmations;
  await this.app.sidebar.update.click();
  await expect.poll(() => updates.confirmations).toBe(before + 1);
});
Then("la barre latérale propose la mise à jour {texte}", async function (this: OctaveWorld, version: string) {
  await expect(this.app.sidebar.update).toBeVisible();
  await expect(this.app.sidebar.update).toHaveAttribute("title", `Update available · ${version}`);
});
Then("la barre latérale ne propose aucune mise à jour", async function (this: OctaveWorld) {
  // Dans une fenêtre de bureau, attendre la réponse de la première vérification : avant elle, l'absence ne prouve rien.
  const updates = desktops.get(this);
  if (updates) await expect.poll(() => updates.checks).toBeGreaterThan(0);
  await this.app.sidebar.settled();
  await expect(this.app.sidebar.update).toHaveCount(0);
});
Then("la confirmation de la mise à jour a été montrée {int} fois", function (this: OctaveWorld, times: number) {
  assert.equal(desktops.get(this)!.confirmations, times);
});
Then("la barre latérale avertit qu'une session travaille", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.updateNote).toContainText("1 session is running a turn.");
});
Then("la barre latérale n'avertit plus de rien", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.updateNote).toHaveCount(0);
});
