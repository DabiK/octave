// Étapes de defilement.feature : chaque zone de la page défile pour soi, la page elle-même jamais. La mise en place du
// moteur, des questions et l'ouverture des réglages ou de l'accueil passent par les étapes de leurs propres lots.
import { Then, When } from "@cucumber/cucumber";
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { OnboardingPage } from "../pages/onboarding.ts";
import { QuestionsPanel } from "../pages/questions.ts";
import { overflowsItsArea } from "../pages/scroll-area.ts";
import { SettingsPage } from "../pages/settings.ts";
import type { OctaveWorld } from "../support/world.ts";

/** Un élément de chaque zone qui défile, nommée comme dans les scénarios. */
const zones: Record<string, (world: OctaveWorld) => Locator> = {
  "le fil": world => world.app.thread.root,
  "la question en attente": world => new QuestionsPanel(world.app.page).shown,
  "les réglages": world => new SettingsPage(world.app.page).title,
  "le premier lancement": world => new OnboardingPage(world.app.page).connectTitle,
  "l'accueil": world => new HomePanel(world.app.page).root,
};

When("la fenêtre passe à {int} pixels de haut", async function (this: OctaveWorld, height: number) {
  await this.app.setWindowHeight(height);
});

When("je remonte en haut du fil", async function (this: OctaveWorld) {
  await this.app.thread.scrollToTop();
});

Then(/^(le fil|la question en attente|le premier lancement|l'accueil) dépasse de sa zone, qui défile$/, async function (this: OctaveWorld, zone: string) {
  expect(await overflowsItsArea(zones[zone]!(this))).toBe(true);
});

Then("les réglages dépassent de leur zone, qui défile", async function (this: OctaveWorld) {
  expect(await overflowsItsArea(zones["les réglages"]!(this))).toBe(true);
});

Then("la page elle-même ne défile pas : rien ne dépasse de la fenêtre", async function (this: OctaveWorld) {
  expect(await this.app.pageOverflow()).toEqual({ vertical: 0, horizontal: 0 });
});
