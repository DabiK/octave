// Étapes de copie.feature : boutons Copier sous les messages et les réponses du fil, presse-papiers du navigateur.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { MessageCopy } from "../pages/message-copy.ts";
import type { OctaveWorld } from "../support/world.ts";

const copy = (world: OctaveWorld) => new MessageCopy(world.app);
/** Dernier long message envoyé par le scénario, pour comparer ce que la copie en garde. */
const sentLong = new WeakMap<OctaveWorld, string>();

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

When("j'envoie un message de {int} caractères qui commence par {texte}", async function (this: OctaveWorld, length: number, start: string) {
  const line = "2026-12-17 13:51:02 INFO requête traitée en 12 ms\n";
  const text = (start + "\n" + line.repeat(Math.ceil(length / line.length))).slice(0, length);
  sentLong.set(this, text);
  await this.app.composer.send(text);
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

Then("mon message {texte} propose de copier seulement l'extrait", async function (this: OctaveWorld, text: string) {
  await expect(copy(this).ofMessage(text)).toHaveAccessibleName("Copier l’extrait");
});

Then("le presse-papiers contient le texte affiché de mon message {texte}, plus court que le message envoyé", async function (this: OctaveWorld, text: string) {
  const shown = await copy(this).shownMessage(text).textContent() ?? "";
  await expect.poll(() => copy(this).clipboard()).toBe(shown);
  expect(shown.length).toBeLessThan(sentLong.get(this)!.length);
  expect(sentLong.get(this)!.startsWith(shown.slice(0, 1000))).toBe(true);
});

Then("le fil propose {int} bouton « Copier le message » et {int} bouton « Copier la réponse »", async function (this: OctaveWorld, messages: number, answers: number) {
  await expect(copy(this).messageButtons).toHaveCount(messages);
  await expect(copy(this).answerButtons).toHaveCount(answers);
});
