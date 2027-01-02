import { After, Given, Then, When, type DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { realBots } from "../support/real-bots.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stdioFixture } from "../../../tools/plugins/fixtures.ts";
import { PluginsPage } from "../pages/plugins.ts";
import type { OctaveWorld } from "../support/world.ts";

const plugins = (world: OctaveWorld) => new PluginsPage(world.app.page);

When("j'ouvre les plugins globaux", async function (this: OctaveWorld) { await plugins(this).entry.click(); });
When("je ferme les plugins", async function (this: OctaveWorld) { await plugins(this).button("Close plugins").click(); });
Then("le catalogue de plugins est accessible", async function (this: OctaveWorld) {
  const page = plugins(this);
  await expect(page.title).toBeVisible();
  for (const name of ["Discover", "Installed"]) {
    const tab = page.button(name);
    await expect(tab).toBeVisible();
    await expect(tab).toHaveAttribute("aria-pressed", String(name === "Discover"));
    await expect(tab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(tab).toHaveCSS("border-top-width", "0px");
  }
});
Then("le catalogue propose ces plugins, sans rien d'autre :", async function (this: OctaveWorld, table: DataTable) {
  await expect(plugins(this).listings.first()).toBeVisible();
  expect(await plugins(this).shelves()).toEqual(table.raw());
});
Then("le plugin {texte} annonce {texte} avant tout ajout", async function (this: OctaveWorld, name: string, text: string) { await expect(plugins(this).offer(name)).toContainText(text); });
Then("le plugin {texte} du catalogue mène à sa fiche", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.add(name)).toHaveCount(0);
  await page.button(`Manage ${name}`).click();
  await expect(page.opened).toHaveText([name]);
  await expect(page.fold(name)).toBeFocused();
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
  await expect(page.pluginButton(name, "Run")).toBeHidden();
});
When("j'ajoute le plugin {texte} du catalogue", async function (this: OctaveWorld, name: string) { await plugins(this).add(name).click(); });
Then("les plugins indiquent {texte}", async function (this: OctaveWorld, text: string) { await expect(plugins(this).root).toContainText(text); });
When("j'ouvre mes plugins installés", async function (this: OctaveWorld) { await plugins(this).button("Installed").click(); });
When("je reviens au catalogue de plugins", async function (this: OctaveWorld) { await plugins(this).button("Discover").click(); });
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
  await expect(page.pluginButton(name, "Run")).toBeHidden();
  await expect(page.pluginQuery(name)).toBeHidden();
  await expect(page.pluginResults(name)).toBeHidden();
});
Then("le plugin {texte} ne peut pas être activé", async function (this: OctaveWorld, name: string) { await expect(plugins(this).switch(name)).toBeDisabled(); });
When("j'active le plugin {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).switch(name).click(); });
Then("le plugin {texte} propose de chercher {texte}", async function (this: OctaveWorld, name: string, query: string) {
  await expect(plugins(this).switch(name)).toBeChecked();
  await expect(plugins(this).pluginQuery(name)).toHaveValue(query);
  await expect(plugins(this).pluginResults(name)).toBeHidden();
});
When("j'essaie le plugin {texte} avec son exemple", async function (this: OctaveWorld, name: string) { await plugins(this).pluginButton(name, "Run").click(); });
Then("le plugin {texte} trouve {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(plugins(this).pluginResults(name)).toContainText(text); });
When("je désactive le plugin {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).switch(name).click(); });

When("j'importe le serveur local de notes de test", async function (this: OctaveWorld) {
  await plugins(this).importPlugins(JSON.stringify({ mcpServers: { "city-local": stdioFixture } }));
});
Then("{texte} attend mon accord avant le lancement", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.pluginButton(name, "Run and inspect")).toBeDisabled();
  await expect(page.pluginChoice(name, /I approve running/)).not.toBeChecked();
  await expect(page.pluginButton(name, "Run")).toBeHidden();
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
  await expect(page.pluginButton(name, "Run")).toBeHidden();
});
When("j'accorde la recherche de villes à {texte}", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginChoice(name, /find_city/).check();
  await page.pluginButton(name, "Enable selected tools").click();
});
When("je coupe le serveur {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).pluginButton(name, "Turn off and stop").click(); });

When("je relance l’inspection de {texte} sans ressaisie", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginChoice(name, /I approve running/).check();
  await page.pluginButton(name, "Run and inspect").click();
});
Then("{texte} conserve la sélection de recherche de villes", async function (this: OctaveWorld, name: string) {
  await expect(plugins(this).pluginChoice(name, /find_city/)).toBeChecked();
});
When("je supprime le serveur {texte} du bot après confirmation", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginButton(name, "Remove").click();
  await expect(page.plugin(name)).toContainText("External data and shared connections are not deleted.");
  await page.pluginButton(name, "Remove server").click();
});
When("je supprime le plugin {texte} après confirmation", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.open(name);
  await page.pluginButton(name, "Remove").click();
  await expect(page.plugin(name)).toContainText("Your data at the publisher stays.");
  await page.pluginButton(name, "Remove plugin").click();
});
Then("la fiche {texte} a disparu mais {texte} reste au catalogue", async function (this: OctaveWorld, name: string, builtin: string) {
  await expect(plugins(this).plugin(name)).toHaveCount(0);
  await expect(plugins(this).plugin(builtin)).toBeVisible();
});

