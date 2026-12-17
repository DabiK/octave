// Étapes de reorientation.feature : réorienter le tour depuis la saisie, suivre la réorientation en attente puis lue,
// et la retrouver dans la saisie quand le tour finit sans la lire. La coupure passe par les étapes de connexion.steps.ts.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SteersView } from "../pages/steers.ts";
import { steerInbox } from "../support/reorientation.ts";
import type { OctaveWorld } from "../support/world.ts";

const steers = (world: OctaveWorld) => new SteersView(world.app);

Given("un agent dont le tour attend sa prochaine décision", function (this: OctaveWorld) {
  const inbox = steerInbox(this);
  this.engine.turn = async (_prompt, engine) => {
    await engine.wait("fin du tour");
    return inbox.finishTurn("MR relue.");
  };
});

When("je réoriente le tour avec {texte}", async function (this: OctaveWorld, text: string) {
  await steers(this).steer(text);
});

When("l'agent lit la prochaine réorientation", function (this: OctaveWorld) {
  steerInbox(this).readNext();
});

When("l'agent lit une réorientation {texte} envoyée depuis un autre onglet", function (this: OctaveWorld, text: string) {
  steerInbox(this).readFromElsewhere(text);
});

When("l'agent termine son tour sans lire d'autre réorientation", function (this: OctaveWorld) {
  this.engine.open("fin du tour");
});

Then("le fil montre les réorientations {texte} et {texte} en attente", async function (this: OctaveWorld, first: string, second: string) {
  const view = steers(this);
  await expect(view.allPending).toHaveCount(2);
  await expect(view.pending(first)).toBeVisible();
  await expect(view.pending(second)).toBeVisible();
});

Then("le fil montre la réorientation {texte} lue par l'agent", async function (this: OctaveWorld, text: string) {
  const view = steers(this);
  await expect(view.read(text)).toBeVisible();
  await expect(view.pending(text)).toHaveCount(0);
});

Then("le fil montre la réorientation {texte} toujours en attente", async function (this: OctaveWorld, text: string) {
  await expect(steers(this).pending(text)).toBeVisible();
});

Then("le fil ne montre plus de réorientation en attente", async function (this: OctaveWorld) {
  await expect(steers(this).allPending).toHaveCount(0);
});

Then("le fil ne montre pas {texte} comme lue par l'agent", async function (this: OctaveWorld, text: string) {
  await expect(steers(this).read(text)).toHaveCount(0);
});

Then("la zone de saisie contient de nouveau {texte} avec l'avis que le tour s'est terminé avant de la lire", async function (this: OctaveWorld, text: string) {
  await expect(this.app.composer.message).toHaveValue(text);
  await expect(steers(this).returnedNotice).toBeVisible();
});
