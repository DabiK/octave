import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SandboxSettings } from "../pages/settings-sandbox.ts";
import { bindControl, controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const sandbox = (world: OctaveWorld) => new SandboxSettings(world.app.page);

Given("une session dont la variable d'environnement impose la VM", function (this: OctaveWorld) {
  bindControl(this, "openai/gpt-essai", { openai: "oauth" }).sandboxProfile = "gondolin";
});
Given("une machine sans prise en charge de la VM", function (this: OctaveWorld) { controlOf(this).vmSupported = false; });
Then("le choix de la VM est indisponible et les droits locaux sont annoncés", async function (this: OctaveWorld) {
  await expect(sandbox(this).localAccess).toBeVisible();
  await expect(sandbox(this).vmOption).toBeDisabled();
  await expect(sandbox(this).button("Prepare")).toHaveCount(0);
});
Given("l'image Alpine manque", function (this: OctaveWorld) { controlOf(this).imageReady = false; });
Given("une session sans sandbox imposée, en local", function (this: OctaveWorld) {
  Object.assign(bindControl(this, "openai/gpt-essai", { openai: "oauth" }), { sandboxProfile: "local", sandboxImposed: false });
});
When("l'image Alpine disparaît du cache", function (this: OctaveWorld) { controlOf(this).imageReady = false; });
Given("le démarrage de la VM échouera avec {texte}", function (this: OctaveWorld, error: string) { controlOf(this).startupError = error; });
When("j'ouvre les réglages de la sandbox", async function (this: OctaveWorld) { await sandbox(this).open(this.app); });
When("je rouvre la page et les réglages de la sandbox", async function (this: OctaveWorld) { await sandbox(this).open(this.app, true); });
Then("la sandbox de cette session est {texte}", async function (this: OctaveWorld, name: string) {
  await expect(sandbox(this).session).toContainText(name);
});
Then("les réglages indiquent la priorité de OCTAVE_CHILD_SANDBOX", async function (this: OctaveWorld) {
  await expect(sandbox(this).override).toBeVisible();
});
Then("les réglages n'évoquent pas OCTAVE_CHILD_SANDBOX", async function (this: OctaveWorld) {
  await expect(sandbox(this).override).toHaveCount(0);
});
Then("les réglages annoncent que la VM a accès au dossier du projet et au web public", async function (this: OctaveWorld) {
  await expect(sandbox(this).access).toBeVisible();
});
Then("les réglages n'annoncent aucun accès de VM", async function (this: OctaveWorld) {
  await expect(sandbox(this).access).toHaveCount(0);
});
When("je choisis {texte} comme sandbox par défaut", async function (this: OctaveWorld, label: string) {
  await sandbox(this).choice.selectOption({ label });
  await expect(sandbox(this).choice).toBeEnabled();
});
Then("la sandbox par défaut est {texte}", async function (this: OctaveWorld, name: string) {
  await expect(sandbox(this).selected).toHaveText(name);
});
When("je clique sur {texte} dans les réglages de la sandbox", async function (this: OctaveWorld, name: string) {
  await sandbox(this).button(name).click();
});
Then("le prérequis {texte} est signalé manquant", async function (this: OctaveWorld, name: string) {
  await expect(sandbox(this).checks.filter({ hasText: name })).toContainText("Missing");
});
Then("la zone d'annonce de la préparation est prête, encore vide", async function (this: OctaveWorld) {
  await expect(sandbox(this).status("Setup")).toHaveText("");
});
Then("la préparation indique {texte}", async function (this: OctaveWorld, message: string) {
  await expect(sandbox(this).status("Setup")).toHaveText(message);
});
When("le téléchargement de l'image se termine", function (this: OctaveWorld) { this.engine.open("image Alpine"); });
Then("tous les prérequis de la sandbox sont prêts", async function (this: OctaveWorld) {
  await expect(sandbox(this).checks).toHaveText([/Ready/, /Ready/, /Ready/]);
  await expect(sandbox(this).button("Prepare")).toHaveCount(0);
});
Then("le test de la sandbox indique {texte}", async function (this: OctaveWorld, message: string) {
  await expect(sandbox(this).status("Sandbox test")).toHaveText(message);
});
Then("le choix et les actions de la sandbox sont désactivés", async function (this: OctaveWorld) {
  await expect(sandbox(this).choice).toBeDisabled();
  for (const name of ["Verify", "Prepare", "Test sandbox"]) await expect(sandbox(this).button(name)).toBeDisabled();
});