Given("l'app Google d'Octave et un Google simulé", function (this: OctaveWorld) { realBots(this).simulateGoogle(); });
When("j'accepte Octave sur la page de Google simulée", async function (this: OctaveWorld) {
  const link = plugins(this).dialog.getByRole("link", { name: "Open accounts.google.com ↗", exact: true });
  expect(await realBots(this).simulateGoogle().approve((await link.getAttribute("href"))!)).toContain("Return to Octave");
});
Then("aucun bouton {texte} n'est proposé dans les options avancées", async function (this: OctaveWorld, name: string) {
  await plugins(this).advanced.click();
  await expect(plugins(this).button("Add server")).toBeVisible();
  await expect(plugins(this).button(name)).toHaveCount(0);
});
Given("une connexion Jira simulée", function (this: OctaveWorld) { realBots(this).simulateJira(); });
When("je confirme la connexion Jira sur le site de démonstration", async function (this: OctaveWorld) {
  await realBots(this).simulateJira().approve((await plugins(this).connectJira())!);
});
When("je consulte le ticket Jira de démonstration", async function (this: OctaveWorld) { await plugins(this).readJira(); });
When("je déconnecte Jira Cloud", async function (this: OctaveWorld) { await plugins(this).disconnectJira(); });

// Ajouter un plugin : un collage ou une carte, un accord, puis ce qu'Octave peut faire.
const editor = (world: OctaveWorld) => realBots(world).simulateVendor();
Given("un éditeur de plugins fictif", async function (this: OctaveWorld) { await editor(this); });
Given("cet éditeur demande un compte", async function (this: OctaveWorld) { (await editor(this)).state.account = true; });
Given("cet éditeur n'accepte qu'une clé", async function (this: OctaveWorld) { Object.assign((await editor(this)).state, { account: true, open: false }); });
Given("cet éditeur est en panne", async function (this: OctaveWorld) { (await editor(this)).state.status = 503; });
When("cet éditeur fonctionne de nouveau", async function (this: OctaveWorld) { (await editor(this)).state.status = 0; });
Given("un coffre du système fermé", function (this: OctaveWorld) { realBots(this).vault.available = false; });
When("j'ouvre le coffre du système", function (this: OctaveWorld) { realBots(this).vault.available = true; });

