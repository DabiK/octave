import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SettingsPage } from "../pages/settings.ts";
import { SetupSettings } from "../pages/settings-setup.ts";
import { bindControl, controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const setup = (world: OctaveWorld) => new SetupSettings(world.app.page);

Given("un moteur réglé sur le modèle {texte}, avec ChatGPT seul connecté", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { openai: "oauth" });
});

Given("un moteur réglé sur le modèle {texte}, dont Claude refuse la clé", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { anthropic: "key" }).denied.add("anthropic");
});

Given("ChatGPT connecté lui aussi", function (this: OctaveWorld) { controlOf(this).connections.openai = "oauth"; });

Given("un téléchargement d'image qui échouera avec {texte}", function (this: OctaveWorld, reason: string) {
  controlOf(this).prepareError = reason;
});

Given("une VM prête, mais des workers que OCTAVE_CHILD_SANDBOX garde sur cette machine", function (this: OctaveWorld) {
  Object.assign(controlOf(this), { sandboxProfile: "local", sandboxImposed: true, imageReady: true });
});

Then("Setup propose {texte} pour {texte}", async function (this: OctaveWorld, button: string, name: string) {
  await expect(setup(this).button(name, button)).toBeVisible();
});

Then("Setup ne signale aucune erreur", async function (this: OctaveWorld) {
  await expect(setup(this).errors).toHaveCount(0);
});

When("je remplace la clé de Claude dans les réglages", async function (this: OctaveWorld) {
  const page = new SettingsPage(this.app.page);
  await page.providerButton("Claude", "Replace key").click();
  await page.provider("Claude").getByLabel("API key Claude", { exact: true }).fill("cle-claude-d-essai");
  await page.providerButton("Claude", "Verify").click();
  await expect(page.providerButton("Claude", "Replace key")).toBeFocused();
});

When("je reviens à la section {texte}", async function (this: OctaveWorld, name: string) {
  await new SettingsPage(this.app.page).section(name).click();
});

Then("Setup ne propose pas {texte} pour {texte}", async function (this: OctaveWorld, button: string, name: string) {
  await expect(setup(this).capability(name)).toBeVisible();
  await expect(setup(this).button(name, button)).toHaveCount(0);
});

When("j'ouvre les réglages", async function (this: OctaveWorld) { await this.app.sidebar.settings.click(); });

Then("Setup annonce {texte}", async function (this: OctaveWorld, text: string) {
  await expect(setup(this).summary).toHaveText(text);
});

Then("Setup montre ces capacités :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes();
  await expect(setup(this).capabilities).toHaveCount(rows.length);
  for (const row of rows) {
    await expect(setup(this).state(row["capacité"]!)).toHaveText(row["état"]!);
    await expect(setup(this).capability(row["capacité"]!)).toContainText(row["détail"]!);
  }
});

When("je clique sur {texte} pour {texte}", async function (this: OctaveWorld, button: string, name: string) {
  await setup(this).button(name, button).click();
});

Then("Setup dit {texte} pour {texte}", async function (this: OctaveWorld, text: string, name: string) {
  await expect(setup(this).capability(name)).toContainText(text);
});

Then(/^Setup montre « ([^»]*) » (actif|éteint)$/, async function (this: OctaveWorld, name: string, state: string) {
  await expect(setup(this).state(name)).toHaveText(state === "actif" ? "On" : "Off");
});

When("je clique sur {texte} dans l'avis d'accès de la session", async function (this: OctaveWorld, button: string) {
  await setup(this).sessionAlert.getByRole("button", { name: button, exact: true }).click();
});

Then("la session n'affiche plus d'avis d'accès", async function (this: OctaveWorld) {
  await expect(setup(this).sessionAlert).toHaveCount(0);
});

Then("seul le modèle de cette session devient {texte}", function (this: OctaveWorld, model: string) {
  expect([controlOf(this).model, controlOf(this).defaults.model]).toEqual([model, undefined]);
});
