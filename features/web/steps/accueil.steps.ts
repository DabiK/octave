// Étapes de l'accueil et de la réouverture de la page par son adresse simple (features/web/accueil.feature).
// Les étapes de réouverture servent aussi au thème et à la largeur de la barre latérale.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { PageAccessView } from "../pages/page-access.ts";
import { FakeEngine } from "../support/fake-engine.ts";
import { PAGE_FOLDER, homeLauncher } from "../support/home-launcher.ts";
import { openInNewTab, openInOtherProfile, plainAddress, refuseStorage, replacePageEngine, restartLauncher } from "../support/reopen.ts";
import type { OctaveWorld } from "../support/world.ts";

const home = (world: OctaveWorld) => new HomePanel(world.app.page);
const access = (world: OctaveWorld) => new PageAccessView(world.app.page);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

Given("le dossier {texte} ouvert, avec une session terminée commencée par {texte}", function (this: OctaveWorld, folder: string, message: string) {
  homeLauncher(this).pastSession(folder, { message });
});

Given("le dossier {texte} ouvert ensuite, sans session", function (this: OctaveWorld, folder: string) {
  homeLauncher(this).remember(folder);
});

Given("une autre session {texte} servie par un second moteur du lanceur", function (this: OctaveWorld, title: string) {
  const engine = new FakeEngine();
  engine.userMessage(title);
  homeLauncher(this).serve("m1", engine, { title, folder: PAGE_FOLDER });
});

Given("un navigateur qui refuse le stockage local", function (this: OctaveWorld) {
  refuseStorage(this);
});

When("j'ouvre l'accueil", async function (this: OctaveWorld) {
  await this.app.sidebar.newSession.click();
  await expect(home(this).root).toBeVisible();
});

Then("l'accueil liste ces dossiers récents :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes();
  await expect(home(this).folderNames).toHaveText(rows.map(row => row.dossier!));
  for (const row of rows) await expect(HomePanel.details(home(this).folder(row.dossier!))).toHaveText(new RegExp(`^${escape(row.sessions!)}( · |$)`));
});

Then("l'accueil liste ces sessions récentes :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes();
  await expect(home(this).sessionTitles).toHaveText(rows.map(row => row.session!));
  for (const row of rows) await expect(HomePanel.details(home(this).session(row.session!))).toHaveText(new RegExp(`^${escape(row.dossier!)} · .+ · ${escape(row.état!)}$`));
});

When("je rouvre l'adresse simple de la page dans un nouvel onglet", async function (this: OctaveWorld) {
  await openInNewTab(this, plainAddress(this));
});

When("j'ouvre l'adresse simple de la page sur l'autre origine locale", async function (this: OctaveWorld) {
  await openInNewTab(this, plainAddress(this, "principal", 1));
});

When("j'ouvre l'adresse simple de la session {texte} dans un nouvel onglet", async function (this: OctaveWorld, title: string) {
  await openInNewTab(this, plainAddress(this, homeLauncher(this).servedId(title)));
});

When("je reviens à l'adresse simple de la page dans le même onglet", async function (this: OctaveWorld) {
  await this.app.page.goto(plainAddress(this));
});

When("je reviens à l'adresse simple de la session {texte} dans le même onglet", async function (this: OctaveWorld, title: string) {
  await this.app.page.goto(plainAddress(this, homeLauncher(this).servedId(title)));
});

When("j'ouvre l'adresse simple de la page dans un autre profil du navigateur", async function (this: OctaveWorld) {
  await openInOtherProfile(this, plainAddress(this));
});

When("le lanceur redémarre sur le même port", async function (this: OctaveWorld) {
  await restartLauncher(this);
});

When("un nouveau moteur remplace celui de la session", async function (this: OctaveWorld) {
  await replacePageEngine(this);
});

Then("l'onglet est en direct sur la session {texte}", async function (this: OctaveWorld, title: string) {
  await this.app.composer.waitLive();
  await expect(access(this).sessionTitle).toHaveText(title);
});

Then("l'onglet dit que ce navigateur n'a pas encore accès à cette session", async function (this: OctaveWorld) {
  await expect(access(this).denied).toBeVisible();
  await expect(access(this).advice).toBeVisible();
  await expect(this.app.composer.message).toHaveCount(0);
});
