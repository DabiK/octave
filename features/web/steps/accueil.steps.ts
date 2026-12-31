// Étapes de l'accueil et de la réouverture de la page par son adresse simple (features/web/accueil.feature).
// Les étapes de réouverture servent aussi au thème et à la largeur de la barre latérale.
import { basename } from "node:path";
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ComposerSettings } from "../pages/composer-settings.ts";
import { HomePanel } from "../pages/home.ts";
import { PageAccessView } from "../pages/page-access.ts";
import { fontSize } from "../pages/text-size.ts";
import { FakeEngine } from "../support/fake-engine.ts";
import { controlOf } from "../support/fake-control.ts";
import { PAGE_FOLDER, homeLauncher, settledTurn } from "../support/home-launcher.ts";
import { openInNewTab, openInOtherProfile, plainAddress, refuseStorage, replacePageEngine, restartLauncher } from "../support/reopen.ts";
import type { OctaveWorld } from "../support/world.ts";

const home = (world: OctaveWorld) => new HomePanel(world.app.page);
const access = (world: OctaveWorld) => new PageAccessView(world.app.page);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Nom affiché d'un dossier ; le dossier de la page porte le nom du dossier de son moteur. */
const shown = (world: OctaveWorld, folder: string) => folder === PAGE_FOLDER ? basename(world.engine.log.identity.cwd) : folder;

Given("le dossier {texte} ouvert, avec une session terminée commencée par {texte}", function (this: OctaveWorld, folder: string, message: string) {
  homeLauncher(this).pastSession(folder, { message });
});

Given("le dossier {texte} ouvert ensuite, sans session", function (this: OctaveWorld, folder: string) {
  homeLauncher(this).remember(folder);
});

Given("une autre session {texte} servie par un second moteur du lanceur", function (this: OctaveWorld, title: string) {
  const engine = new FakeEngine({ cwd: this.engine.log.identity.cwd });
  settledTurn(engine, title);
  homeLauncher(this).serve("m1", engine, { title, folder: PAGE_FOLDER });
});

Given("un navigateur qui refuse le stockage local", function (this: OctaveWorld) {
  refuseStorage(this);
});

When("j'ouvre l'accueil", async function (this: OctaveWorld) {
  await this.app.sidebar.newSession.click();
  await expect(home(this).root).toBeVisible();
});

/** Niveaux d'effort sous leur libellé affiché. */
const EFFORTS: Record<string, string> = { Off: "off", Minimal: "minimal", Low: "low", Medium: "medium", High: "high", "Extra high": "xhigh", Max: "max" };

// Le modèle se nomme comme dans ses menus : son identifiant est celui du catalogue publié par le moteur de la page.
Given("un lanceur qui annonce pour une nouvelle session le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  const id = (await controlOf(this).settings()).models.find(item => item.id.slice(item.id.indexOf("/") + 1) === model)?.id;
  if (!id || !EFFORTS[effort]) throw new Error(`Modèle « ${model} » ou effort « ${effort} » absent du catalogue du moteur.`);
  homeLauncher(this).defaults = { model: id, effort: EFFORTS[effort]! };
});

Given("la fenêtre de choix de dossier du système, où l'on choisira le dossier {texte}", function (this: OctaveWorld, folder: string) {
  const launcher = homeLauncher(this);
  launcher.picked = launcher.path(folder);
});

Then(/^l'accueil propose de créer dans (?:le dossier de la page|le dossier « ([^»]*) »)$/, async function (this: OctaveWorld, folder: string | null) {
  await expect(home(this).question).toHaveText(`What would you like to create in ${shown(this, folder ?? PAGE_FOLDER)}?`);
});

When("j'ouvre le menu du dossier de l'accueil", async function (this: OctaveWorld) {
  await home(this).folderButton.click();
  await expect(home(this).folderMenu).toBeVisible();
});

Then("la saisie de l'accueil s'écrit en {int} px", async function (this: OctaveWorld, size: number) {
  const message = home(this).message;
  await expect(message).toBeVisible();
  expect(await fontSize(message)).toBe(size);
});

Then("le menu du dossier de l'accueil liste ces dossiers récents :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes();
  await expect(home(this).recentFolderNames).toHaveText(rows.map(row => row.dossier!));
  for (const row of rows) await expect(HomePanel.sessionCount(home(this).recentFolder(row.dossier!))).toHaveText(new RegExp(`^${escape(row.sessions!)}( · |$)`));
});

