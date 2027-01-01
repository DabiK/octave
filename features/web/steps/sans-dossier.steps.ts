import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { bindControl } from "../support/fake-control.ts";
import { homeLauncher } from "../support/home-launcher.ts";
import type { OctaveWorld } from "../support/world.ts";

const home = (world: OctaveWorld) => new HomePanel(world.app.page);

Given("Octave ouvert sans projet", function (this: OctaveWorld) { this.withoutProject = true; });

When("j'ouvre l'interface sans projet", async function (this: OctaveWorld) { await this.openInterface(); });

Then("la page demande un dossier", async function (this: OctaveWorld) {
  await expect(home(this).folderQuestion).toBeVisible();
});

Then("aucun encart n'accompagne la question du dossier", async function (this: OctaveWorld) {
  await expect(home(this).asides).toHaveCount(0);
});

Then("la page demande un dossier, avec ces dossiers récents :", async function (this: OctaveWorld, table: DataTable) {
  await expect(home(this).folderQuestion).toBeVisible();
  await expect(home(this).offeredFolders).toHaveCount(table.raw().length);
  // Entier à l'écran : un chemin long ne doit pas pousser le nombre de sessions hors de la carte.
  for (const [name, sessions] of table.raw()) await expect(home(this).offeredFolder(name!).getByText(sessions!, { exact: true })).toBeInViewport({ ratio: 1 });
});

Then("la barre latérale ne montre aucune session en cours", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.root).toBeVisible();
  await expect(this.app.sidebar.ready).toHaveCount(0);
});

Given("un lanceur qui lit encore les dossiers", function (this: OctaveWorld) { homeLauncher(this).silent = true; });

Given("un lanceur qui n'arrive pas à lire les dossiers", function (this: OctaveWorld) { homeLauncher(this).failing = true; });

When("le lanceur peut de nouveau lire les dossiers", function (this: OctaveWorld) { homeLauncher(this).failing = false; });

Then("la page dit que les dossiers n'ont pas pu être lus", async function (this: OctaveWorld) {
  await expect(home(this).retry).toBeVisible();
});

When("je relance leur lecture", async function (this: OctaveWorld) { await home(this).retry.click(); });

Then("le dossier récent {texte} est proposé", async function (this: OctaveWorld, name: string) {
  await expect(home(this).offeredFolder(name)).toBeVisible();
  await expect(home(this).retry).toHaveCount(0);
});

When("la page est en direct avec son moteur", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.settings).toBeVisible();
  await expect.poll(() => this.engine.hub["peers"].size).toBe(1);
  await this.app.page.evaluate(() => new Promise(done => setTimeout(done, 300)));
});

Then("la bienvenue ne revient pas", async function (this: OctaveWorld) {
  await this.app.page.evaluate(() => new Promise(done => setTimeout(done, 300)));
  await expect(this.app.page.getByRole("button", { name: "Get started", exact: true })).toHaveCount(0);
});

When("je vide le chemin depuis le menu du dossier", async function (this: OctaveWorld) {
  await home(this).folderButton.click();
  await home(this).folderMenu.getByRole("menuitem", { name: "Enter a path…", exact: true }).click();
  await home(this).path.fill("");
});

Then("le champ du chemin reste ouvert", async function (this: OctaveWorld) {
  await expect(home(this).path).toBeFocused();
  await expect(home(this).folderQuestion).toHaveCount(0);
});

When("je choisis le dossier récent {texte}", async function (this: OctaveWorld, name: string) {
  await home(this).offeredFolder(name).click();
});

When("je saisis le chemin du dossier {texte}", async function (this: OctaveWorld, name: string) {
  await home(this).typeFolder(homeLauncher(this).path(name));
});

When("je demande la fenêtre de choix de dossier", async function (this: OctaveWorld) {
  await home(this).systemPicker.click();
});

When("je filtre les dossiers récents avec {texte}", async function (this: OctaveWorld, filter: string) {
  await home(this).folderFilter.fill(filter);
});

When("je valide le premier dossier au clavier", async function (this: OctaveWorld) {
  await home(this).folderFilter.press("ArrowDown");
  const first = home(this).offeredFolders.first();
  await expect(first).toBeFocused();
  await first.press("Enter");
});

Then("la page indique qu'aucun dossier récent ne correspond", async function (this: OctaveWorld) {
  await expect(home(this).noFoldersFound).toBeVisible();
  await expect(home(this).offeredFolders).toHaveCount(0);
});

When("j'efface le filtre des dossiers récents", async function (this: OctaveWorld) {
  await home(this).clearFilter.click();
  await expect(home(this).folderFilter).toBeFocused();
});

Then("le champ du premier message a le focus", async function (this: OctaveWorld) {
  await expect(home(this).message).toBeFocused();
});

Then("les deux chemins des dossiers {texte} sont lisibles en entier", async function (this: OctaveWorld, name: string) {
  const paths = home(this).offeredPaths(name);
  await expect(paths).toHaveCount(2);
  for (const path of await paths.all()) {
    await expect(path).toBeInViewport({ ratio: 1 });
    expect(await path.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
});

Given("un premier accueil connecté sans projet", function (this: OctaveWorld) {
  this.withoutProject = true;
  bindControl(this, "openai/gpt-essai", { openai: "oauth" }).defaults = { onboarded: true };
});

Given("une fenêtre de choix de dossier indisponible", function (this: OctaveWorld) {
  homeLauncher(this).pickFolder = async () => { throw new Error("Folder picker unavailable. Enter the path."); };
});

When("je prépare sur l'accueil {texte}", async function (this: OctaveWorld, text: string) {
  await home(this).message.fill(text);
});

Then("le bouton et la saisie annoncent le choix du dossier suivi de l'envoi", async function (this: OctaveWorld) {
  await expect(home(this).pickAndSend).toHaveText(/Choose folder & send/);
  await expect(home(this).pickAndSend).toBeEnabled();
  await expect(home(this).message).toHaveAccessibleDescription(/Enter.*Choose folder & send/);
});

When("j'appuie sur Entrée dans le premier message", async function (this: OctaveWorld) {
  await home(this).message.press("Enter");
});

When("je clique sur le choix du dossier avec envoi", async function (this: OctaveWorld) {
  await home(this).pickAndSend.click();
});

When("je choisis {texte} par le bouton du dossier seul", async function (this: OctaveWorld, name: string) {
  const launcher = homeLauncher(this);
  launcher.picked = launcher.path(name);
  await home(this).folderButton.click();
});

When("je confirme le chemin manuel {texte} au clavier", async function (this: OctaveWorld, name: string) {
  const path = home(this).path;
  await path.fill(homeLauncher(this).path(name));
  await path.press("Enter");
});

Then("une seule session a été lancée dans {texte}", function (this: OctaveWorld, name: string) {
  const folders = [...this.engines.values()].filter(engine => engine !== this.engine).map(engine => engine.log.identity.cwd);
  expect(folders).toEqual([homeLauncher(this).path(name)]);
});