When("je colle l'adresse de cet éditeur", async function (this: OctaveWorld) { await plugins(this).paste((await editor(this)).url); });
When("je colle un mcp.json qui lance un programme de notes", async function (this: OctaveWorld) {
  await plugins(this).paste(JSON.stringify({ mcpServers: { "city-notes": { ...stdioFixture, allowedTools: undefined } } }));
});
When("je choisis un fichier mcp.json avec deux serveurs", async function (this: OctaveWorld) {
  await plugins(this).openFile("mcp.json", JSON.stringify({ mcpServers: { first: { url: "https://one.example.com/mcp" }, second: { command: "npx", args: ["-y", "demo-mcp"], env: { DEMO_TOKEN: "private-demo-value" } } } }));
});
When("je choisis un fichier sans serveur", async function (this: OctaveWorld) { await plugins(this).openFile("notes.json", '{"hello":"world"}'); });
Then("Octave reconnaît {texte} sans rien lancer ni joindre", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await expect(page.recognized).toHaveCount(1);
  await expect(page.recognized).toHaveAccessibleName(name);
  await expect(page.search).toHaveValue("");
  await expect(page.listings).toHaveCount(0);
  expect((await editor(this)).state.requests).toBe(0);
});
Then("Octave reconnaît les serveurs {texte} et {texte} sans montrer leurs clés", async function (this: OctaveWorld, first: string, second: string) {
  const page = plugins(this);
  await expect(page.recognized.getByRole("heading")).toHaveText([first, second]);
  await expect(page.root).not.toContainText("private-demo-value");
});
When("je demande à ajouter {texte}", async function (this: OctaveWorld, name: string) {
  await plugins(this).recognized.and(plugins(this).plugin(name)).getByRole("button").click();
});
Then("la fenêtre annonce {texte}", async function (this: OctaveWorld, title: string) { await expect(plugins(this).dialog).toHaveAccessibleName(title); });
Then("la fenêtre explique {texte}", async function (this: OctaveWorld, text: string) { await expect(plugins(this).dialog).toContainText(text); });
Then("la fenêtre des plugins est fermée", async function (this: OctaveWorld) { await expect(plugins(this).dialog).toHaveCount(0); });
When("je réponds {texte} dans la fenêtre", async function (this: OctaveWorld, name: string) { await plugins(this).choice(name).click(); });
When("je saisis la valeur {texte} demandée", async function (this: OctaveWorld, name: string) { await plugins(this).value(name).fill("demo-local"); });
When("je saisis la clé de mon compte", async function (this: OctaveWorld) {
  const { state } = await editor(this);
  state.access = "demo-personal-key";
  await plugins(this).value("Key or token").fill(state.access);
});
When("je saisis une clé refusée par l'éditeur", async function (this: OctaveWorld) {
  (await editor(this)).state.access = "demo-personal-key";
  await plugins(this).value("Key or token").fill("demo-mistyped-key");
});
Given("cet éditeur demande un compte mais refuse les nouvelles applications", async function (this: OctaveWorld) { Object.assign((await editor(this)).state, { account: true, refuseApps: true }); });
Given("cet éditeur fait connecter ses comptes sur un autre site", async function (this: OctaveWorld) { Object.assign((await editor(this)).state, { account: true, elsewhere: true }); });
When("j'importe le serveur de cet éditeur pour le bot", async function (this: OctaveWorld) {
  await plugins(this).importPlugins(JSON.stringify({ mcpServers: { vendor: { url: (await editor(this)).url } } }));
});
When("j'autorise le contact avec {texte}", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.pluginChoice(name, /I approve contacting/).check();
  await page.pluginButton(name, "Connect and inspect").click();
});
Then("la fonction {texte} de {texte} n'est pas proposée au bot", async function (this: OctaveWorld, tool: string, name: string) {
  const page = plugins(this);
  await expect(page.plugin(name)).toContainText(`Not given to bots, because they can change something: ${tool}.`);
  await expect(page.pluginChoice(name, new RegExp(tool))).toHaveCount(0);
  await expect(page.pluginChoice(name, /search_docs/)).toHaveCount(1);
});
Given("un coffre du système lent", function (this: OctaveWorld) { realBots(this).vault.hold(); });
When("le coffre du système a fini d'enregistrer", function (this: OctaveWorld) { realBots(this).vault.release(); });
Then("cet éditeur n'a jamais été contacté", async function (this: OctaveWorld) { expect((await editor(this)).state.requests).toBe(0); });
When("je choisis un fichier mcp.json avec deux serveurs de cet éditeur", async function (this: OctaveWorld) {
  const { url } = await editor(this);
  await plugins(this).openFile("mcp.json", JSON.stringify({ mcpServers: { docs: { url }, tickets: { url: `${url}?team=demo` } } }));
});
Then("il reste {texte} à ajouter", async function (this: OctaveWorld, name: string) { await expect(plugins(this).recognized.getByRole("heading")).toHaveText([name]); });
When("je limite ce plugin à la session ouverte", async function (this: OctaveWorld) { await plugins(this).scope(/^Only “Voyage”$/).check(); });
When("j'accepte sur le site de l'éditeur", async function (this: OctaveWorld) { expect(await plugins(this).approveSignIn()).toContain("Return to Octave"); });
Then("la fonction {texte}, qui peut modifier quelque chose, attend mon choix", async function (this: OctaveWorld, name: string) { await expect(plugins(this).function(name)).not.toBeChecked(); });
When("je choisis aussi la fonction {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).function(name).check(); });
Then("le plugin {texte} est {texte}", async function (this: OctaveWorld, name: string, state: string) {
  const page = plugins(this);
  await expect(page.button("Installed")).toHaveAttribute("aria-pressed", "true");
  await expect(page.state(name)).toContainText(state);
});
Then("toutes les sessions peuvent utiliser {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).open(name); await expect(plugins(this).scopeOf(name, "Every session")).toHaveAttribute("aria-pressed", "true"); });
Then("seule la session ouverte peut utiliser {texte}", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.open(name);
  await expect(page.scopeOf(name, "Only some")).toHaveAttribute("aria-pressed", "true");
  await expect(page.plugin(name).getByRole("switch", { name: new RegExp(`^Allow ${name} for This session · Voyage`) })).toBeChecked();
});
When("je donne {texte} à l'autre session", async function (this: OctaveWorld, name: string) { await plugins(this).otherSession(name).click(); });
Then("l'autre session peut toujours utiliser {texte}", async function (this: OctaveWorld, name: string) { await expect(plugins(this).otherSession(name)).toBeChecked(); });
When("cet éditeur se met à demander un compte", async function (this: OctaveWorld) { (await editor(this)).state.account = true; });
When("je lance la fonction {texte} de {texte}", async function (this: OctaveWorld, tool: string, name: string) { await plugins(this).run(name, tool); });
Then("la fenêtre propose de garder les sessions déjà autorisées", async function (this: OctaveWorld) { await expect(plugins(this).scope("The sessions already allowed")).toBeChecked(); });
When("je clique sur {texte} dans la fiche {texte}", async function (this: OctaveWorld, button: string, name: string) { await plugins(this).pluginButton(name, button).click(); });
When("je retire la fonction {texte} de {texte}", async function (this: OctaveWorld, tool: string, name: string) {
  await plugins(this).open(name);
  await plugins(this).tool(name, tool).uncheck();
});
Then("{texte} sépare ce qui lit seulement de la fonction {texte}", async function (this: OctaveWorld, name: string, tool: string) {
  const page = plugins(this), reads = page.functions(name, "Only reads"), writes = page.functions(name, "Can change something");
  await expect(reads).toContainText("6 of 6 on");
  await expect(reads.getByRole("checkbox", { name: tool, exact: true })).toHaveCount(0);
  await expect(writes).toContainText("0 of 1 on");
  await expect(writes.getByRole("checkbox", { name: tool, exact: true })).not.toBeChecked();
});
// Le second choix part pendant que le premier s'enregistre : aucun des deux ne doit se perdre.
When("je retire d'affilée les fonctions {texte} et {texte} de {texte}", async function (this: OctaveWorld, first: string, second: string, name: string) {
  for (const tool of [first, second]) await plugins(this).tool(name, tool).click();
});
Then("{texte} dit que la fonction {texte} sert à {texte}", async function (this: OctaveWorld, name: string, tool: string, text: string) { await expect(plugins(this).tool(name, tool)).toHaveAccessibleDescription(text); });
When("la page tarde à relire ses plugins", async function (this: OctaveWorld) { await plugins(this).delayList(1_500); });
When("je retire {texte} de {texte}, puis {texte} dès que le premier choix est enregistré", async function (this: OctaveWorld, first: string, name: string, second: string) {
  const page = plugins(this), saved = page.saved();
  await page.tool(name, first).click();
  await saved;
  await page.tool(name, second).click();
});
Then("{texte} n'affiche aucun refus", async function (this: OctaveWorld, name: string) { await expect(plugins(this).plugin(name).getByRole("alert")).toHaveCount(0); });
When("je clique sur l'état de {texte}, à côté de son nom", async function (this: OctaveWorld, name: string) { await plugins(this).clickState(name); });
When("j'ouvre la fiche {texte} au clavier", async function (this: OctaveWorld, name: string) { await plugins(this).fold(name).press("Enter"); });
Then("aucune fiche n'est ouverte", async function (this: OctaveWorld) { await expect(plugins(this).opened).toHaveCount(0); });
When("je referme puis rouvre la fiche {texte}", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.fold(name).click();
  await expect(page.address).toBeHidden();
  await page.fold(name).click();
});
When("je choisis d'essayer la fonction {texte} de {texte} au clavier", async function (this: OctaveWorld, tool: string, name: string) {
  await plugins(this).picker(name).focus();
  await plugins(this).picker(name).selectOption(tool);
});
Then("le curseur reste sur le choix de la fonction de {texte}", async function (this: OctaveWorld, name: string) {
  await expect(plugins(this).plugin(name).getByRole("form", { name: `Try ${name} whoami`, exact: true })).toBeVisible();
  await expect(plugins(this).picker(name)).toBeFocused();
});
When("je donne {texte} au bot {texte}", async function (this: OctaveWorld, name: string, bot: string) { await plugins(this).switch(`Allow ${name} for Bot · ${bot}`).click(); });
When("je retire {texte} à toutes les sessions", async function (this: OctaveWorld, name: string) { await plugins(this).scopeOf(name, "Only some").click(); });
Then("l'état de {texte} tient en quatre lignes au plus", async function (this: OctaveWorld, name: string) {
  const lines = await plugins(this).state(name).locator(".plugin-state").first().evaluate(text => text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight));
  expect(lines).toBeLessThanOrEqual(4);
});
Then("aucun bot n'est proposé pour {texte}", async function (this: OctaveWorld, name: string) { await expect(plugins(this).botSwitches(name)).toHaveCount(0); });
When("j'importe un serveur nommé {texte} qui mène ailleurs", async function (this: OctaveWorld, name: string) {
  await plugins(this).importPlugins(JSON.stringify({ mcpServers: { [name]: { url: "https://ailleurs.example/mcp" } } }));
  await expect(plugins(this).plugin(name)).toBeVisible();
});
Then("le catalogue ne dit pas que {texte} est installé", async function (this: OctaveWorld, name: string) { await expect(plugins(this).button(`Manage ${name}`)).toHaveCount(0); });
When("j'éteins toutes les lectures de {texte}", async function (this: OctaveWorld, name: string) {
  await plugins(this).functions(name, "Only reads").getByRole("button", { name: /^Turn all off/ }).click();
});
When("j'allume toutes les lectures de {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).functions(name, "Only reads").getByRole("button", { name: /^Turn all on/ }).click(); });
When("j'ouvre la fiche {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).fold(name).click(); });
Then("seule la fiche {texte} est ouverte", async function (this: OctaveWorld, name: string) { await expect(plugins(this).opened).toHaveText([name]); });
Then("la fenêtre mène à {texte}", async function (this: OctaveWorld, url: string) { await expect(plugins(this).dialog.getByRole("link")).toHaveAttribute("href", url); });
When("cet éditeur change de site de connexion", async function (this: OctaveWorld) { (await editor(this)).state.elsewhere = true; });
Given("cet éditeur attend une clé dans ses réglages", async function (this: OctaveWorld) { (await editor(this)).state.header = { name: "x-api-key", value: "demo-local" }; });
When("je colle un mcp.json qui laisse cette clé à remplir", async function (this: OctaveWorld) {
  await plugins(this).paste(JSON.stringify({ mcpServers: { vendor: { url: (await editor(this)).url, headers: { "X-Api-Key": "<your key>" } } } }));
});
When("cet éditeur remplace ma clé", async function (this: OctaveWorld) { (await editor(this)).state.header!.value = "demo-renewed-key"; });
When("je saisis la nouvelle clé {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).value(name).fill("demo-renewed-key"); });
When("je colle un mcp.json qui règle aussi le dossier et le réseau d'un programme", async function (this: OctaveWorld) {
  await plugins(this).paste(JSON.stringify({ mcpServers: { relay: { command: "npx", args: ["-y", "relay-mcp"], cwd: "/tmp", env: { HTTPS_PROXY: "http://proxy.example:8080", RELAY_CODE: "private-demo-value" } } } }));
});
Then("la fenêtre ne montre pas {texte}", async function (this: OctaveWorld, text: string) { await expect(plugins(this).dialog).not.toContainText(text); });
When("cet éditeur accepte de nouveau mon ancienne clé", async function (this: OctaveWorld) { Object.assign((await editor(this)).state, { silent: false, header: { name: "x-api-key", value: "demo-local" } }); });
When("je commence à écrire un serveur nommé {texte}", async function (this: OctaveWorld, name: string) { await plugins(this).draftServer(name); });
Then("le serveur que j'écris s'appelle toujours {texte}", async function (this: OctaveWorld, name: string) { await expect(plugins(this).field("Server name")).toHaveValue(name); });
When("je commence à changer l'adresse de {texte} pour {texte}", async function (this: OctaveWorld, name: string, url: string) { await plugins(this).draftAddress(name, url); });
Then("l'adresse que j'écris est toujours {texte}", async function (this: OctaveWorld, url: string) { await expect(plugins(this).address).toHaveValue(url); });
When("j'abandonne ce serveur", async function (this: OctaveWorld) { await plugins(this).button("Cancel").click(); });
// Assez long pour que la page, qui attend un serveur, ait relu deux fois sa liste.
When("la page ne joint plus le service pendant quelques secondes", async function (this: OctaveWorld) { await plugins(this).loseService(4_500); });
Then("la fiche {texte} dit {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(plugins(this).plugin(name)).toContainText(text); });
When("cet éditeur reste muet", async function (this: OctaveWorld) { expect((await editor(this)).state.silent).toBe(true); });
When("j'attends sans rien faire", async function (this: OctaveWorld) { await expect(plugins(this).dialog).toHaveCount(0); });
When("cet éditeur ne répond plus", async function (this: OctaveWorld) { (await editor(this)).state.silent = true; });
Then("Octave attend cet éditeur", async function (this: OctaveWorld) { const { state } = await editor(this); await expect.poll(() => state.waiting).toBe(1); });
Then("Octave n'attend plus cet éditeur", async function (this: OctaveWorld) { const { state } = await editor(this); await expect.poll(() => state.waiting).toBe(0); });
When("j'importe Chrome DevTools sans le lancer", async function (this: OctaveWorld) {
  await plugins(this).importPlugins(JSON.stringify({ mcpServers: { "chrome-devtools": { command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] } } }));
});
When("je modifie le plugin {texte} sans rien changer", async function (this: OctaveWorld, name: string) {
  const page = plugins(this);
  await page.open(name);
  await page.pluginButton(name, "Technical details").click();
  await page.pluginButton(name, "Edit").click();
  await page.pluginButton(name, "Replace server").click();
  await expect(page.serverName(name)).toHaveCount(0);
});
const folders = new WeakMap<OctaveWorld, string>();
After(function (this: OctaveWorld) { const folder = folders.get(this); if (folder) rmSync(folder, { recursive: true, force: true }); });
When("je colle un mcp.json qui lance un programme capable seulement de modifier", async function (this: OctaveWorld) {
  const folder = mkdtempSync(join(tmpdir(), "octave-writer-"));
  folders.set(this, folder);
  await plugins(this).paste(JSON.stringify({ mcpServers: { cities: { command: process.execPath, args: [resolve("tools/plugins/writer.ts"), join(folder, "pid")] } } }));
});
Then("ce programme est arrêté", async function (this: OctaveWorld) {
  const pid = Number(readFileSync(join(folders.get(this)!, "pid"), "utf8"));
  expect(pid).toBeGreaterThan(0);
  await expect.poll(() => { try { process.kill(pid, 0); return "running"; } catch { return "stopped"; } }).toBe("stopped");
});
