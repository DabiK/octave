// Étapes des réglages et du choix du modèle dans la zone de saisie (features/web/reglages.feature).
// Le moteur publie de faux réglages (support/fake-control.ts) ; tout se vérifie dans la page.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ComposerSettings } from "../pages/composer-settings.ts";
import { fewerProviders, moreProviders, noProvider, providerCount, providerSearch } from "../pages/providers.ts";
import { SettingsPage } from "../pages/settings.ts";
import { SetupSettings } from "../pages/settings-setup.ts";
import { OLLAMA_OFF, bindControl, controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const settings = (world: OctaveWorld) => new SettingsPage(world.app.page);
const composer = (world: OctaveWorld) => new ComposerSettings(world.app.page);

Given("un moteur réglé sur le modèle {texte}, avec ChatGPT et OpenCode Go connectés", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { openai: "oauth", "opencode-go": "key" });
});

Given("un moteur réglé sur le modèle {texte}, avec ChatGPT connecté et OpenCode Go encore à connecter", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { openai: "oauth" });
});

Given("un moteur réglé sur le modèle {texte}, avec Ollama donné par l'environnement", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { ollama: "environment" });
});

Given("un moteur réglé sur le modèle {texte}, avec Ollama connecté mais éteint", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { ollama: "local" }).ollamaOff = true;
});

Given("Ollama éteint", function (this: OctaveWorld) { controlOf(this).ollamaOff = true; });
When("Ollama démarre", function (this: OctaveWorld) { controlOf(this).ollamaOff = false; });

Then("les réglages ne proposent ni de connecter ni de déconnecter Ollama", async function (this: OctaveWorld) {
  await expect(settings(this).provider("Ollama")).toBeVisible();
  await expect(settings(this).provider("Ollama").getByRole("button")).toHaveCount(0);
});

Then("la session dit qu'Ollama ne répond pas", async function (this: OctaveWorld) {
  await expect(new SetupSettings(this.app.page).sessionAlert).toContainText(OLLAMA_OFF);
});

Given("Ollama qui démarre dès que la page a reçu ses réglages", function (this: OctaveWorld) { controlOf(this).ollamaStartsAfterRead = true; });

Given("un retour à la fenêtre d'Octave à l'instant où la session signale l'accès manquant", function (this: OctaveWorld) {
  const previous = this.beforeOpen;
  this.beforeOpen = async page => { await previous?.(page); await SetupSettings.returnOnSessionAlert(page); };
});

Then("la session a signalé l'accès manquant", async function (this: OctaveWorld) {
  await expect.poll(() => new SetupSettings(this.app.page).returnedOnSessionAlert()).toBe(true);
});

When("je reviens à la fenêtre d'Octave", async function (this: OctaveWorld) {
  await this.app.page.evaluate(() => window.dispatchEvent(new Event("focus")));
});

Then("la session ne signale plus d'accès manquant", async function (this: OctaveWorld) {
  await expect(new SetupSettings(this.app.page).sessionAlert).toBeHidden();
});

Then("la zone de saisie montre le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await expect(composer(this).model.button).toHaveText(model);
  await expect(ComposerSettings.chosen(composer(this).effort)).toHaveText(effort);
});

When("je choisis le modèle {texte} dans la zone de saisie", async function (this: OctaveWorld, model: string) {
  await composer(this).model.choose(model);
});

Then("la zone de saisie ne permet plus de changer le modèle ni l'effort", async function (this: OctaveWorld) {
  await expect(composer(this).model.button).toBeDisabled();
  await expect(composer(this).effort).toBeDisabled();
});

When("j'ouvre les réglages des fournisseurs", async function (this: OctaveWorld) {
  await this.app.sidebar.settings.click();
  await settings(this).section("Providers").click();
  await expect(settings(this).title).toBeVisible();
});

When(/^je clique sur « ([^»]*) » pour (ChatGPT|OpenCode Go|GitHub Copilot|Ollama|Groq) dans les réglages$/, async function (this: OctaveWorld, button: string, provider: string) {
  await settings(this).providerButton(provider, button).click();
});

When("je double-clique sur « Sign in » pour GitHub Copilot dans les réglages", async function (this: OctaveWorld) {
  const box = await settings(this).providerButton("GitHub Copilot", "Sign in").boundingBox();
  if (!box) throw new Error("Bouton « Sign in » introuvable.");
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  // Le second clic arrive quand le bouton est devenu « Cancel », au même endroit.
  await this.app.page.mouse.click(...at);
  await expect(settings(this).providerButton("GitHub Copilot", "Cancel")).toBeVisible();
  await this.app.page.mouse.move(...at);
  await this.app.page.mouse.down({ clickCount: 2 });
  await this.app.page.mouse.up({ clickCount: 2 });
});

Then(/^les réglages refusent pour (ChatGPT|OpenCode Go|GitHub Copilot|Ollama) : « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, reason: string) {
  await expect(settings(this).providerAlert(provider)).toHaveText(reason);
});

Then(/^les réglages montrent (ChatGPT|OpenCode Go|GitHub Copilot|Ollama|Groq) « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, state: string) {
  await expect(settings(this).providerState(provider)).toHaveText(state);
});

