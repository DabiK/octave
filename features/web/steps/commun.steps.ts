// Étapes communes à toutes les fonctionnalités de la page : ouvrir l'interface, écrire, lire le fil.
// Les étapes propres à une fonctionnalité vivent dans son fichier <fonctionnalité>.steps.ts.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import type { OctaveWorld } from "../support/world.ts";

Given("l'interface ouverte sur la session", async function (this: OctaveWorld) {
  await this.openInterface();
});

Given("un agent qui exécute une cellule affichant {texte} puis répond {texte}", function (this: OctaveWorld, stdout: string, answer: string) {
  this.engine.turn = async (_prompt, engine) => {
    engine.cell(`print(${JSON.stringify(stdout)})`, { stdout: `${stdout}\n` });
    return answer;
  };
});

When("j'envoie le message {texte}", async function (this: OctaveWorld, text: string) {
  await this.app.composer.send(text);
});

Then("le fil montre mon message {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.userMessage(text)).toHaveCount(1);
});

Then("le fil montre la réponse {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.answer(text)).toHaveCount(1);
});

Then("le fil montre la cellule {int} terminée", async function (this: OctaveWorld, number: number) {
  await expect(this.app.thread.cell(number)).toBeVisible();
  await expect(this.app.thread.cell(number)).not.toContainText(/en cours|erreur|interrompue/);
});

Then("la session est de nouveau au repos", async function (this: OctaveWorld) {
  await this.app.composer.waitLive();
  await expect(this.app.composer.stopButton).toBeDisabled();
});
