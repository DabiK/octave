// Étapes des objectifs, des automatisations, de l'activité et des réglages d'un bot.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { stdioFixture } from "../../../tools/plugins/fixtures.ts";
import { homeLauncher } from "../support/home-launcher.ts";
import { fakeBots } from "../support/fake-bots.ts";
import type { OctaveWorld } from "../support/world.ts";
import { bots, panel } from "./bots.steps.ts";
import type { BotTab } from "../pages/bot-panel.ts";

// ---------------------------------------------------------------- Objectifs et cartes

When("je choisis {texte} sur {texte}", async function (this: OctaveWorld, button: string, name: string) { await panel(this).cardButton(name, button).click(); });
When("j'ouvre {texte} dans le panneau", async function (this: OctaveWorld, name: string) { await panel(this).openCard(name); });
Then("{texte} montre {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(panel(this).card(name)).toContainText(text); });
Then("{texte} propose maintenant {texte}", async function (this: OctaveWorld, name: string, button: string) { await expect(panel(this).cardButton(name, button)).toBeVisible(); });
Then("{texte} a disparu du panneau", async function (this: OctaveWorld, name: string) { await expect(panel(this).card(name)).toHaveCount(0); });
When("je crée l'objectif {texte} fini quand {texte}", async function (this: OctaveWorld, title: string, doneWhen: string) {
  await panel(this).button("New goal").click();
  const form = panel(this).form("New goal");
  await form.getByLabel("Goal", { exact: true }).fill(title);
  await form.getByLabel("It is done when", { exact: true }).fill(doneWhen);
  await form.getByRole("button", { name: "Create goal" }).click();
});
When("je commence l'objectif {texte}", async function (this: OctaveWorld, title: string) {
  await panel(this).button("New goal").click();
  await panel(this).newGoal.fill(title);
});
Then("l'objectif en cours de saisie reste {texte}", async function (this: OctaveWorld, title: string) { await expect(panel(this).newGoal).toHaveValue(title); });
Given("le bot {texte} a lu un message extérieur, puis proposé l'objectif {texte} et créé l'automatisation {texte}", function (this: OctaveWorld, name: string, goal: string, automation: string) {
  fakeBots(this).readOutside(name, goal, automation);
});
When("je change son critère de fin en {texte}", async function (this: OctaveWorld, doneWhen: string) {
  await panel(this).button("Edit").click();
  const form = panel(this).form("Edit this goal");
  await form.getByLabel("It is done when", { exact: true }).fill(doneWhen);
  await form.getByRole("button", { name: "Save", exact: true }).click();
});

// ---------------------------------------------------------------- Automatisations

const sheet = (world: OctaveWorld) => panel(world).root.getByRole("form", { name: /automation$/ });
When("je prépare une automatisation {texte} qui dit {texte}", async function (this: OctaveWorld, name: string, instruction: string) {
  await panel(this).button("New automation").click();
  await sheet(this).getByLabel("Name", { exact: true }).fill(name);
  await sheet(this).getByLabel(/^What should/).fill(instruction);
});
When("je la règle chaque {texte} à {texte}", async function (this: OctaveWorld, rhythm: string, time: string) {
  await sheet(this).getByRole("combobox", { name: "Rhythm" }).selectOption({ label: rhythm });
  await sheet(this).getByLabel("Time", { exact: true }).fill(time);
});
When("j'écris l'expression cron {texte}", async function (this: OctaveWorld, expression: string) {
  await sheet(this).getByRole("button", { name: "Write a cron expression" }).click();
  await sheet(this).getByLabel("Cron expression").fill(expression);
});
When("je change l'expression cron en {texte}", async function (this: OctaveWorld, expression: string) { await sheet(this).getByLabel("Cron expression").fill(expression); });
When("je la règle une seule fois, le {texte} à {texte}", async function (this: OctaveWorld, date: string, time: string) {
  await sheet(this).getByRole("button", { name: "Once", exact: true }).click();
  await sheet(this).getByLabel("Date", { exact: true }).fill(date);
  await sheet(this).getByLabel("Time", { exact: true }).fill(time);
});
When("je change sa date pour le {texte}", async function (this: OctaveWorld, date: string) { await sheet(this).getByLabel("Date", { exact: true }).fill(date); });
When("je la règle pour quand un autre programme l'appelle", async function (this: OctaveWorld) { await sheet(this).getByRole("button", { name: "When called", exact: true }).click(); });
const save = (world: OctaveWorld) => sheet(world).getByRole("button", { name: /^(Create|Save)$/ });
Then("l'automatisation ne peut pas être enregistrée", async function (this: OctaveWorld) { await expect(save(this)).toBeDisabled(); });
When("j'enregistre l'automatisation", async function (this: OctaveWorld) { await save(this).click(); });
When("je coupe {texte}", async function (this: OctaveWorld, name: string) { await panel(this).switch(`${name} is on`).click(); });

When("l'automatisation {texte} du bot {texte} se déclenche, et il répond {texte}", function (this: OctaveWorld, name: string, bot: string, answer: string) {
  const { automations } = fakeBots(this).named(bot).bot, { id, trigger } = automations.find(item => item.name === name)!;
  fakeBots(this).engineOf(bot).event(`${id}:essai`, trigger.type === "hook" ? "hook" : "schedule", answer);
});
Then("le fil dit que {texte} a lancé ce tour", async function (this: OctaveWorld, name: string) {
  await expect(this.app.thread.eventWakes).toHaveText([`Turn started by “${name}”, without a message from you`]);
});

const secrets = new WeakMap<OctaveWorld, string>();
const secretOf = async (world: OctaveWorld) => (await panel(world).secret.innerText()).match(/Bearer ([\w-]{8,})/)![1]!;
Then("le secret de {texte} est montré avec un exemple à copier", async function (this: OctaveWorld, name: string) {
  await expect(panel(this).secret).toContainText(`${name} is ready`);
  const secret = await secretOf(this);
  secrets.set(this, secret);
  await expect(panel(this).secret).toContainText(/curl http:\/\/127\.0\.0\.1:\d+\/hooks\//);
  await expect(panel(this).secret).toContainText(`Authorization: Bearer ${secret}`);
});
When("un autre programme appelle cette adresse avec {texte}", async function (this: OctaveWorld, body: string) {
  const address = (await panel(this).secret.innerText()).match(/http:\/\/127\.0\.0\.1:\d+\/hooks\/\w+/)![0];
  const reply = await fetch(address, { method: "POST", headers: { Authorization: `Bearer ${secrets.get(this)!}` }, body });
  expect(reply.status).toBe(202);
});
Then("le secret n'est plus nulle part dans la page", async function (this: OctaveWorld) {
  await expect(panel(this).secret).toHaveCount(0);
  const secret = secrets.get(this)!;
  expect(await this.app.page.content()).not.toContain(secret);
  expect(await this.app.page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]))).not.toContain(secret);
});
When("je demande un nouveau secret pour {texte}", async function (this: OctaveWorld, name: string) {
  await panel(this).cardButton(name, "New secret").click();
  await panel(this).confirm("Make a new secret");
});
Then("le même secret est encore montré", async function (this: OctaveWorld) {
  await expect(panel(this).secret).toBeVisible();
  expect(await secretOf(this)).toBe(secrets.get(this));
});
Then("l'automatisation en cours de saisie dit {texte}", async function (this: OctaveWorld, instruction: string) { await expect(sheet(this).getByLabel(/^What should/)).toHaveValue(instruction); });
Then("un autre secret est montré", async function (this: OctaveWorld) {
  await expect(panel(this).secret).toBeVisible();
  expect(await secretOf(this)).not.toBe(secrets.get(this));
});

