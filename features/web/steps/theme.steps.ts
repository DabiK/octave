// Étapes du thème de la page : réglage clair ou sombre du système, choix dans la rubrique Apparence (features/web/theme.feature).
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { AppearanceSettings, pageTint } from "../pages/settings-appearance.ts";
import type { OctaveWorld } from "../support/world.ts";

const scheme = { sombre: "dark", clair: "light" } as const;
const appearance = (world: OctaveWorld) => new AppearanceSettings(world.app);

Given(/^un système réglé en (sombre|clair)$/, function (this: OctaveWorld, tint: keyof typeof scheme) {
  this.contextOptions = { ...this.contextOptions, colorScheme: scheme[tint] };
});

When(/^le système passe en (sombre|clair)$/, async function (this: OctaveWorld, tint: keyof typeof scheme) {
  await this.app.page.emulateMedia({ colorScheme: scheme[tint] });
});

Then(/^la page s'affiche en (sombre|clair)$/, async function (this: OctaveWorld, tint: keyof typeof scheme) {
  await expect.poll(() => pageTint(this.app.page)).toBe(tint);
});

When("je choisis le thème {texte} dans l'apparence des réglages", async function (this: OctaveWorld, theme: string) {
  await appearance(this).open();
  await appearance(this).theme(theme).click();
});

Then("l'apparence des réglages indique le thème {texte}", async function (this: OctaveWorld, theme: string) {
  await appearance(this).open();
  await expect(appearance(this).theme(theme)).toBeChecked();
});

When("je recharge l'onglet de la page", async function (this: OctaveWorld) {
  await this.app.page.reload();
  await this.app.composer.waitLive();
});