When("je choisis le dossier récent {texte} dans le menu de l'accueil", async function (this: OctaveWorld, folder: string) {
  await home(this).recentFolder(folder).click();
});

When("je choisis un dossier dans la fenêtre du système depuis l'accueil", async function (this: OctaveWorld) {
  await home(this).folderButton.click();
  await home(this).pickFolder.click();
});

Then("l'accueil annonce le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await expect(home(this).model.button).toHaveText(model);
  await expect(ComposerSettings.chosen(home(this).effort)).toHaveText(effort);
});

When("je choisis sur l'accueil le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await home(this).model.choose(model);
  await home(this).effort.selectOption({ label: effort });
});

When("je lance depuis l'accueil la session {texte}", async function (this: OctaveWorld, message: string) {
  await home(this).message.fill(message);
  await home(this).start.click();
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
  await this.app.visit(plainAddress(this));
});

When("je reviens à l'adresse simple de la session {texte} dans le même onglet", async function (this: OctaveWorld, title: string) {
  await this.app.visit(plainAddress(this, homeLauncher(this).servedId(title)));
});

When("j'ouvre l'adresse simple de la page dans un autre profil du navigateur", async function (this: OctaveWorld) {
  await openInOtherProfile(this, plainAddress(this));
});

When("le lanceur redémarre sur le même port", function (this: OctaveWorld) {
  restartLauncher(this);
});

When("un nouveau moteur remplace celui de la session", async function (this: OctaveWorld) {
  await replacePageEngine(this);
});

Then("l'onglet est en direct sur la session {texte}", async function (this: OctaveWorld, title: string) {
  await this.app.composer.waitLive();
  await expect(access(this).sessionTitle).toHaveText(title);
});

Then("la fenêtre annonce la perte d’accès et propose de relancer Octave", async function (this: OctaveWorld) {
  await expect(access(this).denied).toBeVisible();
  await expect(access(this).advice).toBeVisible();
  await expect(this.app.composer.message).toHaveCount(0);
});

Given("un lanceur qui attend avant de créer la session", function (this: OctaveWorld) {
  homeLauncher(this).beforeStart = async () => {
    this.engine.open("starting");
    if (await Promise.race([this.engine.wait("refused").then(() => true), this.engine.wait("start").then(() => false)])) throw new Error("Start failed.");
  };
});

When("je tape {texte} pendant le démarrage", async function (this: OctaveWorld, text: string) {
  await this.engine.wait("starting");
  const panel = home(this);
  await expect(panel.root.getByRole("status")).toHaveText("Starting session…");
  await panel.message.pressSequentially(text);
  await panel.message.press("Enter");
});

When("le lanceur termine la création", function (this: OctaveWorld) { this.engine.open("start"); });

When("le lanceur refuse la création", async function (this: OctaveWorld) {
  this.engine.open("refused");
  await expect(home(this).root.getByRole("alert")).toBeVisible();
});

Then("l'accueil garde {texte} puis {texte} sur deux lignes", async function (this: OctaveWorld, first: string, second: string) {
  await expect(home(this).message).toHaveValue(`${first}\n${second}`);
});

Then("la saisie de l'accueil est vide", async function (this: OctaveWorld) { await expect(home(this).message).toHaveValue(""); });

Then("le seul message envoyé dans le fil est {texte}", async function (this: OctaveWorld, message: string) {
  await expect(this.app.thread.userMessages).toHaveCount(1);
  await expect(this.app.thread.userMessage(message)).toBeVisible();
});

When("je crée une session sans premier message depuis l'accueil", async function (this: OctaveWorld) { await home(this).start.click(); });

Then("le fil ne contient aucun message envoyé", async function (this: OctaveWorld) {
  await expect(this.app.thread.userMessages).toHaveCount(0);
});

When("je recharge l'accueil", async function (this: OctaveWorld) { await home(this).page.reload(); });

Then("la première commande {texte} est refusée", async function (this: OctaveWorld, command: string) {
  await expect(this.app.composer.alert(`Unknown command: ${command}`)).toBeVisible();
});

When("je vide le brouillon de l'aparté", async function (this: OctaveWorld) { await this.app.composer.message.clear(); });

Then("la saisie de l'accueil contient {texte}", async function (this: OctaveWorld, text: string) {
  await expect(home(this).message).toHaveValue(text);
});
