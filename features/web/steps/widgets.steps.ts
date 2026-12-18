// Étapes des widgets épinglés : onglets nommés, un widget affiché à la fois, taille suivant le contenu et réduction sans déformation.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { PinnedWidgetsPanel } from "../pages/pinned-widgets.ts";
import { blockHtml, pinWidget, textHtml } from "../support/widgets.ts";
import type { OctaveWorld } from "../support/world.ts";

const pinned = (world: OctaveWorld) => new PinnedWidgetsPanel(world.app.page);

/** Taille affichée à un pixel près : l'échelle arrondit les bords. */
async function expectShown(world: OctaveWorld, selector: string, width: number, height: number): Promise<void> {
  const panel = pinned(world);
  await expect.poll(async () => {
    const size = await panel.shownSize(selector);
    return Math.abs(size.width - width) <= 1 && Math.abs(size.height - height) <= 1 ? "ok" : `${size.width} × ${size.height}`;
  }).toBe("ok");
  expect(await panel.isWhole(selector)).toBe(true);
}

Given("l'agent qui a épinglé le widget {texte} d'un bloc de {int} pixels de large sur {int} de haut", function (this: OctaveWorld, title: string, width: number, height: number) {
  pinWidget(this.engine, title, blockHtml(width, height));
});

Given("l'agent qui a épinglé le widget {texte} d'un texte de {int} mots", function (this: OctaveWorld, title: string, words: number) {
  pinWidget(this.engine, title, textHtml(words));
});

Given("l'agent qui a épinglé les widgets :", function (this: OctaveWorld, table: DataTable) {
  for (const [title] of table.raw()) pinWidget(this.engine, title!, `<p>Contenu de ${title}</p>`);
});

When("l'agent épingle le widget {texte}", function (this: OctaveWorld, title: string) {
  pinWidget(this.engine, title, `<p>Contenu de ${title}</p>`);
});

// Un widget nouvellement épinglé ouvre le panneau, y compris quand la page le reçoit en se connectant.
Then("le panneau des widgets épinglés est ouvert", async function (this: OctaveWorld) {
  const panel = pinned(this);
  await expect(panel.toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel.panel).toBeVisible();
});

When("je choisis le widget épinglé {texte}", async function (this: OctaveWorld, name: string) {
  await pinned(this).tab(name).click();
});

When(/^j'appuie sur la flèche (droite|gauche) du clavier, sur les onglets des widgets épinglés$/, async function (this: OctaveWorld, side: string) {
  await pinned(this).selectedTab.press(side === "droite" ? "ArrowRight" : "ArrowLeft");
});

When("je ramène le widget épinglé {texte} dans le fil", async function (this: OctaveWorld, name: string) {
  await pinned(this).shownWidget(name).getByRole("button", { name: "Ramener dans le fil" }).click();
});

When(/^je tire le bord des widgets épinglés de (\d+) pixels vers la (droite|gauche)$/, async function (this: OctaveWorld, distance: string, side: string) {
  await pinned(this).drag(side === "gauche" ? -Number(distance) : Number(distance));
});

When(/^j'appuie (\d+) fois sur la flèche (droite|gauche) du clavier, sur le bord des widgets épinglés$/, async function (this: OctaveWorld, times: string, side: string) {
  await pinned(this).press(side === "gauche" ? "ArrowLeft" : "ArrowRight", Number(times));
});

When("je double-clique sur le bord des widgets épinglés", async function (this: OctaveWorld) {
  await pinned(this).handle.dblclick();
});

Then("les onglets des widgets épinglés sont, dans l'ordre :", async function (this: OctaveWorld, table: DataTable) {
  await expect(pinned(this).tabs).toHaveText(table.raw().map(([name]) => name!));
});

Then("le panneau des widgets épinglés montre seulement le widget {texte}", async function (this: OctaveWorld, name: string) {
  const panel = pinned(this);
  await expect(panel.tab(name)).toHaveAttribute("aria-selected", "true");
  await expect(panel.shown).toHaveCount(1);
  await expect(panel.shownWidget(name)).toBeVisible();
  await expect(panel.frame).toHaveCount(1);
});

Then("le fil montre le widget {texte}", async function (this: OctaveWorld, title: string) {
  await expect(this.app.thread.widget(title)).toBeVisible();
});

Then("l'onglet du widget épinglé {texte} a le focus", async function (this: OctaveWorld, name: string) {
  await expect(pinned(this).tab(name)).toBeFocused();
});

Then("l'onglet du widget épinglé {texte} est en vue", async function (this: OctaveWorld, name: string) {
  const panel = pinned(this);
  await expect.poll(() => panel.tabInView(name)).toBe(true);
});

Then("le widget épinglé montre son bloc en entier, à {int} pixels de large sur {int} de haut", async function (this: OctaveWorld, width: number, height: number) {
  await expectShown(this, "#bloc", width, height);
});

Then("le texte du widget épinglé, mis en page sur {int} pixels, s'affiche sur {int} pixels de large", async function (this: OctaveWorld, layout: number, width: number) {
  const panel = pinned(this);
  await expect.poll(async () => Math.round((await panel.layoutSize("#texte")).width)).toBe(layout);
  await expect.poll(async () => (await panel.shownSize("#texte")).width).toBe(width);
  expect(await panel.isWhole("#texte")).toBe(true);
});

Then("les widgets épinglés sont à {int} %", async function (this: OctaveWorld, percent: number) {
  await expect(pinned(this).handle).toHaveAttribute("aria-valuenow", String(percent));
});
