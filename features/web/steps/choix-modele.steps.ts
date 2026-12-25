// Étapes de la popup du choix du modèle (features/web/choix-modele.feature). Une seule popup est ouverte à la fois :
// les étapes qui suivent son ouverture s'adressent à celle qu'on vient d'ouvrir.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ComposerSettings } from "../pages/composer-settings.ts";
import { HomePanel } from "../pages/home.ts";
import type { ModelPicker } from "../pages/model-picker.ts";
import { controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const opened = new WeakMap<OctaveWorld, ModelPicker>();
function picker(world: OctaveWorld): ModelPicker {
  const current = opened.get(world);
  if (!current) throw new Error("Aucun choix du modèle ouvert : ajoutez l'étape qui l'ouvre.");
  return current;
}
async function open(world: OctaveWorld, next: ModelPicker): Promise<void> {
  opened.set(world, next);
  await next.open();
}

Given("un moteur qui ne peut pas enregistrer les modèles favoris", function (this: OctaveWorld) {
  controlOf(this).favoriteRefusal = "Could not save settings. Check that preferences.json in the settings directory is valid and writable.";
});

When("j'ouvre le choix du modèle de la session", async function (this: OctaveWorld) {
  await open(this, new ComposerSettings(this.app.page).model);
});

When("j'ouvre le choix du modèle de l'accueil", async function (this: OctaveWorld) {
  await open(this, new HomePanel(this.app.page).model);
});

When("je cherche le modèle {texte}", async function (this: OctaveWorld, query: string) {
  await picker(this).search.fill(query);
});

When("je valide la recherche du modèle avec Entrée", async function (this: OctaveWorld) {
  await picker(this).search.press("Enter");
});

When("j'appuie sur ces touches dans le choix du modèle : {texte}", async function (this: OctaveWorld, keys: string) {
  await picker(this).press(keys.split(", "));
});

When("je clique sur le titre du groupe {texte} dans le choix du modèle", async function (this: OctaveWorld, title: string) {
  await picker(this).groupTitle(title).click();
});

When("j'ajoute {texte} aux modèles favoris", async function (this: OctaveWorld, model: string) {
  await expect(picker(this).star(model)).toHaveAttribute("aria-pressed", "false");
  await picker(this).star(model).click();
});

When("je retire {texte} des modèles favoris", async function (this: OctaveWorld, model: string) {
  await expect(picker(this).star(model)).toHaveAttribute("aria-pressed", "true");
  await picker(this).star(model).click();
});

Then("le choix du modèle propose :", async function (this: OctaveWorld, table: DataTable) {
  await expect.poll(() => picker(this).sections()).toEqual(table.raw());
});

Then("le choix du modèle propose {texte}, puis :", async function (this: OctaveWorld, fallback: string, table: DataTable) {
  await expect(picker(this).fallback).toHaveText(fallback);
  await expect.poll(() => picker(this).sections()).toEqual(table.raw());
});

Then("le choix du modèle marque {texte} comme modèle actuel", async function (this: OctaveWorld, model: string) {
  await expect(picker(this).current).toHaveText([model]);
});

Then("le choix du modèle ne trouve aucun modèle", async function (this: OctaveWorld) {
  await expect(picker(this).noMatch).toBeVisible();
  expect(await picker(this).sections()).toEqual([]);
});

Then("le choix du modèle affiche le refus {texte}", async function (this: OctaveWorld, reason: string) {
  await expect(picker(this).refusal).toHaveText(reason);
});

Then("le choix du modèle n'affiche plus de refus", async function (this: OctaveWorld) {
  await expect(picker(this).refusal).toHaveCount(0);
});

Then("le choix du modèle est fermé", async function (this: OctaveWorld) {
  await expect(picker(this).popup).toBeHidden();
});

Then("le bouton du modèle a le focus", async function (this: OctaveWorld) {
  await expect(picker(this).button).toBeFocused();
});

Then("le focus reste sur le favori {texte}", async function (this: OctaveWorld, model: string) {
  await expect(picker(this).star(model)).toBeFocused();
});
