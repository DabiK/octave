// Étapes du réveil de l'agent par un widget : un clic ouvre un tour marqué comme venu du widget, une minuterie jamais.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { showWakingWidget } from "../support/widgets.ts";
import type { OctaveWorld } from "../support/world.ts";

Given("l'agent qui a montré le widget {texte}, qui le réveille sur {texte} et émet ce nom {int} fois de lui-même puis à chaque clic sur {texte}",
  function (this: OctaveWorld, title: string, name: string, times: number, button: string) {
    showWakingWidget(this.engine, title, name, times, button);
  });

Given("l'agent qui répondra {texte} à son réveil", function (this: OctaveWorld, answer: string) {
  this.engine.turn = async () => answer;
});

When("le widget {texte} a émis {int} fois de lui-même", async function (this: OctaveWorld, title: string, times: number) {
  await expect(this.app.thread.widgetContent(title).getByText(`${times} émis`, { exact: true })).toBeVisible();
});

When("je clique sur {texte} dans le widget {texte}", async function (this: OctaveWorld, button: string, title: string) {
  await this.app.thread.widgetContent(title).getByRole("button", { name: button, exact: true }).click();
});

// Le moteur regroupe une rafale un quart de seconde avant d'ouvrir un tour : l'attente le laisse passer.
Then("le fil ne montre aucun tour lancé par un widget", async function (this: OctaveWorld) {
  await this.app.page.waitForTimeout(800);
  await expect(this.app.thread.wakes).toHaveCount(0);
});

Then("le fil montre un tour lancé par le widget {texte} pour {int} événements, sans message de ma part", async function (this: OctaveWorld, title: string, events: number) {
  await expect(this.app.thread.wakes).toHaveText([`Tour lancé par le widget « ${title} » (${events} événements), sans message de ta part`]);
});

Then("le fil ne montre aucun message de ma part", async function (this: OctaveWorld) {
  await expect(this.app.thread.userMessages).toHaveCount(0);
});
