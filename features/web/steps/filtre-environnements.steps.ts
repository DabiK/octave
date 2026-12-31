import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { environmentFilter } from "../pages/filtre-environnements.ts";
import { SessionList } from "../pages/session-list.ts";
import type { OctaveWorld } from "../support/world.ts";

Then("le filtre des environnements est absent", async function (this: OctaveWorld) {
  await expect(environmentFilter(this.app.sidebar)).toHaveCount(0);
});
Then("le filtre des environnements propose {texte}", async function (this: OctaveWorld, labels: string) {
  await expect(environmentFilter(this.app.sidebar).getByRole("option")).toHaveText(labels.split(", "));
});
When("je filtre les sessions sur {texte}", async function (this: OctaveWorld, label: string) {
  await environmentFilter(this.app.sidebar).selectOption({ label });
});
Then("le fil actif montre toujours mon message {texte}", async function (this: OctaveWorld, message: string) {
  await expect(this.app.thread.userMessage(message)).toBeVisible();
});
Then("la barre latérale attend la confirmation de suppression", async function (this: OctaveWorld) {
  await expect(new SessionList(this.app.sidebar).confirmDeletion).toBeVisible();
});
Then("la barre latérale ne demande plus de confirmation de suppression", async function (this: OctaveWorld) {
  await expect(new SessionList(this.app.sidebar).confirmDeletion).toBeHidden();
});