// ---------------------------------------------------------------- Activité

When("j'ouvre la notification {texte}", async function (this: OctaveWorld, title: string) { await panel(this).notice(title).getByRole("button", { name: /^Open/ }).click(); });
When("je remonte ses notifications et son trafic jusqu'au début", async function (this: OctaveWorld) {
  await panel(this).toTheEnd("Older notifications");
  await panel(this).toTheEnd("Older activity");
});
When("je remonte ses notifications jusqu'au début", async function (this: OctaveWorld) { await panel(this).toTheEnd("Older notifications"); });
Then("le panneau liste {int} notifications", async function (this: OctaveWorld, notices: number) {
  await expect(panel(this).alert).toHaveCount(0);
  await expect(panel(this).notices).toHaveCount(notices);
});
Then("le panneau liste {int} notifications et {int} lignes de trafic", async function (this: OctaveWorld, notices: number, flows: number) {
  await expect(panel(this).alert).toHaveCount(0);
  await expect(panel(this).notices).toHaveCount(notices);
  await expect(panel(this).flows).toHaveCount(flows);
});
Then("la ligne {texte} du trafic dit {texte}", async function (this: OctaveWorld, text: string, status: string) { await expect(panel(this).flow(text)).toContainText(status); });

Given("une fenêtre qui n'est pas regardée, avec les notifications du système permises", function (this: OctaveWorld) {
  const previous = this.beforeOpen;
  this.beforeOpen = async page => {
    await previous?.(page);
    // Le système n'affiche rien ici : la page reçoit une classe Notification qui retient ce qu'on lui demande.
    await page.addInitScript(() => {
      const shown: { title: string; onclick?: () => void; close(): void }[] = [];
      class Shown { static permission = "granted"; static requestPermission = async () => "granted"; title: string; onclick?: () => void; constructor(title: string) { this.title = title; shown.push(this); } close() {} }
      Object.assign(globalThis, { Notification: Shown, notificationsShown: shown });
      Document.prototype.hasFocus = () => false;
    });
  };
});
When("le bot {texte} annonce {texte}", function (this: OctaveWorld, name: string, title: string) {
  fakeBots(this).notify(name, { kind: "goal", title, text: "Quitter l’API v2 du prestataire de paiement.", target: { view: "goals", id: "v3" } });
});
type Shown = { notificationsShown: { title: string; onclick?: () => void }[] };
Then("le système affiche la notification {texte}", async function (this: OctaveWorld, title: string) {
  await expect.poll(() => this.app.page.evaluate(() => (globalThis as unknown as Shown).notificationsShown.map(item => item.title)), { timeout: 10_000 }).toEqual([title]);
});
When("j'ouvre la notification du système", async function (this: OctaveWorld) { await this.app.page.evaluate(() => { (globalThis as unknown as Shown).notificationsShown[0]!.onclick?.(); }); });

