// Étapes de commandes.feature : la liste des commandes de la zone de saisie, /compact et ce que le fil en dit.
// Le faux moteur retient les demandes de compaction (support/compaction.ts) ; tout se vérifie dans la page.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { acceptCompaction, withoutCompaction } from "../support/compaction.ts";
import { gauge } from "../support/context-reading.ts";
import type { OctaveWorld } from "../support/world.ts";

Given("un moteur dont la compaction ramène le contexte à {jetons} jetons", function (this: OctaveWorld, tokens: number) {
  acceptCompaction(this, { after: gauge(tokens, 400_000, "estimate") });
});

Given("un moteur dont la compaction est refusée faute d'historique", function (this: OctaveWorld) {
  acceptCompaction(this, { refused: "no_compactable_groups" });
});

Given("un moteur dont la session n'a pas de compaction", function (this: OctaveWorld) {
  withoutCompaction(this);
});

Given("la page montre le tour en cours", async function (this: OctaveWorld) {
  await expect(this.app.composer.stopButton).toBeEnabled();
});

When("je tape {texte} dans la zone de saisie", async function (this: OctaveWorld, text: string) {
  await this.app.composer.type(text);
});

When("je ferme la liste des commandes par Échap", async function (this: OctaveWorld) {
  await this.app.composer.closeCommands();
});

When("je complète par Tab la commande qui suit la première", async function (this: OctaveWorld) {
  await this.app.composer.completeNextCommand();
});

When("je valide par Entrée la commande proposée", async function (this: OctaveWorld) {
  await this.app.composer.runProposedCommand();
});

When("j'envoie quand même ma saisie comme message", async function (this: OctaveWorld) {
  await this.app.composer.sendAsMessage.click();
});

Then("l'avis n'offre plus d'envoyer ma saisie comme message", async function (this: OctaveWorld) {
  await expect(this.app.composer.sendAsMessage).toHaveCount(0);
});

Then("la zone de saisie propose les commandes {texte}, {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string, third: string) {
  await expect(this.app.composer.commandNames).toHaveText([first, second, third]);
});

Then("la zone de saisie propose les commandes {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string) {
  await expect(this.app.composer.commandNames).toHaveText([first, second]);
});

Then("la zone de saisie ne propose plus de commande", async function (this: OctaveWorld) {
  await expect(this.app.composer.commandMenu).toHaveCount(0);
});

Then("la zone de saisie contient {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.composer.message).toHaveValue(text);
});

Then("la zone de saisie est vide", async function (this: OctaveWorld) {
  await expect(this.app.composer.message).toHaveValue("");
});

Then("la zone de saisie dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.composer.status(text)).toBeVisible();
});

Then("la zone de saisie signale {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.composer.alert(text)).toBeVisible();
});

Then("le fil ne montre aucun message", async function (this: OctaveWorld) {
  await expect(this.app.thread.userMessages).toHaveCount(0);
});

Then("le fil ne montre que mon message {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.userMessages).toHaveCount(1);
  await expect(this.app.thread.userMessage(text)).toHaveCount(1);
});

Then("le fil ne dit pas {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.note(text)).toHaveCount(0);
});
