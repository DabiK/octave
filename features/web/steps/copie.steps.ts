// Étapes de copie.feature : boutons Copier sous les messages et les réponses du fil, presse-papiers du navigateur.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { MessageCopy } from "../pages/message-copy.ts";
import type { OctaveWorld } from "../support/world.ts";

const copy = (world: OctaveWorld) => new MessageCopy(world.app);

// Mise en place du navigateur.

Given("le presse-papiers autorisé pour la page", function (this: OctaveWorld) {
  this.contextOptions = { ...this.contextOptions, permissions: [...this.contextOptions.permissions ?? [], "clipboard-read", "clipboard-write"] };
});

Given("un navigateur qui refuse l'écriture dans le presse-papiers", function (this: OctaveWorld) {
  const previous = this.beforeOpen;
  this.beforeOpen = async page => {
    await previous?.(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new DOMException("Écriture refusée.", "NotAllowedError")) },
      });
    });
  };
});

// Actions.

When("je copie la réponse {texte}", async function (this: OctaveWorld, text: string) {
  await copy(this).ofAnswer(text).click();
});

When("je copie mon message {texte}", async function (this: OctaveWorld, text: string) {
  await copy(this).ofMessage(text).click();
});

// Vérifications.

Then("la réponse {texte} confirme la copie", async function (this: OctaveWorld, text: string) {
  await expect(copy(this).ofAnswer(text)).toHaveAccessibleName("Copié");
});

Then("mon message {texte} confirme la copie", async function (this: OctaveWorld, text: string) {
  await expect(copy(this).ofMessage(text)).toHaveAccessibleName("Copié");
});

Then("la réponse {texte} dit que la copie est impossible", async function (this: OctaveWorld, text: string) {
  await expect(copy(this).ofAnswer(text)).toHaveAccessibleName("Copie impossible");
});

Then("le presse-papiers contient :", async function (this: OctaveWorld, text: string) {
  await expect.poll(() => copy(this).clipboard()).toBe(text);
});

Then("le presse-papiers contient {texte}", async function (this: OctaveWorld, text: string) {
  await expect.poll(() => copy(this).clipboard()).toBe(text);
});

Then("le fil propose {int} bouton « Copier le message » et {int} bouton « Copier la réponse »", async function (this: OctaveWorld, messages: number, answers: number) {
  await expect(copy(this).messageButtons).toHaveCount(messages);
  await expect(copy(this).answerButtons).toHaveCount(answers);
});
