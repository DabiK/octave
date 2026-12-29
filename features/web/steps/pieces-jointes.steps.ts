import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { Attachments } from "../pages/attachments.ts";
import type { OctaveWorld } from "../support/world.ts";

const attachments = (world: OctaveWorld) => new Attachments(world.app.page);

Given("un moteur qui refuse ma demande avec {texte}", function (this: OctaveWorld, reason: string) {
  this.engine.hub.bindSession(this.engine.session(), reason);
});

When("je lance la session sans saisir de texte", async function (this: OctaveWorld) {
  await new HomePanel(this.app.page).start.click();
});

When("je colle une image dans le message", async function (this: OctaveWorld) {
  await attachments(this).pasteImage();
});

When("je joins les fichiers {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string) {
  await attachments(this).choose([first, second].map(name => ({ name, buffer: Buffer.from(name) })));
});

When("je joins un fichier de {int} Mio", async function (this: OctaveWorld, size: number) {
  await attachments(this).choose([{ name: "volume.bin", buffer: Buffer.alloc(size * 1024 * 1024) }]);
});

When("je retire la pièce jointe {texte}", async function (this: OctaveWorld, name: string) {
  await attachments(this).remove(name).click();
});

Then("je vois la miniature de l'image collée", async function (this: OctaveWorld) {
  await attachments(this).expectPreview();
});

Then("le message n'a plus de pièces jointes", async function (this: OctaveWorld) {
  await expect(attachments(this).files).toHaveCount(0);
});

When("je dépose le fichier {texte} sur le message", async function (this: OctaveWorld, name: string) {
  await attachments(this).drop(name);
});

Then("je peux retirer la pièce jointe {texte}", async function (this: OctaveWorld, name: string) {
  await expect(attachments(this).remove(name)).toBeEnabled();
});
