import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { Communications } from "../pages/communications.ts";
import { questionDesk } from "../support/questions.ts";
import type { OctaveWorld } from "../support/world.ts";

const updates = (world: OctaveWorld) => new Communications(world.app.page);

When("l’agent annonce {texte}", function (this: OctaveWorld, text: string) {
  questionDesk(this).notify(text);
});

Then("la capsule affiche {texte}", async function (this: OctaveWorld, text: string) {
  await expect(updates(this).capsule).toHaveText(text, { timeout: 8000 });
  await expect(updates(this).capsule).toBeInViewport();
});

When("j’active la capsule", async function (this: OctaveWorld) {
  await updates(this).capsule.click();
});

Then("la capsule est repliée", async function (this: OctaveWorld) {
  await expect(updates(this).capsule).toBeEmpty();
});

Then("la capsule se replie toute seule", async function (this: OctaveWorld) {
  await expect(updates(this).capsule).toBeEmpty({ timeout: 8000 });
});

Then("le fil met en évidence la communication {texte}", async function (this: OctaveWorld, text: string) {
  const message = updates(this).message(text);
  await expect(message).toBeInViewport();
  await expect(message).toBeFocused();
});

Then("le fil contient une seule communication {texte}", async function (this: OctaveWorld, text: string) {
  await expect(updates(this).message(text)).toHaveCount(1);
});
