import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { Addresses } from "../pages/addresses.ts";
import { HomePanel } from "../pages/home.ts";
import { SettingsPage } from "../pages/settings.ts";
import { homeLauncher } from "../support/home-launcher.ts";
import { legacyAddress, openInNewTab, plainAddress } from "../support/reopen.ts";
import type { OctaveWorld } from "../support/world.ts";
import { idOf } from "./sous-agents.steps.ts";

const addresses = (world: OctaveWorld) => new Addresses(world.app);
const past = (world: OctaveWorld, title: string) => `/sessions/${homeLauncher(world).pastId(title)}`;

Then("l'adresse de la page est celle du fil de la session", async function (this: OctaveWorld) {
  await addresses(this).check(plainAddress(this));
});

When("j'ouvre la vue des cellules", async function (this: OctaveWorld) {
  await this.app.openView(/^Cells/);
});

When("j'ouvre la cellule {int} dans la vue des cellules", async function (this: OctaveWorld, number: number) {
  await this.app.openView(/^Cells/);
  await addresses(this).cell(number).click();
});

Then("l'adresse de la page est celle de la cellule {int} de la session", async function (this: OctaveWorld, number: number) {
  await addresses(this).check(`${plainAddress(this)}/cells/${number}`);
});

Then("la vue des cellules montre ouverte la cellule {int}", async function (this: OctaveWorld, number: number) {
  await expect(addresses(this).cell(number)).toHaveAttribute("aria-current", "true");
  await expect(addresses(this).detail(number)).toBeVisible();
});

When("je reviens en arrière dans le navigateur", async function (this: OctaveWorld) {
  await addresses(this).back();
});

When("j'avance dans le navigateur", async function (this: OctaveWorld) {
  await addresses(this).forward();
});

Then("la vue des cellules est affichée", async function (this: OctaveWorld) {
  await expect(addresses(this).cells).toBeVisible();
  await expect(this.app.tab(/^Cells/)).toHaveAttribute("aria-current", "page");
});

Then("le fil de la session est affiché", async function (this: OctaveWorld) {
  await expect(this.app.thread.root).toBeVisible();
  await expect(this.app.sessionPanel).toBeHidden();
  await expect(this.app.openPanel).toBeVisible();
  await this.app.composer.waitLive();
});

Then("l'adresse de la page est celle de l'agent {texte} de la session", async function (this: OctaveWorld, name: string) {
  await addresses(this).check(`${plainAddress(this)}/agents/${encodeURIComponent(idOf(this, name))}`);
});

Then("l'adresse de la page est {texte}", async function (this: OctaveWorld, path: string) {
  await addresses(this).check(path);
});

Then("les réglages sont ouverts sur la section {texte}", async function (this: OctaveWorld, name: string) {
  const settings = new SettingsPage(this.app.page);
  await expect(settings.title).toBeVisible();
  await expect(settings.section(name)).toHaveAttribute("aria-current", "page");
});

Then("la session de la fenêtre reste {texte} dans la barre latérale", async function (this: OctaveWorld, title: string) {
  await expect(this.app.sidebar.own(title)).toBeVisible();
});

Then("l'accueil est affiché", async function (this: OctaveWorld) {
  await expect(new HomePanel(this.app.page).root).toBeVisible();
});

When("j'ouvre l'ancienne adresse en ?moteur= de la page dans le même onglet", async function (this: OctaveWorld) {
  await this.app.visit(legacyAddress(this));
});

Then("l'adresse de la page est celle de la session {texte}", async function (this: OctaveWorld, title: string) {
  await addresses(this).check(past(this, title));
});

When("j'ouvre l'adresse de la session {texte} dans le même onglet", async function (this: OctaveWorld, title: string) {
  await this.app.visit(past(this, title));
});

When("une autre fenêtre s'ouvre sur la session {texte}", async function (this: OctaveWorld, title: string) {
  // Les fenêtres de l'app partagent un seul profil : les droits de réouverture de l'une sont lisibles par l'autre.
  await openInNewTab(this, this.gui!.mintLink(homeLauncher(this).servedId(title)));
});

When("j'ouvre l'adresse {texte} dans le même onglet", async function (this: OctaveWorld, path: string) {
  await this.app.visit(path);
});

Then("la page dit que cette adresse est inconnue", async function (this: OctaveWorld) {
  await expect(addresses(this).unknown).toBeVisible();
});

When("je reviens à la session depuis l'avis d'adresse inconnue", async function (this: OctaveWorld) {
  await addresses(this).returnButton.click();
});
