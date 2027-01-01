import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { realBots } from "../support/real-bots.ts";
import { stdioFixture } from "../../../tools/plugins/fixtures.ts";
import { PluginsPage } from "../pages/plugins.ts";
import type { OctaveWorld } from "../support/world.ts";

const plugins = (world: OctaveWorld) => new PluginsPage(world.app.page);

When("j'ouvre les plugins globaux", async function (this: OctaveWorld) { await plugins(this).entry.click(); });
When("je ferme les plugins", async function (this: OctaveWorld) { await plugins(this).button("Close plugins").click(); });
Then("le catalogue de plugins est accessible", async function (this: OctaveWorld) {
  const page = plugins(this);
  await expect(page.title).toBeVisible();
  await expect(page.categories).toHaveText(["All", "Productivity", "Development", "Design", "Data", "Other"]);
  for (const name of ["Discover", "Installed"]) {
    const tab = page.button(name);
    await expect(tab).toBeVisible();
    await expect(tab).toHaveAttribute("aria-pressed", String(name === "Discover"));
    await expect(tab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(tab).toHaveCSS("border-top-width", "0px");
  }
});
When("je choisis la catégorie de plugins {texte}", async function (this: OctaveWorld, name: string) {
  await plugins(this).button(name).click();
});
When("je cherche le plugin {texte}", async function (this: OctaveWorld, query: string) {
  await plugins(this).search.fill(query);
});
Then("seul le plugin {texte} est proposé", async function (this: OctaveWorld, name: string) {
  await expect(plugins(this).listings).toHaveAccessibleName(name);
});
When("j'ouvre la démonstration de notes dans les options avancées", async function (this: OctaveWorld) {
  const page = plugins(this);
  await page.button("Installed").click();
  await page.advanced.click();
  await page.button("Add Notes demo").click();
});
Then("le plugin {texte} attend mon accord pour la connexion", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.button("Installed")).toHaveAttribute("aria-pressed", "true");
  await expect(page.pluginChoice(name, /I approve contacting/)).not.toBeChecked();
  await expect(page.pluginButton(name, "Connect")).toBeDisabled();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
});
When("j'ajoute le plugin {texte} du catalogue", async function (this: OctaveWorld, name: string) {
  await plugins(this).button(`Add ${name}`).click();
});
Then("les plugins indiquent {texte}", async function (this: OctaveWorld, text: string) { await expect(plugins(this).root).toContainText(text); });
When("je choisis le bot {texte} dans mes plugins", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.button("Installed").click();
  await page.target.selectOption({ label: name });
});
When("j'ouvre l'ancien lien des plugins de la conversation du bot", async function (this: OctaveWorld) {
  const path = new URL(this.app.page.url()).pathname.split("/bot/")[0];
  await this.app.visit(`${path}/bot/plugins`);
});
Then("mes plugins sont ouverts pour le bot {texte}", async function (this: OctaveWorld, name: string) {
  await expect(plugins(this).selected).toHaveText(name);
});

Then("le plugin {texte} est désactivé et ses outils sont masqués", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.switch(name)).toBeVisible();
  await expect(page.switch(name)).not.toBeChecked();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
  await expect(page.pluginQuery(name)).toBeHidden();
  await expect(page.pluginResults(name)).toBeHidden();
});
Then("le plugin {texte} ne peut pas être activé", async function (this: OctaveWorld, name: string) { await expect(plugins(this).switch(name)).toBeDisabled(); });
When("j'active le plugin {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).switch(name).click(); });
Then("le plugin {texte} propose ses outils sans lancer de recherche", async function (this: OctaveWorld, name: string) {
  await expect(plugins(this).switch(name)).toBeChecked();
  await expect(plugins(this).pluginButton(name, "Explore tools")).toBeVisible();
  await expect(plugins(this).pluginQuery(name)).toBeHidden();
});
When("j'explore les outils du plugin {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).pluginButton(name, "Explore tools").click(); });
Then("le plugin {texte} propose de chercher {texte}", async function (this: OctaveWorld, name: string, query: string) {
  await expect(plugins(this).pluginQuery(name)).toHaveValue(query);
  await expect(plugins(this).pluginResults(name)).toBeHidden();
});
When("je teste la recherche du plugin {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).pluginButton(name, "Test search").click(); });
Then("le plugin {texte} trouve {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(plugins(this).pluginResults(name)).toContainText(text); });
When("je désactive le plugin {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).switch(name).click(); });

When("j'importe le serveur local de notes de test", async function (this: OctaveWorld) {
  await plugins(this).importPlugins(JSON.stringify({ mcpServers: { "city-local": stdioFixture } }));
});
Then("{texte} attend mon accord avant le lancement", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.pluginButton(name, "Run and inspect")).toBeDisabled();
  await expect(page.pluginChoice(name, /I approve running/)).not.toBeChecked();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
  await expect(page.pluginResults(name)).toBeHidden();
});
When("j'autorise l'inspection de {texte}", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.field("env:NOTES_CODE").fill("demo-local");
  await page.pluginChoice(name, /I approve running/).check();
  await page.pluginButton(name, "Run and inspect").click();
});
Then("je dois choisir les outils de {texte} avant toute utilisation", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.pluginButton(name, "Enable selected tools")).toBeDisabled();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
});
When("j'accorde la recherche de villes à {texte}", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginChoice(name, /find_city/).check();
  await page.pluginButton(name, "Enable selected tools").click();
});
When("j'essaie l'outil de {texte} avec son exemple", async function (this: OctaveWorld, name: string) { await plugins(this).pluginButton(name, "Test tool").click(); });
When("je coupe le serveur {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).pluginButton(name, "Turn off and stop").click(); });

When("je relance l’inspection de {texte} sans ressaisie", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginChoice(name, /I approve running/).check();
  await page.pluginButton(name, "Run and inspect").click();
});
Then("{texte} conserve la sélection de recherche de villes", async function (this: OctaveWorld, name: string) {
  await expect(plugins(this).pluginChoice(name, /find_city/)).toBeChecked();
});
When("je supprime le serveur {texte} après confirmation", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginButton(name, "Remove").click();
  await expect(page.plugin(name)).toContainText("External data and shared connections are not deleted.");
  await page.pluginButton(name, "Remove server").click();
});
Then("la fiche {texte} a disparu mais {texte} reste au catalogue", async function (this: OctaveWorld, name: string, builtin: string) {
  await expect(plugins(this).plugin(name)).toHaveCount(0);
  await expect(plugins(this).plugin(builtin)).toBeVisible();
});

Given("une connexion Jira simulée", function (this: OctaveWorld) { realBots(this).simulateJira(); });
When("je confirme la connexion Jira sur le site de démonstration", async function (this: OctaveWorld) {
  await realBots(this).simulateJira().approve((await plugins(this).connectJira())!);
});
When("je consulte le ticket Jira de démonstration", async function (this: OctaveWorld) { await plugins(this).readJira(); });
When("je déconnecte Jira Cloud", async function (this: OctaveWorld) { await plugins(this).disconnectJira(); });