// ---------------------------------------------------------------- Réglages

Given("l'app dont la fenêtre de choix rend le dossier {texte}", function (this: OctaveWorld, folder: string) { const launcher = homeLauncher(this); launcher.picked = launcher.path(folder); });
When("j'écris {texte} dans le réglage {texte} et j'enregistre", async function (this: OctaveWorld, value: string, label: string) {
  await panel(this).field(label).fill(value);
  await panel(this).button("Save").click();
  await expect(panel(this).button("Save")).toHaveCount(0);
});
When("je tape {texte} dans le réglage {texte} sans l'enregistrer", async function (this: OctaveWorld, value: string, label: string) { await panel(this).field(label).fill(value); });
When("je tape {texte} dans le réglage {texte} et je valide", async function (this: OctaveWorld, value: string, label: string) {
  await panel(this).field(label).fill(value);
  await panel(this).field(label).press("Enter");
});
When("je coupe le réglage {texte} au clavier", async function (this: OctaveWorld, label: string) {
  await panel(this).switch(label).press("Space");
  await expect(panel(this).switch(label)).not.toBeChecked();
});
Then("le réglage {texte} garde le focus", async function (this: OctaveWorld, label: string) {
  await expect(panel(this).field(label)).toBeEnabled();
  await expect(panel(this).field(label)).toBeFocused();
});
When("je passe au réglage {texte}, et la page enregistre", async function (this: OctaveWorld, label: string) {
  const kept = this.app.page.waitForResponse(response => response.url().endsWith("/api/bots") && !!response.request().postData()?.includes('"action":"update"'));
  await panel(this).field(label).focus();
  await kept;
});
When("je règle {texte} sur {texte}", async function (this: OctaveWorld, label: string, value: string) { await panel(this).set(label, value); });
Then("le réglage {texte} vaut {texte}", async function (this: OctaveWorld, label: string, value: string) { await expect(panel(this).field(label)).toHaveValue(value); });
When("je coupe le réglage {texte}", async function (this: OctaveWorld, label: string) { await panel(this).switch(label).click(); await expect(panel(this).switch(label)).not.toBeChecked(); });
When("j'active le réglage {texte}", async function (this: OctaveWorld, label: string) { await panel(this).switch(label).click(); await expect(panel(this).switch(label)).toBeChecked(); });
Then("le réglage {texte} est coupé", async function (this: OctaveWorld, label: string) { await expect(panel(this).switch(label)).not.toBeChecked(); });
Then("le réglage {texte} est actif", async function (this: OctaveWorld, label: string) { await expect(panel(this).switch(label)).toBeChecked(); });
When("j'arrête le bot", async function (this: OctaveWorld) { await panel(this).button("Stop").click(); });
Given("un service qui sait aussi relier {texte}, avec {texte} et {texte}", function (this: OctaveWorld, label: string, first: string, second: string) {
  fakeBots(this).connectors.push({ type: label.toLowerCase(), label, ...(label === "Slack" ? { mentions: true as const, prefix: "!" } : {}), steps: ["Create an app.", "Copy its two tokens."], fields: [first, second].map((field, index) => ({ name: `key${index}`, label: field, help: "From the app page.", secret: true as const })) });
});
Given("le bot {texte} relié à {texte} pour {texte}, dont le jeton est refusé", function (this: OctaveWorld, name: string, app: string, person: string) { fakeBots(this).cut(name, app, person); });
When("je demande à relier {texte}", async function (this: OctaveWorld, app: string) { await panel(this).connection(app).getByRole("button", { name: "Connect", exact: true }).click(); });
Then("le formulaire de {texte} demande {texte} puis {texte}", async function (this: OctaveWorld, app: string, first: string, second: string) {
  const form = panel(this).form(`Connect ${app}`);
  await expect(form.getByLabel(first)).toBeFocused();
  await form.getByLabel(first).fill("un");
  await expect(form.getByRole("button", { name: "Connect", exact: true })).toBeDisabled();
  await form.getByLabel(second).fill("deux");
  await expect(form.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
});
Then("les réglages disent {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).messaging).toContainText(text); });
Then("l'onglet {texte} signale une messagerie coupée", async function (this: OctaveWorld, view: BotTab) { await expect(panel(this).tab(view)).toHaveAccessibleName(`${view}, offline`); });
When("je relie {texte} avec le jeton {texte}", async function (this: OctaveWorld, app: string, token: string) {
  await panel(this).connection(app).getByRole("button", { name: "Connect", exact: true }).click();
  const form = panel(this).form(`Connect ${app}`);
  await form.getByLabel("Bot token").fill(token);
  await form.getByRole("button", { name: "Connect", exact: true }).click();
});
Then("la messagerie {texte} dit {texte}", async function (this: OctaveWorld, app: string, text: string) { await expect(panel(this).connection(app)).toContainText(text); });
Then("la messagerie {texte} ne montre plus {texte}", async function (this: OctaveWorld, app: string, text: string) { await expect(panel(this).connection(app)).not.toContainText(text); });
Then("le jeton n'est affiché nulle part", async function (this: OctaveWorld) { await expect(panel(this).form("Connect Telegram")).toHaveCount(0); await expect(panel(this).root).not.toContainText("123456:"); });
When("{texte} envoie le code de {texte}", async function (this: OctaveWorld, person: string, name: string) { fakeBots(this).pair(name, person); });
When("je déconnecte {texte}", async function (this: OctaveWorld, app: string) {
  await panel(this).connection(app).getByRole("button", { name: "Disconnect", exact: true }).click();
  await panel(this).confirm("Disconnect it");
});
When("je choisis {texte} pour la connexion {texte}", async function (this: OctaveWorld, button: string, app: string) { await panel(this).connectionButton(app, button).click(); });
Then("la connexion {texte} bloque {texte}", async function (this: OctaveWorld, app: string, button: string) { await expect(panel(this).connectionButton(app, button)).toBeDisabled(); });
Then("la connexion {texte} ne propose pas {texte}", async function (this: OctaveWorld, app: string, button: string) { await expect(panel(this).connectionButton(app, button)).toHaveCount(0); });
When("je coche {texte} pour {texte}", async function (this: OctaveWorld, label: string, app: string) { await panel(this).grant(app, label).check(); });
Then("la permission {texte} de {texte} est décochée", async function (this: OctaveWorld, label: string, app: string) { await expect(panel(this).grant(app, label)).not.toBeChecked(); });
Then("le QR WhatsApp est affiché", async function (this: OctaveWorld) { await expect(panel(this).qr).toBeVisible(); });
Then("le QR WhatsApp a disparu", async function (this: OctaveWorld) { await expect(panel(this).qr).toHaveCount(0); });
When("le fournisseur confirme la connexion de {texte}", function (this: OctaveWorld, name: string) { fakeBots(this).authorize(name); });
When("je renseigne le client OAuth de bureau", async function (this: OctaveWorld) { await panel(this).fillOAuth(); });
When("je filtre les nouveaux mails par {texte}", async function (this: OctaveWorld, filter: string) { await panel(this).field("Event filter").fill(filter); });
Then("le lien Google est affiché sans le secret du client", async function (this: OctaveWorld) {
  await expect(panel(this).google).toHaveAttribute("href", /^https:\/\/accounts\.google\.com\//);
  await expect(panel(this).field("Client secret")).toHaveCount(0);
  await expect(panel(this).root).not.toContainText("test-secret");
});
Then("le brouillon proposé à {texte} a pour objet {texte} et pour texte {texte}", async function (this: OctaveWorld, to: string, subject: string, body: string) {
  for (const value of [to, subject, body]) await expect(panel(this).draft.getByText(value, { exact: true })).toBeVisible();
});
When("le bot {texte} propose un autre brouillon", function (this: OctaveWorld, name: string) { fakeBots(this).proposeDraft(name); });
When("j'ajoute la destination {texte} à l'adresse {texte}", async function (this: OctaveWorld, name: string, url: string) {
  await panel(this).button("Add a webhook").click();
  const form = panel(this).form("New destination");
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Address", { exact: true }).fill(url);
  await form.getByRole("button", { name: "Add", exact: true }).click();
});
Then("la destination {texte} montre {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(panel(this).destination(name)).toContainText(text); });
When("je retire la destination {texte}", async function (this: OctaveWorld, name: string) {
  await panel(this).destination(name).getByRole("button", { name: "Remove", exact: true }).click();
  await panel(this).confirm("Remove it");
});
Then("la destination {texte} a disparu", async function (this: OctaveWorld, name: string) { await expect(panel(this).destination(name)).toHaveCount(0); });
Then("le bot ne peut pas encore être supprimé", async function (this: OctaveWorld) { await expect(panel(this).button("Delete")).toBeDisabled(); });
When("j'écris le nom {texte} et je supprime le bot", async function (this: OctaveWorld, name: string) {
  await panel(this).field("Type its name to confirm").fill(name);
  await panel(this).button("Delete").click();
  await expect(bots(this).row(name)).toHaveCount(0);
});

// ---------------------------------------------------------------- Plugins

Then("le plugin {texte} est désactivé et ses outils sont masqués", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await expect(page.switch(name)).toBeVisible();
  await expect(page.switch(name)).not.toBeChecked();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
  await expect(page.pluginQuery(name)).toBeHidden();
  await expect(page.pluginResults(name)).toBeHidden();
});
Then("le plugin {texte} ne peut pas être activé", async function (this: OctaveWorld, name: string) { await expect(panel(this).switch(name)).toBeDisabled(); });
When("j'active le plugin {texte}", async function (this: OctaveWorld, name: string) { await panel(this).switch(name).click(); });
Then("le plugin {texte} propose ses outils sans lancer de recherche", async function (this: OctaveWorld, name: string) {
  await expect(panel(this).switch(name)).toBeChecked();
  await expect(panel(this).pluginButton(name, "Explore tools")).toBeVisible();
  await expect(panel(this).pluginQuery(name)).toBeHidden();
});
When("j'explore les outils du plugin {texte}", async function (this: OctaveWorld, name: string) { await panel(this).pluginButton(name, "Explore tools").click(); });
Then("le plugin {texte} propose de chercher {texte}", async function (this: OctaveWorld, name: string, query: string) {
  await expect(panel(this).pluginQuery(name)).toHaveValue(query);
  await expect(panel(this).pluginResults(name)).toBeHidden();
});
When("je teste la recherche du plugin {texte}", async function (this: OctaveWorld, name: string) { await panel(this).pluginButton(name, "Test search").click(); });
Then("le plugin {texte} trouve {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(panel(this).pluginResults(name)).toContainText(text); });
When("je désactive le plugin {texte}", async function (this: OctaveWorld, name: string) { await panel(this).switch(name).click(); });

When("j'importe le serveur local de notes de test", async function (this: OctaveWorld) {
  await panel(this).importPlugins(JSON.stringify({ mcpServers: { "city-local": stdioFixture } }));
});
Then("{texte} attend mon accord avant le lancement", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await expect(page.pluginButton(name, "Run and inspect")).toBeDisabled();
  await expect(page.pluginChoice(name, /I approve running/)).not.toBeChecked();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
  await expect(page.pluginResults(name)).toBeHidden();
});
When("j'autorise l'inspection de {texte}", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await page.field("env:NOTES_CODE").fill("demo-local");
  await page.pluginChoice(name, /I approve running/).check();
  await page.pluginButton(name, "Run and inspect").click();
});
Then("je dois choisir les outils de {texte} avant toute utilisation", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await expect(page.pluginButton(name, "Enable selected tools")).toBeDisabled();
  await expect(page.pluginButton(name, "Explore tools")).toBeHidden();
});
When("j'accorde la recherche de villes à {texte}", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await page.pluginChoice(name, /find_city/).check();
  await page.pluginButton(name, "Enable selected tools").click();
});
When("j'essaie l'outil de {texte} avec son exemple", async function (this: OctaveWorld, name: string) { await panel(this).pluginButton(name, "Test tool").click(); });
When("je coupe le serveur {texte}", async function (this: OctaveWorld, name: string) { await panel(this).pluginButton(name, "Turn off and stop").click(); });

When("je relance l’inspection de {texte} sans ressaisie", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await page.pluginChoice(name, /I approve running/).check();
  await page.pluginButton(name, "Run and inspect").click();
});
Then("{texte} conserve la sélection de recherche de villes", async function (this: OctaveWorld, name: string) {
  await expect(panel(this).pluginChoice(name, /find_city/)).toBeChecked();
});
When("je supprime le serveur {texte} après confirmation", async function (this: OctaveWorld, name: string) {
  const page = panel(this);
  await page.pluginButton(name, "Remove").click();
  await expect(page.plugin(name)).toContainText("External data and shared connections are not deleted.");
  await page.pluginButton(name, "Remove server").click();
});
Then("la fiche {texte} a disparu mais {texte} reste au catalogue", async function (this: OctaveWorld, name: string, builtin: string) {
  await expect(panel(this).plugin(name)).toHaveCount(0);
  await expect(panel(this).plugin(builtin)).toBeVisible();
});
