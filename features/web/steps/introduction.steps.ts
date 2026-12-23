import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { IntroductionPage } from "../pages/introduction.ts";
import { OnboardingPage } from "../pages/onboarding.ts";
import { VariablesPanel } from "../pages/variables.ts";
import { AUTHORIZED } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const introduction = (world: OctaveWorld) => new IntroductionPage(world.app.page);

When("je demande comment Octave travaille", async function (this: OctaveWorld) {
  await this.app.page.getByRole("button", { name: "See how it works", exact: true }).click();
});

When("j'ouvre l'introduction depuis la barre latérale", async function (this: OctaveWorld) {
  await introduction(this).fromSidebar.click();
  await expect(introduction(this).root).toBeVisible();
});

Then("l'introduction montre {texte}", async function (this: OctaveWorld, title: string) {
  await expect(introduction(this).title(title)).toBeVisible();
});

Then("la session de l'introduction garde {texte}", async function (this: OctaveWorld, names: string) {
  await expect(introduction(this).kept).toHaveText(names.split(", "));
});

When("j'avance dans l'introduction par {texte}", async function (this: OctaveWorld, button: string) {
  await introduction(this).button(button).click();
});

Then("l'introduction résume la conversation", async function (this: OctaveWorld) {
  await expect(introduction(this).summary).toBeVisible();
});

When("je choisis {texte} dans l'introduction", async function (this: OctaveWorld, kind: string) {
  await introduction(this).button(kind).click();
  await expect(introduction(this).button(kind)).toHaveAttribute("aria-pressed", "true");
});

Then("l'introduction donne à chaque agent {texte}", async function (this: OctaveWorld, text: string) {
  await expect(introduction(this).children).toHaveCount(2);
  for (const child of await introduction(this).children.all()) await expect(child).toContainText(text);
});

When("je passe aux agents de l'introduction", async function (this: OctaveWorld) {
  await introduction(this).button("Skip to agents").click();
});

When("je termine l'introduction", async function (this: OctaveWorld) { await introduction(this).button("Done").click(); });
When("je ferme l'introduction", async function (this: OctaveWorld) { await introduction(this).close.click(); });

When("je termine le premier lancement avec ChatGPT", async function (this: OctaveWorld) {
  const page = new OnboardingPage(this.app.page);
  await page.setUp.click();
  await page.connectButton("ChatGPT").click();
  this.engine.open(AUTHORIZED);
  await page.continueButton.click();
  await expect(page.modelTitle).toBeVisible();
  await page.continueButton.click();
  await expect(page.extrasTitle).toBeVisible();
  await page.finish.click();
  await this.app.composer.waitLive();
});

Then("aucun repère n'est affiché", async function (this: OctaveWorld) {
  await expect(introduction(this).tips).toHaveCount(0);
});

Then("le repère {int} sur 3 dit {texte}", async function (this: OctaveWorld, number: number, title: string) {
  await expect(introduction(this).tips).toHaveCount(1);
  await expect(introduction(this).tip(number).getByRole("heading")).toHaveText(title);
});

Then("un lecteur d'écran annonce le premier repère", async function (this: OctaveWorld) {
  await expect(introduction(this).tipNotice).toHaveText("A tip about this cell is above the message field.");
});

Then("le repère {int} a le focus", async function (this: OctaveWorld, number: number) {
  await expect(introduction(this).tip(number)).toBeFocused();
});

When("je passe au repère suivant", async function (this: OctaveWorld) {
  await introduction(this).tips.getByRole("button", { name: "Next", exact: true }).click();
});
When("je ferme le dernier repère", async function (this: OctaveWorld) {
  await introduction(this).tip(3).getByRole("button", { name: "Got it", exact: true }).click();
});
When("je passe les repères", async function (this: OctaveWorld) {
  await introduction(this).tip(1).getByRole("button", { name: "Skip tips", exact: true }).click();
});

Then("le panneau des variables est ouvert", async function (this: OctaveWorld) {
  await expect(new VariablesPanel(this.app).root).toBeVisible();
});