Then("les réglages rangent les fournisseurs, chacun avec son logo :", async function (this: OctaveWorld, table: DataTable) {
  await expect.poll(() => settings(this).sections()).toEqual(table.raw());
});

When(/^j'ajoute la clé de (OpenCode Go|Groq) dans les réglages$/, async function (this: OctaveWorld, provider: string) {
  await settings(this).addKey(provider, "cle-d-essai-0123456");
});

When("je déplie les {int} autres fournisseurs dans les réglages", async function (this: OctaveWorld, count: number) {
  await moreProviders(this.app.page, count).click();
});

When("je replie les autres fournisseurs dans les réglages", async function (this: OctaveWorld) { await fewerProviders(this.app.page).click(); });

When(/^je cherche le fournisseur « ([^»]*) » dans les réglages$/, async function (this: OctaveWorld, query: string) {
  await providerSearch(this.app.page).fill(query.trim());
});

Then(/^les réglages disent qu'aucun fournisseur à ajouter ne correspond à « ([^»]*) »$/, async function (this: OctaveWorld, query: string) {
  await expect(noProvider(this.app.page, query)).toBeVisible();
});

Then(/^les réglages annoncent « (\d+ providers?) »$/, async function (this: OctaveWorld, text: string) {
  await expect(providerCount(this.app.page, text)).toHaveCount(1);
});

const STARTED = "cle-commencee";
When("je commence à saisir une clé pour OpenCode Go dans les réglages", async function (this: OctaveWorld) {
  await settings(this).providerButton("OpenCode Go", "Add a key").click();
  await settings(this).keyField("OpenCode Go").fill(STARTED);
});

Then("la clé commencée pour OpenCode Go est toujours là", async function (this: OctaveWorld) {
  await expect(settings(this).keyField("OpenCode Go")).toBeVisible();
  await expect(settings(this).keyField("OpenCode Go")).toHaveValue(STARTED);
});

Then(/^le bouton « ([^»]*) » de (OpenCode Go|GitHub Copilot|Ollama|Groq) a le focus dans les réglages$/, async function (this: OctaveWorld, name: string, provider: string) {
  await expect(settings(this).providerButton(provider, name)).toBeFocused();
});

// `moveBefore` garde le focus d'un élément déplacé ; tous les navigateurs ne l'ont pas.
Given("un navigateur qui retire le focus à un élément déplacé", function (this: OctaveWorld) {
  this.beforeOpen = async page => { await page.addInitScript(() => { delete (Element.prototype as { moveBefore?: unknown }).moveBefore; }); };
});

Then("la raison du refus pour GitHub Copilot ne relance pas la connexion", async function (this: OctaveWorld) {
  // Un essai de clic échoue si un autre élément, ici le bouton étendu à la tuile, le recevrait.
  await settings(this).providerAlert("GitHub Copilot").click({ trial: true });
});

When("j'ouvre les réglages du modèle", async function (this: OctaveWorld) {
  await this.app.sidebar.settings.click();
  await settings(this).section("Model, effort and context").click();
  await expect(settings(this).title).toBeVisible();
});

Given("un moteur qui compacte automatiquement la session à {jetons} jetons", function (this: OctaveWorld, tokens: number) {
  controlOf(this).compaction = { enabled: true, window: 400_000, automatic: tokens, chosen: tokens };
});

Then("les réglages du modèle proposent seulement {texte}, {texte}, {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string, third: string, fourth: string) {
  await expect.poll(() => settings(this).choiceLabels()).toEqual([first, second, third, fourth]);
});

Then("les réglages du modèle renvoient à la zone de saisie pour régler la session", async function (this: OctaveWorld) {
  await expect(settings(this).body.getByText("Change this session’s model, effort and compaction threshold in the composer and its Context panel.", { exact: true })).toBeVisible();
});

Given("l'advisor par défaut {texte} déjà enregistré", function (this: OctaveWorld, model: string) {
  controlOf(this).defaults = { advisor: model };
});

When("je choisis {texte} comme advisor par défaut", async function (this: OctaveWorld, choice: string) {
  await settings(this).defaultAdvisor.selectOption({ label: choice });
});

Then("l'advisor par défaut affiché est {texte}", async function (this: OctaveWorld, choice: string) {
  await expect(ComposerSettings.chosen(settings(this).defaultAdvisor)).toHaveText(choice);
});

Then("le moteur a enregistré l'advisor par défaut {texte}", async function (this: OctaveWorld, advisor: string) {
  await expect.poll(() => controlOf(this).saved.at(-1)).toEqual({ advisor });
});

Then("le moteur n'a plus d'advisor par défaut enregistré", async function (this: OctaveWorld) {
  await expect.poll(() => controlOf(this).saved.at(-1)).toEqual({ advisor: "" });
});

Given("un moteur plus ancien, sans advisor par défaut", function (this: OctaveWorld) {
  controlOf(this).originalAdvisor = undefined;
});

Then("les réglages du modèle proposent {texte} mais pas {texte}", async function (this: OctaveWorld, present: string, absent: string) {
  await expect.poll(() => settings(this).choiceLabels()).toContain(present);
  expect(await settings(this).choiceLabels()).not.toContain(absent);
});
