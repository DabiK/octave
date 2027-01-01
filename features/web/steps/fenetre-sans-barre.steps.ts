// Étapes de la fenêtre de bureau sans barre de titre (features/web/fenetre-sans-barre.feature).
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { IntroductionPage } from "../pages/introduction.ts";
import { PluginsPage } from "../pages/plugins.ts";
import { SettingsPage } from "../pages/settings.ts";
import { WindowControls } from "../pages/window-controls.ts";
import type { OctaveWorld } from "../support/world.ts";

const controls = (world: OctaveWorld) => new WindowControls(world.app.page);

Given("une fenêtre de bureau sans barre de titre", function (this: OctaveWorld) {
  const previous = this.beforeOpen;
  this.beforeOpen = async page => { await previous?.(page); await WindowControls.simulate(page); };
});

When(/^j'ouvre la page « (accueil|réglages|plugins|introduction) » de la fenêtre$/, async function (this: OctaveWorld, name: string) {
  const { page, sidebar } = this.app;
  const home = new HomePanel(page), plugins = new PluginsPage(page), introduction = new IntroductionPage(page);
  const [entry, shown] = name === "accueil" ? [sidebar.newSession, home.message] : name === "plugins" ? [plugins.entry, plugins.root]
    : name === "introduction" ? [introduction.fromSidebar, introduction.root] : [sidebar.settings, new SettingsPage(page).title];
  await entry.click();
  await expect(shown).toBeVisible();
});

When("la page de la fenêtre échoue en entier", async function (this: OctaveWorld) {
  const { page } = this.app;
  await WindowControls.breakPage(page);
  await page.reload();
  await expect(controls(this).failure).toBeVisible();
});

Then("le bandeau de connexion garde sa marge ordinaire sous les boutons de la fenêtre", async function (this: OctaveWorld) {
  await expect(this.app.banner).toHaveCSS("padding-left", "20px");
});

Then("rien ne passe sous les boutons de la fenêtre", async function (this: OctaveWorld) { await controls(this).checkClear(); });

Then("la commande de la barre latérale et le titre de la session sont à la hauteur des boutons de la fenêtre", async function (this: OctaveWorld) {
  await controls(this).checkAligned();
});

Then("la fenêtre se déplace par le haut de la page, hors de ses commandes", async function (this: OctaveWorld) { await controls(this).checkDragging(); });

Then("la page ne réserve aucune place à des boutons de fenêtre", async function (this: OctaveWorld) { await controls(this).checkAbsent(); });
