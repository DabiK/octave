// Étapes du premier lancement, des réglages et du choix du modèle dans la zone de saisie (features/web/reglages.feature).
// Le moteur publie de faux réglages (support/fake-control.ts) ; tout se vérifie dans la page.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ComposerSettings } from "../pages/composer-settings.ts";
import { OnboardingPage } from "../pages/onboarding.ts";
import { SettingsPage } from "../pages/settings.ts";
import { AUTHORIZED, bindControl, controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const onboarding = (world: OctaveWorld) => new OnboardingPage(world.app.page);
const settings = (world: OctaveWorld) => new SettingsPage(world.app.page);
const composer = (world: OctaveWorld) => new ComposerSettings(world.app.page);

Given("un moteur dont aucun fournisseur n'est connecté", function (this: OctaveWorld) {
  bindControl(this, "openai/gpt-essai", {});
});

Given("un moteur réglé sur le modèle {texte}, avec ChatGPT et OpenCode Go connectés", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { openai: "oauth", "opencode-go": "key" });
});

Given("un moteur réglé sur le modèle {texte}, avec ChatGPT connecté et OpenCode Go encore à connecter", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { openai: "oauth" });
});

When("j'ouvre l'interface pour un premier lancement", async function (this: OctaveWorld) {
  // Le premier lancement remplace la session dès que les réglages arrivent : ils attendent que la page soit en direct.
  const control = controlOf(this);
  control.hold();
  try { await this.openInterface(); }
  finally { control.release(); }
});

Then("le premier lancement propose ChatGPT, Claude et OpenCode Go, tous {texte}", async function (this: OctaveWorld, state: string) {
  await expect(onboarding(this).connectTitle).toBeVisible();
  for (const provider of ["ChatGPT", "Claude", "OpenCode Go"]) await expect(onboarding(this).providerState(provider)).toHaveText(state);
});

Then(/^le premier lancement demande une clé « ([^»]*) » pour (Claude|OpenCode Go)$/, async function (this: OctaveWorld, name: string, provider: string) {
  await expect(onboarding(this).keyField(provider)).toHaveAttribute("placeholder", `Paste your ${name}`);
});

When("je colle une clé pour Claude et je la fais vérifier", async function (this: OctaveWorld) {
  await onboarding(this).keyField("Claude").fill("cle-claude-d-essai");
  await onboarding(this).verifyButton("Claude").click();
});

Then("le premier lancement ne permet pas encore de continuer", async function (this: OctaveWorld) {
  await expect(onboarding(this).continueButton).toBeDisabled();
});

When("je me connecte à ChatGPT depuis le premier lancement", async function (this: OctaveWorld) {
  await onboarding(this).connectButton("ChatGPT").click();
});

Then("le premier lancement donne le lien d'autorisation {texte}", async function (this: OctaveWorld, url: string) {
  await expect(onboarding(this).providerState("ChatGPT")).toHaveText("Connecting…");
  await expect(onboarding(this).authorizationLink("ChatGPT")).toHaveAttribute("href", url);
});

When("l'autorisation de ChatGPT aboutit", function (this: OctaveWorld) {
  this.engine.open(AUTHORIZED);
});

Then(/^le premier lancement montre (ChatGPT|Claude) « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, state: string) {
  await expect(onboarding(this).providerState(provider)).toHaveText(state);
  await expect(onboarding(this).continueButton).toBeEnabled();
});

When("je continue vers le choix du modèle par défaut", async function (this: OctaveWorld) {
  await onboarding(this).continueButton.click();
  await expect(onboarding(this).modelTitle).toBeVisible();
});

When("je choisis le modèle par défaut {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await onboarding(this).model(model).click();
  await expect(onboarding(this).model(model)).toHaveAttribute("aria-checked", "true");
  await onboarding(this).effort(effort).click();
});

Then("le premier lancement montre comme choix le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await expect(onboarding(this).model(model)).toHaveAttribute("aria-checked", "true");
  await expect(onboarding(this).effort(effort)).toHaveAttribute("aria-checked", "true");
});

When("je termine le premier lancement", async function (this: OctaveWorld) {
  await onboarding(this).finishButton.click();
});

When("je rouvre la page après le premier lancement", async function (this: OctaveWorld) {
  await this.app.page.reload();
  await this.app.composer.waitLive();
});

Then("la zone de saisie montre le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await expect(ComposerSettings.chosen(composer(this).model)).toHaveText(model);
  await expect(ComposerSettings.chosen(composer(this).effort)).toHaveText(effort);
});

When("je choisis le modèle {texte} dans la zone de saisie", async function (this: OctaveWorld, model: string) {
  await composer(this).chooseModel(model);
});

Then("la zone de saisie ne permet plus de changer le modèle ni l'effort", async function (this: OctaveWorld) {
  await expect(composer(this).model).toBeDisabled();
  await expect(composer(this).effort).toBeDisabled();
});

When("j'ouvre les réglages des fournisseurs", async function (this: OctaveWorld) {
  await this.app.sidebar.settings.click();
  await settings(this).section("Providers").click();
  await expect(settings(this).title).toBeVisible();
});

When(/^je clique sur « ([^»]*) » pour (ChatGPT|OpenCode Go) dans les réglages$/, async function (this: OctaveWorld, button: string, provider: string) {
  await settings(this).providerButton(provider, button).click();
});

Then(/^les réglages refusent pour (ChatGPT|OpenCode Go) : « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, reason: string) {
  await expect(settings(this).providerAlert(provider)).toHaveText(reason);
});

Then(/^les réglages montrent (ChatGPT|OpenCode Go) « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, state: string) {
  await expect(settings(this).providerState(provider)).toHaveText(state);
});

When("j'ouvre les réglages du modèle", async function (this: OctaveWorld) {
  await this.app.sidebar.settings.click();
  await settings(this).section("Model, effort and context").click();
  await expect(settings(this).title).toBeVisible();
});

Given("un moteur qui compacte automatiquement la session à {jetons} jetons", function (this: OctaveWorld, tokens: number) {
  controlOf(this).compaction = { enabled: true, window: 400_000, automatic: tokens, chosen: tokens };
});

Then("les réglages du modèle proposent seulement {texte}, {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string, third: string) {
  await expect.poll(() => settings(this).choiceLabels()).toEqual([first, second, third]);
});

Then("les réglages du modèle renvoient à la zone de saisie pour régler la session", async function (this: OctaveWorld) {
  await expect(settings(this).body.getByText("Change this session’s model, effort and compaction threshold in the composer and its Context panel.", { exact: true })).toBeVisible();
});
